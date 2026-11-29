import { Ctx } from './audit.js';
import { DB, all, bad, tx } from './db.js';
import { ResultRowInput, createResultSet, normalizeWell } from './results.js';
import { FieldDef, SampleInput, TypeSchema, createSample, createType, findSampleByCode, getType, normalizePosition, normalizeSchema, validateFields, SAMPLE_STATUSES } from './samples.js';
import { Table } from './tabular.js';

/* ───────────────────────── shared helpers ───────────────────────── */

const norm = (s: string) => s.toLowerCase().replace(/[^a-z0-9]+/g, ' ').trim();
const key = (s: string) => norm(s).replace(/ /g, '_').replace(/^(\d)/, 'f_$1').slice(0, 40) || 'field';

const MONTHS = ['jan', 'feb', 'mar', 'apr', 'may', 'jun', 'jul', 'aug', 'sep', 'oct', 'nov', 'dec'];
const pad = (n: number) => String(n).padStart(2, '0');
function validYmd(y: number, m: number, d: number): string | null {
  if (y < 1900 || y > 2200 || m < 1 || m > 12 || d < 1 || d > 31) return null;
  const dt = new Date(Date.UTC(y, m - 1, d));
  return dt.getUTCMonth() === m - 1 ? `${y}-${pad(m)}-${pad(d)}` : null;
}
export type DateOrder = 'dmy' | 'mdy' | 'ambiguous';
/** Decide whether 03/04/2025 style values in a column are day-first or month-first. */
export function dateOrder(values: string[]): DateOrder {
  let dmy = false, mdy = false;
  for (const v of values) {
    const m = /^(\d{1,2})[./-](\d{1,2})[./-](\d{2,4})$/.exec(v.trim());
    if (!m) continue;
    if (Number(m[1]) > 12) dmy = true;
    if (Number(m[2]) > 12) mdy = true;
  }
  if (dmy && !mdy) return 'dmy';
  if (mdy && !dmy) return 'mdy';
  return 'ambiguous';
}
export function parseDate(v: string, order: DateOrder = 'ambiguous'): string | null {
  const s = v.trim();
  let m = /^(\d{4})[-/.](\d{1,2})[-/.](\d{1,2})(?:[T ].*)?$/.exec(s);
  if (m) return validYmd(Number(m[1]), Number(m[2]), Number(m[3]));
  m = /^(\d{1,2})[./-](\d{1,2})[./-](\d{2,4})$/.exec(s);
  if (m) {
    const y = m[3].length === 2 ? 2000 + Number(m[3]) : Number(m[3]);
    const a = Number(m[1]), b = Number(m[2]);
    if (order === 'dmy' || (order === 'ambiguous' && s.includes('.'))) return validYmd(y, b, a);
    if (order === 'mdy') return validYmd(y, a, b);
    return a === b ? validYmd(y, a, b) : null; // truly ambiguous: refuse to guess
  }
  m = /^(\d{1,2})[ -]([A-Za-z]{3})[A-Za-z]*[ -,]+(\d{4})$/.exec(s);
  if (m && MONTHS.includes(m[2].toLowerCase())) return validYmd(Number(m[3]), MONTHS.indexOf(m[2].toLowerCase()) + 1, Number(m[1]));
  m = /^([A-Za-z]{3})[A-Za-z]*[ .]+(\d{1,2}),?[ ]+(\d{4})$/.exec(s);
  if (m && MONTHS.includes(m[1].toLowerCase())) return validYmd(Number(m[3]), MONTHS.indexOf(m[1].toLowerCase()) + 1, Number(m[2]));
  return null;
}
const isNumber = (v: string) => /^-?\d+([.,]\d+)?(e-?\d+)?$/i.test(v.trim());

/** Guess a field definition from the values in a column. */
export function inferField(header: string, values: string[]): FieldDef {
  const present = values.map((v) => v.trim()).filter(Boolean);
  const def: FieldDef = { type: 'string', title: header.trim().slice(0, 80) };
  if (!present.length) return def;
  if (present.every(isNumber)) return { ...def, type: present.every((v) => /^-?\d+$/.test(v)) ? 'integer' : 'number' };
  const order = dateOrder(present);
  if (present.every((v) => parseDate(v, order === 'ambiguous' ? 'dmy' : order) !== null)) return { ...def, format: 'date' };
  if (present.every((v) => /^(yes|no|true|false|y|n)$/i.test(v))) return { ...def, type: 'boolean' };
  const distinct = [...new Set(present)];
  if (distinct.length <= 8 && present.length >= distinct.length * 2 && distinct.every((d) => d.length <= 40)) return { ...def, enum: distinct.sort() };
  if (present.some((v) => v.length > 120)) return { ...def, format: 'textarea' };
  return def;
}

/* ───────────────────────── sample import ───────────────────────── */

export const SAMPLE_TARGETS = ['name', 'code', 'parent_code', 'location', 'position', 'quantity', 'unit', 'lot', 'expires_on', 'status', 'notes'] as const;
export type SampleTarget = (typeof SAMPLE_TARGETS)[number];
/** Maps a column header to a built-in target, to `field:<key>` for a type field, or to null to skip the column. */
export type Mapping = Record<string, string | null>;

const SYNONYMS: Record<SampleTarget, string[]> = {
  name: ['name', 'sample name', 'sample', 'description', 'title', 'label', 'item', 'reagent', 'product'],
  code: ['code', 'id', 'sample id', 'sample code', 'barcode', 'identifier', 'tube id', 'vial id'],
  parent_code: ['parent', 'parent id', 'parent code', 'parent sample', 'derived from', 'source sample', 'source id'],
  location: ['location', 'storage', 'storage location', 'box', 'freezer', 'where', 'stored in'],
  position: ['position', 'pos', 'slot', 'well', 'box position', 'coordinate'],
  quantity: ['quantity', 'qty', 'amount', 'volume', 'vials', 'count', 'stock'],
  unit: ['unit', 'units', 'uom'],
  lot: ['lot', 'lot number', 'lot no', 'batch', 'batch number', 'lot #'],
  expires_on: ['expires', 'expiry', 'expiry date', 'expiration', 'expiration date', 'exp date', 'use by', 'best before'],
  status: ['status', 'state'],
  notes: ['notes', 'note', 'comment', 'comments', 'remarks'],
};

/** A first-pass column mapping from header names alone. Works with no language model. */
export function suggestMapping(schema: TypeSchema | null, headers: string[]): Mapping {
  const mapping: Mapping = {};
  const used = new Set<string>();
  const fieldByNorm = new Map<string, string>();
  for (const [k, def] of Object.entries(schema?.properties ?? {})) {
    fieldByNorm.set(norm(k), k);
    if (def.title) fieldByNorm.set(norm(def.title), k);
  }
  for (const h of headers) {
    const n = norm(h);
    let target: string | null = null;
    const f = fieldByNorm.get(n);
    if (f && !used.has(`field:${f}`)) target = `field:${f}`;
    if (!target) {
      for (const t of SAMPLE_TARGETS) {
        if (!used.has(t) && SYNONYMS[t].includes(n)) { target = t; break; }
      }
    }
    if (target) used.add(target);
    mapping[h] = target;
  }
  return mapping;
}

export interface NewTypeSpec { name: string; prefix: string; description?: string; is_inventory?: boolean; schema: unknown }
export interface SampleImportInput {
  table: Table;
  type_id?: number;
  new_type?: NewTypeSpec;
  mapping: Mapping;
  default_location_id?: number | null;
}
export interface ImportRow { row: number; input: SampleInput | null; parent_code: string | null; location_text: string | null; errors: string[]; warnings: string[] }
export interface SampleImportPlan {
  type: { id: number | null; name: string; prefix: string; is_new: boolean };
  total: number; valid: number; invalid: number;
  rows: ImportRow[];
  problems: string[];
  unmapped_columns: string[];
}

function resolveLocations(db: DB): (text: string) => number | 'ambiguous' | null {
  const locs = all<{ id: number; name: string; path: string }>(db, `
    WITH RECURSIVE tree(id, name, path) AS (
      SELECT id, name, name FROM location WHERE parent_id IS NULL AND archived = 0
      UNION ALL SELECT l.id, l.name, tree.path || ' / ' || l.name FROM location l JOIN tree ON l.parent_id = tree.id WHERE l.archived = 0
    ) SELECT id, name, path FROM tree`);
  const squash = (s: string) => s.toLowerCase().split(/\s*[/>|]\s*/).map((p) => p.trim()).filter(Boolean).join('/');
  return (text) => {
    const want = squash(text);
    if (!want) return null;
    const exact = locs.filter((l) => squash(l.path) === want);
    if (exact.length === 1) return exact[0].id;
    const suffix = locs.filter((l) => squash(l.path).endsWith(`/${want}`) || squash(l.name) === want);
    if (suffix.length === 1) return suffix[0].id;
    return suffix.length > 1 || exact.length > 1 ? 'ambiguous' : null;
  };
}

/** Check an import without writing anything. The same function is used again when the import is applied. */
export function planSampleImport(db: DB, input: SampleImportInput): SampleImportPlan {
  const { table, mapping } = input;
  let schema: TypeSchema;
  let typeInfo: SampleImportPlan['type'];
  if (input.type_id != null) {
    const t = getType(db, input.type_id);
    schema = t.schema;
    typeInfo = { id: t.id, name: t.name, prefix: t.prefix, is_new: false };
  } else if (input.new_type) {
    schema = normalizeSchema(input.new_type.schema);
    typeInfo = { id: null, name: input.new_type.name, prefix: String(input.new_type.prefix).toUpperCase(), is_new: true };
  } else throw bad('Choose a sample type or define a new one');

  const problems: string[] = [];
  const colOf = new Map<string, number>();
  const targets = new Map<string, string>();
  for (const [header, target] of Object.entries(mapping)) {
    if (!target) continue;
    const idx = table.headers.indexOf(header);
    if (idx < 0) { problems.push(`Column "${header}" is not in the file`); continue; }
    const ok = (SAMPLE_TARGETS as readonly string[]).includes(target) || (target.startsWith('field:') && target.slice(6) in schema.properties);
    if (!ok) { problems.push(`Column "${header}" is mapped to "${target}", which does not exist on this sample type`); continue; }
    if (targets.has(target)) { problems.push(`Both "${targets.get(target)}" and "${header}" are mapped to ${target}`); continue; }
    targets.set(target, header);
    colOf.set(target, idx);
  }
  if (!colOf.has('name') && !colOf.has('code')) problems.push('Map a column to the sample name or code');
  const unmapped = table.headers.filter((h) => !mapping[h]);

  const cell = (r: string[], t: string) => (colOf.has(t) ? (r[colOf.get(t)!] ?? '').trim() : '');
  const dateOrders = new Map<string, DateOrder>();
  const orderFor = (t: string) => {
    if (!dateOrders.has(t)) dateOrders.set(t, dateOrder(table.rows.map((r) => cell(r, t))));
    return dateOrders.get(t)!;
  };
  const findLoc = resolveLocations(db);
  const seenCodes = new Map<string, number>();
  const seenSlots = new Map<string, number>();
  const fileCodes = new Set(table.rows.map((r) => cell(r, 'code').toLowerCase()).filter(Boolean));
  const takenSlots = new Set(all<{ k: string }>(db, `SELECT location_id || ':' || position k FROM sample WHERE position IS NOT NULL AND location_id IS NOT NULL`).map((r) => r.k));

  const rows: ImportRow[] = table.rows.map((r, i) => {
    const errors: string[] = [], warnings: string[] = [];
    const rowNo = i + 2; // header is row 1
    const code = cell(r, 'code');
    const name = cell(r, 'name') || code;
    if (!name) errors.push('No name or code');
    if (code) {
      if (!/^[A-Za-z0-9][A-Za-z0-9._-]{0,39}$/.test(code)) errors.push(`Code "${code}" may only use letters, digits, dot, dash and underscore`);
      const k = code.toLowerCase();
      if (seenCodes.has(k)) errors.push(`Code ${code} is repeated in the file (first on row ${seenCodes.get(k)})`);
      else seenCodes.set(k, rowNo);
      if (findSampleByCode(db, code)) errors.push(`Code ${code} already exists`);
    }
    const fields: Record<string, unknown> = {};
    for (const [target] of colOf) {
      if (!target.startsWith('field:')) continue;
      const k = target.slice(6);
      let v: string | null = cell(r, target);
      if (v && schema.properties[k].format === 'date') {
        const d = parseDate(v, orderFor(target));
        if (!d) { errors.push(`"${v}" in ${targets.get(target)} is not a clear date. Use YYYY-MM-DD`); v = null; } else v = d;
      }
      if (v) fields[k] = v;
    }
    let cleanFields: Record<string, unknown> = {};
    try { cleanFields = validateFields(schema, fields); } catch (e) { errors.push((e as Error).message); }

    let quantity: number | null = null, unit: string | null = cell(r, 'unit') || null;
    const q = cell(r, 'quantity');
    if (q) {
      const m = /^(-?\d+(?:[.,]\d+)?)\s*([^\d\s].*)?$/.exec(q);
      if (!m) errors.push(`Quantity "${q}" is not a number`);
      else { quantity = Number(m[1].replace(',', '.')); if (!unit && m[2]) unit = m[2].trim(); }
    }
    let expires: string | null = null;
    const ex = cell(r, 'expires_on');
    if (ex) { expires = parseDate(ex, orderFor('expires_on')); if (!expires) errors.push(`Expiry "${ex}" is not a clear date. Use YYYY-MM-DD`); }
    let status = cell(r, 'status').toLowerCase().replace(/\s+/g, '_') || 'available';
    if (!(SAMPLE_STATUSES as readonly string[]).includes(status)) { warnings.push(`Status "${cell(r, 'status')}" is not known, using "available"`); status = 'available'; }

    let locationId: number | null = input.default_location_id ?? null;
    const locText = cell(r, 'location');
    if (locText) {
      const found = findLoc(locText);
      if (found === 'ambiguous') errors.push(`Location "${locText}" matches more than one place. Use the full path`);
      else if (found == null) errors.push(`Location "${locText}" does not exist`);
      else locationId = found;
    }
    let position: string | null = null;
    const posText = cell(r, 'position');
    if (posText) {
      try { position = normalizePosition(posText); } catch (e) { errors.push((e as Error).message); }
      if (position && locationId == null) errors.push('A position needs a location');
      if (position && locationId != null) {
        const k = `${locationId}:${position}`;
        if (takenSlots.has(k)) errors.push(`Position ${position} is already taken`);
        if (seenSlots.has(k)) errors.push(`Position ${position} is used twice in the file (first on row ${seenSlots.get(k)})`);
        else seenSlots.set(k, rowNo);
      }
    }
    const parentCode = cell(r, 'parent_code') || null;
    if (parentCode && !fileCodes.has(parentCode.toLowerCase()) && !findSampleByCode(db, parentCode)) errors.push(`Parent ${parentCode} does not exist`);

    const sample: SampleInput = {
      type_id: typeInfo.id ?? 0, name, code: code || undefined, fields: cleanFields, location_id: locationId, position,
      quantity, unit, lot: cell(r, 'lot') || null, expires_on: expires, status, notes: cell(r, 'notes'),
    };
    return { row: rowNo, input: errors.length ? null : sample, parent_code: parentCode, location_text: locText || null, errors, warnings };
  });
  const invalid = rows.filter((r) => r.errors.length).length;
  return { type: typeInfo, total: rows.length, valid: rows.length - invalid, invalid, rows, problems, unmapped_columns: unmapped };
}

/** Apply an import in one transaction. Either every row is created or none is. */
export function applySampleImport(ctx: Ctx, input: SampleImportInput): { created: number; type_id: number; sample_ids: number[] } {
  return tx(ctx.db, () => {
    let typeId = input.type_id ?? null;
    if (typeId == null) {
      if (!input.new_type) throw bad('Choose a sample type or define a new one');
      typeId = createType(ctx, input.new_type).id;
    }
    const plan = planSampleImport(ctx.db, { ...input, type_id: typeId, new_type: undefined });
    if (plan.problems.length) throw bad(plan.problems.join('. '));
    if (plan.invalid) throw bad(`${plan.invalid} ${plan.invalid === 1 ? 'row has' : 'rows have'} errors. Fix the file or the mapping first`, { rows: plan.rows.filter((r) => r.errors.length).slice(0, 50) });
    const ids: number[] = [];
    const byCode = new Map<string, number>();
    // parents may appear later in the file than their children, so link in a second pass
    for (const r of plan.rows) {
      const s = createSample(ctx, { ...r.input!, type_id: typeId });
      ids.push(s.id);
      byCode.set(s.code.toLowerCase(), s.id);
    }
    plan.rows.forEach((r, i) => {
      if (!r.parent_code) return;
      const pid = byCode.get(r.parent_code.toLowerCase()) ?? findSampleByCode(ctx.db, r.parent_code)?.id;
      if (pid == null) throw bad(`Parent ${r.parent_code} does not exist`);
      if (pid === ids[i]) throw bad(`Row ${r.row}: a sample cannot be its own parent`);
      ctx.db.prepare('UPDATE sample SET parent_id = ? WHERE id = ?').run(pid, ids[i]);
    });
    return { created: ids.length, type_id: typeId, sample_ids: ids };
  });
}

/** Propose a new sample type from a table: built-in targets by header name, every other column becomes a field. */
export function proposeTypeFromTable(table: Table, name: string): { new_type: NewTypeSpec; mapping: Mapping } {
  const mapping = suggestMapping(null, table.headers);
  const schema: TypeSchema = { type: 'object', properties: {}, required: [] };
  table.headers.forEach((h, i) => {
    if (mapping[h]) return;
    const values = table.rows.map((r) => r[i] ?? '');
    if (!values.some((v) => v.trim())) return; // empty column: skip
    let k = key(h);
    while (k in schema.properties) k = `${k}_2`.slice(0, 40);
    schema.properties[k] = inferField(h, values);
    mapping[h] = `field:${k}`;
  });
  const letters = name.replace(/[^A-Za-z]/g, '').toUpperCase();
  const prefix = (letters.slice(0, 1) + letters.slice(1).replace(/[AEIOU]/g, '')).slice(0, 3) || 'SMP';
  return { new_type: { name, prefix, schema }, mapping };
}

/* ───────────────────────── result import ───────────────────────── */

export interface ResultMapping {
  /** column holding the well, e.g. "Well" */
  well?: string | null;
  /** column holding a sample code */
  sample?: string | null;
  compound?: string | null;
  dose?: string | null;
  replicate?: string | null;
  /** one or more measurement columns, each becoming an analyte */
  values: { column: string; analyte: string; unit?: string | null }[];
  dose_unit?: string | null;
}
export interface ResultImportInput {
  table: Table;
  mapping: ResultMapping;
  /** optional plate layout: well → sample, compound, dose */
  layout?: Table | null;
  meta: { name: string; assay?: string; run_date?: string | null; entry_id?: number | null; notes?: string; source_attachment_id?: number | null };
}

const RESULT_SYNONYMS: Record<string, string[]> = {
  well: ['well', 'well position', 'wells', 'position', 'pos'],
  sample: ['sample', 'sample id', 'sample code', 'sample name', 'code', 'id'],
  compound: ['compound', 'drug', 'treatment', 'inhibitor', 'condition', 'agent'],
  dose: ['dose', 'concentration', 'conc', 'conc um', 'concentration um', 'dose um', 'conc nm', 'concentration nm'],
  replicate: ['replicate', 'rep', 'repeat'],
};

export function suggestResultMapping(table: Table): ResultMapping {
  const m: ResultMapping = { values: [] };
  const taken = new Set<string>();
  for (const role of ['well', 'sample', 'compound', 'dose', 'replicate'] as const) {
    const h = table.headers.find((x) => !taken.has(x) && RESULT_SYNONYMS[role].includes(norm(x)));
    if (h) { m[role] = h; taken.add(h); }
  }
  if (m.dose) {
    const u = /\b(nm|um|µm|mm|m|ng\/ml|ug\/ml|µg\/ml|mg\/ml)\b/i.exec(m.dose.replace(/[()]/g, ' '));
    if (u) m.dose_unit = u[1].replace(/^um$/i, 'µM').replace(/^nm$/i, 'nM').replace(/^mm$/i, 'mM');
  }
  table.headers.forEach((h, i) => {
    if (taken.has(h)) return;
    const vals = table.rows.map((r) => r[i] ?? '').filter((v) => v.trim());
    if (vals.length && vals.filter(isNumber).length >= vals.length * 0.8) {
      const unit = /\(([^)]+)\)\s*$/.exec(h)?.[1] ?? null;
      m.values.push({ column: h, analyte: h.replace(/\s*\([^)]*\)\s*$/, '').trim() || h, unit });
    }
  });
  return m;
}

export function buildResultRows(input: ResultImportInput): { rows: ResultRowInput[]; errors: string[] } {
  const { table, mapping, layout } = input;
  const errors: string[] = [];
  const idx = (h?: string | null) => (h ? table.headers.indexOf(h) : -1);
  const wi = idx(mapping.well), si = idx(mapping.sample), ci = idx(mapping.compound), di = idx(mapping.dose), ri = idx(mapping.replicate);
  for (const [label, h, i] of [['well', mapping.well, wi], ['sample', mapping.sample, si], ['compound', mapping.compound, ci], ['dose', mapping.dose, di], ['replicate', mapping.replicate, ri]] as const) {
    if (h && i < 0) errors.push(`Column "${h}" (${label}) is not in the file`);
  }
  if (!mapping.values?.length) errors.push('Choose at least one measurement column');
  const valueCols = (mapping.values ?? []).map((v) => ({ ...v, i: table.headers.indexOf(v.column) }));
  for (const v of valueCols) {
    if (v.i < 0) errors.push(`Measurement column "${v.column}" is not in the file`);
    if (!String(v.analyte ?? '').trim()) errors.push(`Measurement column "${v.column}" needs an analyte name`);
  }

  const layoutByWell = new Map<string, { sample?: string; compound?: string; dose?: string; replicate?: string }>();
  if (layout) {
    const lm = suggestResultMapping(layout);
    const lw = layout.headers.indexOf(lm.well ?? '');
    if (lw < 0) errors.push('The layout file needs a "well" column');
    else {
      const li = (h?: string | null) => (h ? layout.headers.indexOf(h) : -1);
      const ls = li(lm.sample), lc = li(lm.compound), ld = li(lm.dose), lr = li(lm.replicate);
      for (const r of layout.rows) {
        let w: string | null = null;
        try { w = normalizeWell(r[lw]); } catch { errors.push(`Layout well "${r[lw]}" is not valid`); }
        if (w) layoutByWell.set(w, { sample: ls >= 0 ? r[ls] : undefined, compound: lc >= 0 ? r[lc] : undefined, dose: ld >= 0 ? r[ld] : undefined, replicate: lr >= 0 ? r[lr] : undefined });
      }
      if (!mapping.dose_unit && lm.dose_unit) mapping.dose_unit = lm.dose_unit;
    }
  }
  if (errors.length) return { rows: [], errors };

  const rows: ResultRowInput[] = [];
  table.rows.forEach((r, n) => {
    let well: string | null = null;
    if (wi >= 0 && r[wi]) {
      try { well = normalizeWell(r[wi]); } catch (e) { errors.push(`Row ${n + 2}: ${(e as Error).message}`); return; }
    }
    const lay = well ? layoutByWell.get(well) : undefined;
    for (const v of valueCols) {
      const raw = (r[v.i] ?? '').trim();
      if (raw === '') continue;
      rows.push({
        well, analyte: v.analyte.trim(), value: raw, unit: v.unit ?? null,
        sample_code: (si >= 0 ? r[si] : lay?.sample) || null,
        compound: (ci >= 0 ? r[ci] : lay?.compound) || null,
        dose: (di >= 0 ? r[di] : lay?.dose) || null,
        dose_unit: mapping.dose_unit ?? null,
        replicate: (ri >= 0 ? r[ri] : lay?.replicate) || null,
      });
    }
  });
  if (!rows.length && !errors.length) errors.push('No measurements were found in the mapped columns');
  return { rows, errors: errors.slice(0, 50) };
}

export function applyResultImport(ctx: Ctx, input: ResultImportInput) {
  const { rows, errors } = buildResultRows(input);
  if (errors.length) throw bad(errors.join('. '));
  const prev = ctx.via;
  return createResultSet({ ...ctx, via: prev === 'user' ? 'import' : prev }, input.meta, rows);
}
