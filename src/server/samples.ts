import { Ctx, audit } from './audit.js';
import { DB, all, bad, get, notFound, now, run, tx } from './db.js';
import { reindex } from './search.js';

/* ───────────────────────── field schemas ───────────────────────── */

export interface FieldDef {
  type: 'string' | 'number' | 'integer' | 'boolean';
  title?: string;
  description?: string;
  enum?: string[];
  format?: 'date' | 'textarea';
  unit?: string;
}
export interface TypeSchema {
  type: 'object';
  properties: Record<string, FieldDef>;
  required: string[];
}

const FIELD_KEY = /^[a-z][a-z0-9_]{0,39}$/;

export function normalizeSchema(input: unknown): TypeSchema {
  const s = (typeof input === 'string' ? JSON.parse(input) : input) as Partial<TypeSchema> | null;
  const out: TypeSchema = { type: 'object', properties: {}, required: [] };
  if (!s || typeof s !== 'object') return out;
  for (const [key, def] of Object.entries(s.properties ?? {})) {
    if (!FIELD_KEY.test(key)) throw bad(`Field key "${key}" must be lowercase letters, digits or underscores, starting with a letter`);
    const d = def as FieldDef;
    if (!['string', 'number', 'integer', 'boolean'].includes(d.type)) throw bad(`Field "${key}" has unsupported type "${String(d.type)}"`);
    const clean: FieldDef = { type: d.type };
    if (d.title) clean.title = String(d.title).slice(0, 80);
    if (d.description) clean.description = String(d.description).slice(0, 300);
    if (d.unit) clean.unit = String(d.unit).slice(0, 20);
    if (d.format === 'date' || d.format === 'textarea') clean.format = d.format;
    if (Array.isArray(d.enum) && d.enum.length) clean.enum = d.enum.map((x) => String(x)).slice(0, 100);
    out.properties[key] = clean;
  }
  out.required = (s.required ?? []).filter((k) => k in out.properties);
  return out;
}

const ISO_DATE = /^\d{4}-\d{2}-\d{2}$/;

/** Validate and coerce field values against a type schema. Unknown keys are rejected. */
export function validateFields(schema: TypeSchema, input: Record<string, unknown> | undefined, opts: { partial?: boolean } = {}): Record<string, unknown> {
  const out: Record<string, unknown> = {};
  const errors: string[] = [];
  const src = input ?? {};
  for (const key of Object.keys(src)) if (!(key in schema.properties)) errors.push(`Unknown field "${key}"`);
  for (const [key, def] of Object.entries(schema.properties)) {
    let v = src[key];
    if (v === undefined || v === null || v === '') {
      if (!opts.partial && schema.required.includes(key)) errors.push(`"${def.title ?? key}" is required`);
      continue;
    }
    if (def.type === 'number' || def.type === 'integer') {
      const n = typeof v === 'number' ? v : Number(String(v).trim().replace(',', '.'));
      if (!Number.isFinite(n)) { errors.push(`"${def.title ?? key}" must be a number`); continue; }
      if (def.type === 'integer' && !Number.isInteger(n)) { errors.push(`"${def.title ?? key}" must be a whole number`); continue; }
      v = n;
    } else if (def.type === 'boolean') {
      if (typeof v !== 'boolean') {
        const s = String(v).trim().toLowerCase();
        if (['true', 'yes', 'y', '1'].includes(s)) v = true;
        else if (['false', 'no', 'n', '0'].includes(s)) v = false;
        else { errors.push(`"${def.title ?? key}" must be yes or no`); continue; }
      }
    } else {
      v = String(v).trim();
      if (def.format === 'date' && !ISO_DATE.test(v as string)) { errors.push(`"${def.title ?? key}" must be a date as YYYY-MM-DD`); continue; }
      if (def.enum && !def.enum.includes(v as string)) {
        const match = def.enum.find((e) => e.toLowerCase() === (v as string).toLowerCase());
        if (!match) { errors.push(`"${def.title ?? key}" must be one of: ${def.enum.join(', ')}`); continue; }
        v = match;
      }
    }
    out[key] = v;
  }
  if (errors.length) throw bad(errors.join('. '), { fieldErrors: errors });
  return out;
}

/* ───────────────────────── sample types ───────────────────────── */

export interface SampleType {
  id: number; name: string; prefix: string; description: string; schema: TypeSchema;
  is_inventory: number; next_number: number; archived: number; created_at: string;
}
const parseType = (r: Record<string, unknown>): SampleType => ({ ...(r as unknown as SampleType), schema: JSON.parse(r.schema as string) });

export function listTypes(db: DB, includeArchived = false): (SampleType & { sample_count: number })[] {
  return all(db, `SELECT t.*, (SELECT count(*) FROM sample s WHERE s.type_id = t.id) sample_count FROM sample_type t ${includeArchived ? '' : 'WHERE archived = 0'} ORDER BY name`)
    .map((r) => ({ ...parseType(r), sample_count: r.sample_count as number }));
}
export function getType(db: DB, id: number): SampleType {
  const r = get(db, 'SELECT * FROM sample_type WHERE id = ?', id);
  if (!r) throw notFound('Sample type');
  return parseType(r);
}
export function findType(db: DB, nameOrPrefix: string): SampleType | undefined {
  const r = get(db, 'SELECT * FROM sample_type WHERE name = ? OR prefix = ?', nameOrPrefix, nameOrPrefix);
  return r ? parseType(r) : undefined;
}

export interface TypeInput { name: string; prefix: string; description?: string; schema?: unknown; is_inventory?: boolean }

export function createType(ctx: Ctx, input: TypeInput): SampleType {
  const name = String(input.name ?? '').trim();
  const prefix = String(input.prefix ?? '').trim().toUpperCase();
  if (!name) throw bad('Type name is required');
  if (!/^[A-Z][A-Z0-9]{0,7}$/.test(prefix)) throw bad('Prefix must be 1 to 8 letters or digits, starting with a letter');
  const schema = normalizeSchema(input.schema ?? {});
  return tx(ctx.db, () => {
    if (get(ctx.db, 'SELECT 1 FROM sample_type WHERE name = ? OR prefix = ?', name, prefix)) throw bad('A sample type with that name or prefix already exists');
    const { id } = run(ctx.db, 'INSERT INTO sample_type (name, prefix, description, schema, is_inventory, created_at) VALUES (?,?,?,?,?,?)',
      name, prefix, input.description ?? '', JSON.stringify(schema), input.is_inventory ? 1 : 0, now());
    const t = getType(ctx.db, id);
    audit(ctx, 'create', 'sample_type', id, null, t);
    return t;
  });
}

export function updateType(ctx: Ctx, id: number, patch: Partial<TypeInput> & { archived?: boolean }): SampleType {
  return tx(ctx.db, () => {
    const before = getType(ctx.db, id);
    const name = patch.name !== undefined ? String(patch.name).trim() : before.name;
    if (!name) throw bad('Type name is required');
    const schema = patch.schema !== undefined ? normalizeSchema(patch.schema) : before.schema;
    // Removing a field that already holds data would orphan values, so it is refused.
    if (patch.schema !== undefined) {
      for (const key of Object.keys(before.schema.properties)) {
        if (!(key in schema.properties)) {
          const used = get<{ n: number }>(ctx.db, `SELECT count(*) n FROM sample WHERE type_id = ? AND json_extract(fields, '$.' || ?) IS NOT NULL`, id, key)!.n;
          if (used > 0) throw bad(`Field "${key}" holds data on ${used} ${used === 1 ? 'sample' : 'samples'} and cannot be removed`);
        }
      }
    }
    run(ctx.db, 'UPDATE sample_type SET name = ?, description = ?, schema = ?, is_inventory = ?, archived = ? WHERE id = ?',
      name, patch.description ?? before.description, JSON.stringify(schema),
      patch.is_inventory === undefined ? before.is_inventory : patch.is_inventory ? 1 : 0,
      patch.archived === undefined ? before.archived : patch.archived ? 1 : 0, id);
    const after = getType(ctx.db, id);
    audit(ctx, 'update', 'sample_type', id, before, after);
    return after;
  });
}

/* ───────────────────────── locations ───────────────────────── */

export const LOCATION_KINDS = ['room', 'freezer', 'fridge', 'shelf', 'rack', 'box', 'cabinet', 'other'] as const;
export interface Location {
  id: number; parent_id: number | null; name: string; kind: (typeof LOCATION_KINDS)[number];
  grid_rows: number | null; grid_cols: number | null; notes: string; archived: number; created_at: string;
}
export interface LocationInput { parent_id?: number | null; name: string; kind: string; grid_rows?: number | null; grid_cols?: number | null; notes?: string }

export function getLocation(db: DB, id: number): Location {
  const r = get<Location>(db, 'SELECT * FROM location WHERE id = ?', id);
  if (!r) throw notFound('Location');
  return r;
}

export function locationPath(db: DB, id: number | null): string {
  if (id == null) return '';
  const rows = all<{ name: string }>(db, `
    WITH RECURSIVE up(id, parent_id, name, depth) AS (
      SELECT id, parent_id, name, 0 FROM location WHERE id = ?
      UNION ALL SELECT l.id, l.parent_id, l.name, up.depth + 1 FROM location l JOIN up ON l.id = up.parent_id WHERE up.depth < 20
    ) SELECT name FROM up ORDER BY depth DESC`, id);
  return rows.map((r) => r.name).join(' / ');
}

export function listLocations(db: DB): (Location & { path: string; sample_count: number })[] {
  return all<Location & { path: string; sample_count: number }>(db, `
    WITH RECURSIVE tree(id, path, depth) AS (
      SELECT id, name, 0 FROM location WHERE parent_id IS NULL
      UNION ALL SELECT l.id, tree.path || ' / ' || l.name, tree.depth + 1 FROM location l JOIN tree ON l.parent_id = tree.id WHERE tree.depth < 20
    )
    SELECT l.*, tree.path, (SELECT count(*) FROM sample s WHERE s.location_id = l.id AND s.status != 'discarded') sample_count
    FROM location l JOIN tree ON tree.id = l.id WHERE l.archived = 0 ORDER BY tree.path`);
}

function checkGrid(kind: string, rows: unknown, cols: unknown): [number | null, number | null] {
  if (rows == null && cols == null) return [null, null];
  const r = Number(rows), c = Number(cols);
  if (!Number.isInteger(r) || !Number.isInteger(c) || r < 1 || c < 1 || r > 26 || c > 48) throw bad('A grid needs 1 to 26 rows and 1 to 48 columns');
  void kind;
  return [r, c];
}

export function createLocation(ctx: Ctx, input: LocationInput): Location {
  const name = String(input.name ?? '').trim();
  if (!name) throw bad('Location name is required');
  if (!LOCATION_KINDS.includes(input.kind as never)) throw bad(`Kind must be one of: ${LOCATION_KINDS.join(', ')}`);
  const [rows, cols] = checkGrid(input.kind, input.grid_rows, input.grid_cols);
  return tx(ctx.db, () => {
    if (input.parent_id != null) getLocation(ctx.db, input.parent_id);
    const { id } = run(ctx.db, 'INSERT INTO location (parent_id, name, kind, grid_rows, grid_cols, notes, created_at) VALUES (?,?,?,?,?,?,?)',
      input.parent_id ?? null, name, input.kind, rows, cols, input.notes ?? '', now());
    const loc = getLocation(ctx.db, id);
    audit(ctx, 'create', 'location', id, null, loc);
    return loc;
  });
}

export function updateLocation(ctx: Ctx, id: number, patch: Partial<LocationInput> & { archived?: boolean }): Location {
  return tx(ctx.db, () => {
    const before = getLocation(ctx.db, id);
    const parent = patch.parent_id === undefined ? before.parent_id : patch.parent_id;
    if (parent != null) {
      // refuse cycles
      let p: number | null = parent;
      for (let i = 0; p != null && i < 30; i++) {
        if (p === id) throw bad('A location cannot be placed inside itself');
        p = getLocation(ctx.db, p).parent_id;
      }
    }
    let rows = before.grid_rows, cols = before.grid_cols;
    if (patch.grid_rows !== undefined || patch.grid_cols !== undefined) {
      [rows, cols] = checkGrid(before.kind, patch.grid_rows ?? before.grid_rows, patch.grid_cols ?? before.grid_cols);
      const placed = all<{ position: string; code: string }>(ctx.db, `SELECT position, code FROM sample WHERE location_id = ? AND position IS NOT NULL`, id);
      for (const s of placed) if (!positionInGrid(s.position, rows, cols)) throw bad(`Sample ${s.code} sits at ${s.position}, outside the new grid`);
    }
    if (patch.archived) {
      const n = get<{ n: number }>(ctx.db, `SELECT count(*) n FROM sample WHERE location_id = ? AND status != 'discarded'`, id)!.n;
      const kids = get<{ n: number }>(ctx.db, 'SELECT count(*) n FROM location WHERE parent_id = ? AND archived = 0', id)!.n;
      if (n > 0 || kids > 0) throw bad('Only an empty location can be archived');
    }
    const kind = patch.kind ?? before.kind;
    if (!LOCATION_KINDS.includes(kind as never)) throw bad(`Kind must be one of: ${LOCATION_KINDS.join(', ')}`);
    run(ctx.db, 'UPDATE location SET parent_id = ?, name = ?, kind = ?, grid_rows = ?, grid_cols = ?, notes = ?, archived = ? WHERE id = ?',
      parent, patch.name !== undefined ? String(patch.name).trim() || before.name : before.name, kind, rows, cols,
      patch.notes ?? before.notes, patch.archived === undefined ? before.archived : patch.archived ? 1 : 0, id);
    const after = getLocation(ctx.db, id);
    audit(ctx, 'update', 'location', id, before, after);
    return after;
  });
}

/* positions are a row letter and a column number, e.g. A1, H12 */
const POS = /^([A-Z])(\d{1,2})$/;
export function normalizePosition(p: unknown): string | null {
  if (p == null || p === '') return null;
  const m = POS.exec(String(p).trim().toUpperCase().replace(/^([A-Z])0+(\d)/, '$1$2'));
  if (!m) throw bad(`Position "${String(p)}" is not valid. Use a row letter and column number, for example B4`);
  return `${m[1]}${Number(m[2])}`;
}
export function positionInGrid(p: string, rows: number | null, cols: number | null): boolean {
  if (!rows || !cols) return false;
  const m = POS.exec(p);
  if (!m) return false;
  const r = m[1].charCodeAt(0) - 64, c = Number(m[2]);
  return r >= 1 && r <= rows && c >= 1 && c <= cols;
}
export function gridPositions(rows: number, cols: number): string[] {
  const out: string[] = [];
  for (let r = 0; r < rows; r++) for (let c = 1; c <= cols; c++) out.push(`${String.fromCharCode(65 + r)}${c}`);
  return out;
}
export function freeSlots(db: DB, locationId: number): string[] {
  const loc = getLocation(db, locationId);
  if (!loc.grid_rows || !loc.grid_cols) return [];
  const used = new Set(all<{ position: string }>(db, 'SELECT position FROM sample WHERE location_id = ? AND position IS NOT NULL', locationId).map((r) => r.position));
  return gridPositions(loc.grid_rows, loc.grid_cols).filter((p) => !used.has(p));
}

export interface BoxView {
  location: Location & { path: string };
  rows: number; cols: number;
  cells: { position: string; sample: null | { id: number; code: string; name: string; type: string; status: string } }[];
  unplaced: { id: number; code: string; name: string; type: string; status: string }[];
}
export function boxContents(db: DB, locationId: number): BoxView {
  const loc = getLocation(db, locationId);
  const samples = all<{ id: number; code: string; name: string; type: string; status: string; position: string | null }>(db, `
    SELECT s.id, s.code, s.name, t.name type, s.status, s.position FROM sample s JOIN sample_type t ON t.id = s.type_id
    WHERE s.location_id = ? AND s.status != 'discarded' ORDER BY s.code`, locationId);
  const byPos = new Map(samples.filter((s) => s.position).map((s) => [s.position as string, s]));
  const rows = loc.grid_rows ?? 0, cols = loc.grid_cols ?? 0;
  return {
    location: { ...loc, path: locationPath(db, loc.id) },
    rows, cols,
    cells: gridPositions(rows, cols).map((position) => {
      const s = byPos.get(position);
      return { position, sample: s ? { id: s.id, code: s.code, name: s.name, type: s.type, status: s.status } : null };
    }),
    unplaced: samples.filter((s) => !s.position).map(({ position: _p, ...rest }) => rest),
  };
}

/* ───────────────────────── samples ───────────────────────── */

export const SAMPLE_STATUSES = ['available', 'in_use', 'depleted', 'discarded'] as const;
export interface Sample {
  id: number; code: string; name: string; type_id: number; fields: Record<string, unknown>;
  parent_id: number | null; location_id: number | null; position: string | null; status: (typeof SAMPLE_STATUSES)[number];
  quantity: number | null; unit: string | null; lot: string | null; expires_on: string | null; low_stock_at: number | null;
  notes: string; created_by: number | null; created_at: string; updated_at: string;
}
export interface SampleInput {
  type_id: number; name: string; fields?: Record<string, unknown>; parent_id?: number | null;
  location_id?: number | null; position?: string | null; status?: string; quantity?: number | null; unit?: string | null;
  lot?: string | null; expires_on?: string | null; low_stock_at?: number | null; notes?: string; code?: string;
}

const parseSample = (r: Record<string, unknown>): Sample => ({ ...(r as unknown as Sample), fields: JSON.parse(r.fields as string) });

export function getSampleRow(db: DB, id: number): Sample {
  const r = get(db, 'SELECT * FROM sample WHERE id = ?', id);
  if (!r) throw notFound('Sample');
  return parseSample(r);
}
export function findSampleByCode(db: DB, code: string): Sample | undefined {
  const r = get(db, 'SELECT * FROM sample WHERE code = ?', String(code).trim());
  return r ? parseSample(r) : undefined;
}

function numOrNull(v: unknown, label: string): number | null {
  if (v === undefined || v === null || v === '') return null;
  const n = Number(v);
  if (!Number.isFinite(n)) throw bad(`${label} must be a number`);
  return n;
}
function dateOrNull(v: unknown, label: string): string | null {
  if (v === undefined || v === null || v === '') return null;
  const s = String(v).trim();
  if (!ISO_DATE.test(s)) throw bad(`${label} must be a date as YYYY-MM-DD`);
  return s;
}

function checkPlacement(db: DB, locationId: number | null, position: string | null, selfId: number | null): void {
  if (locationId == null) {
    if (position) throw bad('A position needs a location');
    return;
  }
  const loc = getLocation(db, locationId);
  if (loc.archived) throw bad(`Location "${loc.name}" is archived`);
  if (position) {
    if (!loc.grid_rows) throw bad(`"${loc.name}" has no grid, so samples there cannot have a position`);
    if (!positionInGrid(position, loc.grid_rows, loc.grid_cols)) throw bad(`Position ${position} is outside the ${loc.grid_rows} by ${loc.grid_cols} grid of "${loc.name}"`);
    const taken = get<{ id: number; code: string }>(db, 'SELECT id, code FROM sample WHERE location_id = ? AND position = ?', locationId, position);
    if (taken && taken.id !== selfId) throw bad(`Position ${position} in "${loc.name}" is already taken by ${taken.code}`);
  }
}

function nextCode(db: DB, type: SampleType): string {
  let n = get<{ next_number: number }>(db, 'SELECT next_number FROM sample_type WHERE id = ?', type.id)!.next_number;
  for (;;) {
    const code = `${type.prefix}-${String(n).padStart(4, '0')}`;
    n++;
    if (!get(db, 'SELECT 1 FROM sample WHERE code = ?', code)) {
      run(db, 'UPDATE sample_type SET next_number = ? WHERE id = ?', n, type.id);
      return code;
    }
  }
}

function indexSample(db: DB, s: Sample): void {
  const fieldText = Object.values(s.fields).filter((v) => typeof v === 'string').join(' ');
  reindex(db, 'sample', s.id, `${s.code} ${s.name}`, `${fieldText} ${s.lot ?? ''} ${s.notes}`);
}

export function createSample(ctx: Ctx, input: SampleInput): Sample {
  return tx(ctx.db, () => {
    const type = getType(ctx.db, Number(input.type_id));
    if (type.archived) throw bad(`Sample type "${type.name}" is archived`);
    const name = String(input.name ?? '').trim();
    if (!name) throw bad('Sample name is required');
    const fields = validateFields(type.schema, input.fields);
    const status = input.status ?? 'available';
    if (!SAMPLE_STATUSES.includes(status as never)) throw bad(`Status must be one of: ${SAMPLE_STATUSES.join(', ')}`);
    if (input.parent_id != null) getSampleRow(ctx.db, input.parent_id);
    const position = normalizePosition(input.position);
    checkPlacement(ctx.db, input.location_id ?? null, position, null);
    let code: string;
    if (input.code && String(input.code).trim()) {
      code = String(input.code).trim();
      if (!/^[A-Za-z0-9][A-Za-z0-9._-]{0,39}$/.test(code)) throw bad(`Code "${code}" may only use letters, digits, dot, dash and underscore`);
      if (get(ctx.db, 'SELECT 1 FROM sample WHERE code = ?', code)) throw bad(`Code ${code} already exists`);
    } else code = nextCode(ctx.db, type);
    const t = now();
    const { id } = run(ctx.db, `INSERT INTO sample (code, name, type_id, fields, parent_id, location_id, position, status, quantity, unit, lot, expires_on, low_stock_at, notes, created_by, created_at, updated_at)
      VALUES (?,?,?,?,?,?,?,?,?,?,?,?,?,?,?,?,?)`,
      code, name, type.id, JSON.stringify(fields), input.parent_id ?? null, input.location_id ?? null, position, status,
      numOrNull(input.quantity, 'Quantity'), input.unit?.toString().trim() || null, input.lot?.toString().trim() || null,
      dateOrNull(input.expires_on, 'Expiry date'), numOrNull(input.low_stock_at, 'Low-stock level'), input.notes ?? '', ctx.actor.id, t, t);
    const s = getSampleRow(ctx.db, id);
    indexSample(ctx.db, s);
    audit(ctx, 'create', 'sample', id, null, s);
    return s;
  });
}

export function updateSample(ctx: Ctx, id: number, patch: Partial<SampleInput>): Sample {
  return tx(ctx.db, () => {
    const before = getSampleRow(ctx.db, id);
    const type = getType(ctx.db, before.type_id);
    const fields = patch.fields === undefined ? before.fields : validateFields(type.schema, { ...before.fields, ...patch.fields });
    const status = patch.status ?? before.status;
    if (!SAMPLE_STATUSES.includes(status as never)) throw bad(`Status must be one of: ${SAMPLE_STATUSES.join(', ')}`);
    let locationId = patch.location_id === undefined ? before.location_id : patch.location_id;
    let position = patch.position === undefined ? (patch.location_id !== undefined && patch.location_id !== before.location_id ? null : before.position) : normalizePosition(patch.position);
    if (status === 'discarded') { locationId = null; position = null; }
    checkPlacement(ctx.db, locationId, position, id);
    if (patch.parent_id != null) {
      let p: number | null = patch.parent_id;
      for (let i = 0; p != null && i < 50; i++) {
        if (p === id) throw bad('A sample cannot be its own ancestor');
        p = getSampleRow(ctx.db, p).parent_id;
      }
    }
    const name = patch.name !== undefined ? String(patch.name).trim() : before.name;
    if (!name) throw bad('Sample name is required');
    run(ctx.db, `UPDATE sample SET name = ?, fields = ?, parent_id = ?, location_id = ?, position = ?, status = ?, quantity = ?, unit = ?, lot = ?, expires_on = ?, low_stock_at = ?, notes = ?, updated_at = ? WHERE id = ?`,
      name, JSON.stringify(fields), patch.parent_id === undefined ? before.parent_id : patch.parent_id, locationId, position, status,
      patch.quantity === undefined ? before.quantity : numOrNull(patch.quantity, 'Quantity'),
      patch.unit === undefined ? before.unit : patch.unit?.toString().trim() || null,
      patch.lot === undefined ? before.lot : patch.lot?.toString().trim() || null,
      patch.expires_on === undefined ? before.expires_on : dateOrNull(patch.expires_on, 'Expiry date'),
      patch.low_stock_at === undefined ? before.low_stock_at : numOrNull(patch.low_stock_at, 'Low-stock level'),
      patch.notes ?? before.notes, now(), id);
    const after = getSampleRow(ctx.db, id);
    indexSample(ctx.db, after);
    const moved = before.location_id !== after.location_id || before.position !== after.position;
    const onlyMove = moved && JSON.stringify({ ...before, location_id: 0, position: 0, updated_at: 0 }) === JSON.stringify({ ...after, location_id: 0, position: 0, updated_at: 0 });
    audit(ctx, onlyMove ? 'move' : 'update', 'sample', id, before, after);
    return after;
  });
}

/** Move several samples at once. Swaps and chains inside one call are allowed. */
export function moveSamples(ctx: Ctx, moves: { id: number; location_id: number | null; position?: string | null }[]): Sample[] {
  return tx(ctx.db, () => {
    const ids = moves.map((m) => m.id);
    const befores = new Map(ids.map((id) => [id, getSampleRow(ctx.db, id)]));
    // lift everything first so swaps do not collide on the unique slot index
    for (const id of ids) run(ctx.db, 'UPDATE sample SET position = NULL WHERE id = ?', id);
    const out: Sample[] = [];
    for (const m of moves) {
      const position = normalizePosition(m.position);
      checkPlacement(ctx.db, m.location_id, position, m.id);
      run(ctx.db, 'UPDATE sample SET location_id = ?, position = ?, updated_at = ? WHERE id = ?', m.location_id, position, now(), m.id);
      const after = getSampleRow(ctx.db, m.id);
      audit(ctx, 'move', 'sample', m.id, befores.get(m.id), after);
      out.push(after);
    }
    return out;
  });
}

export interface AliquotInput { count: number; quantity_each?: number | null; unit?: string | null; location_id?: number | null; deduct_from_parent?: boolean; name?: string }

/** Create child samples of the same type. They fill the free slots of the target box in order. */
export function aliquot(ctx: Ctx, parentId: number, input: AliquotInput): Sample[] {
  const count = Number(input.count);
  if (!Number.isInteger(count) || count < 1 || count > 384) throw bad('Aliquot count must be between 1 and 384');
  return tx(ctx.db, () => {
    const parent = getSampleRow(ctx.db, parentId);
    const each = numOrNull(input.quantity_each, 'Quantity per aliquot');
    let slots: (string | null)[] = Array(count).fill(null);
    if (input.location_id != null) {
      const loc = getLocation(ctx.db, input.location_id);
      if (loc.grid_rows) {
        const free = freeSlots(ctx.db, loc.id);
        if (free.length < count) throw bad(`"${loc.name}" has ${free.length} free ${free.length === 1 ? 'slot' : 'slots'}, ${count} needed`);
        slots = free.slice(0, count);
      }
    }
    const out: Sample[] = [];
    for (let i = 0; i < count; i++) {
      out.push(createSample(ctx, {
        type_id: parent.type_id, name: input.name?.trim() || parent.name, fields: parent.fields, parent_id: parent.id,
        location_id: input.location_id ?? null, position: slots[i], quantity: each, unit: input.unit ?? parent.unit, lot: parent.lot, expires_on: parent.expires_on,
      }));
    }
    if (input.deduct_from_parent && each != null && parent.quantity != null) {
      const left = Math.max(0, parent.quantity - each * count);
      updateSample(ctx, parent.id, { quantity: left, status: left === 0 ? 'depleted' : parent.status });
    }
    return out;
  });
}

export interface SampleListRow {
  id: number; code: string; name: string; type_id: number; type: string; status: string; location_id: number | null;
  position: string | null; quantity: number | null; unit: string | null; lot: string | null; expires_on: string | null;
  parent_id: number | null; parent_code: string | null; fields: Record<string, unknown>; created_at: string; updated_at: string; location_path: string;
}
export interface SampleQuery { type_id?: number; status?: string; q?: string; location_id?: number; inventory?: boolean; limit?: number; offset?: number; ids?: number[]; sort?: string }

export function listSamples(db: DB, query: SampleQuery = {}): { rows: SampleListRow[]; total: number } {
  const where: string[] = [];
  const params: unknown[] = [];
  if (query.type_id) { where.push('s.type_id = ?'); params.push(query.type_id); }
  if (query.status) { where.push('s.status = ?'); params.push(query.status); }
  else if (!query.ids) where.push(`s.status != 'discarded'`);
  if (query.location_id) {
    where.push(`s.location_id IN (WITH RECURSIVE sub(id) AS (SELECT ? UNION ALL SELECT l.id FROM location l JOIN sub ON l.parent_id = sub.id) SELECT id FROM sub)`);
    params.push(query.location_id);
  }
  if (query.inventory !== undefined) where.push(`t.is_inventory = ${query.inventory ? 1 : 0}`);
  if (query.ids) { where.push(`s.id IN (${query.ids.map(() => '?').join(',') || 'NULL'})`); params.push(...query.ids); }
  if (query.q && query.q.trim()) {
    const q = query.q.trim();
    const fts = q.split(/\s+/).map((w) => `"${w.replace(/"/g, '""')}"*`).join(' ');
    where.push(`(s.code LIKE ? OR s.name LIKE ? OR s.id IN (SELECT ref_id FROM search_index WHERE kind = 'sample' AND search_index MATCH ?))`);
    params.push(`%${q}%`, `%${q}%`, fts);
  }
  const w = where.length ? `WHERE ${where.join(' AND ')}` : '';
  const sortable: Record<string, string> = { code: 's.code', name: 's.name', type: 't.name', status: 's.status', created_at: 's.created_at', updated_at: 's.updated_at', expires_on: 's.expires_on', quantity: 's.quantity' };
  const [sk, sd] = (query.sort ?? 'created_at:desc').split(':');
  const order = `${sortable[sk] ?? 's.created_at'} ${sd === 'asc' ? 'ASC' : 'DESC'}, s.id DESC`;
  const total = get<{ n: number }>(db, `SELECT count(*) n FROM sample s JOIN sample_type t ON t.id = s.type_id ${w}`, ...params)!.n;
  const rows = all(db, `
    SELECT s.id, s.code, s.name, s.type_id, t.name type, s.status, s.location_id, s.position, s.quantity, s.unit, s.lot, s.expires_on, s.low_stock_at, s.notes,
           s.parent_id, p.code parent_code, s.fields, s.created_at, s.updated_at
    FROM sample s JOIN sample_type t ON t.id = s.type_id LEFT JOIN sample p ON p.id = s.parent_id
    ${w} ORDER BY ${order} LIMIT ? OFFSET ?`, ...params, Math.min(query.limit ?? 100, 5000), query.offset ?? 0);
  const paths = new Map<number, string>();
  return {
    total,
    rows: rows.map((r) => {
      const lid = r.location_id as number | null;
      if (lid != null && !paths.has(lid)) paths.set(lid, locationPath(db, lid));
      return { ...(r as unknown as SampleListRow), fields: JSON.parse(r.fields as string), location_path: lid != null ? paths.get(lid)! : '' };
    }),
  };
}

export interface LineageNode { id: number; code: string; name: string; type: string; status: string; parent_id: number | null; created_at: string; focus: boolean }

/** The whole family tree of a sample: its root ancestor and every descendant of that root. */
export function lineage(db: DB, id: number): { root_id: number; nodes: LineageNode[] } {
  getSampleRow(db, id);
  const root = get<{ id: number }>(db, `
    WITH RECURSIVE up(id, parent_id, depth) AS (
      SELECT id, parent_id, 0 FROM sample WHERE id = ?
      UNION ALL SELECT s.id, s.parent_id, up.depth + 1 FROM sample s JOIN up ON s.id = up.parent_id WHERE up.depth < 50
    ) SELECT id FROM up WHERE parent_id IS NULL OR depth = 50 ORDER BY depth DESC LIMIT 1`, id)!;
  const nodes = all<Omit<LineageNode, 'focus'>>(db, `
    WITH RECURSIVE down(id, depth) AS (
      SELECT ?, 0 UNION ALL SELECT s.id, down.depth + 1 FROM sample s JOIN down ON s.parent_id = down.id WHERE down.depth < 50
    )
    SELECT s.id, s.code, s.name, t.name type, s.status, s.parent_id, s.created_at
    FROM down JOIN sample s ON s.id = down.id JOIN sample_type t ON t.id = s.type_id ORDER BY down.depth, s.code LIMIT 2000`, root.id);
  return { root_id: root.id, nodes: nodes.map((n) => ({ ...n, focus: n.id === id })) };
}

export function sampleDetail(db: DB, id: number) {
  const s = getSampleRow(db, id);
  const type = getType(db, s.type_id);
  const parent = s.parent_id ? get<{ id: number; code: string; name: string }>(db, 'SELECT id, code, name FROM sample WHERE id = ?', s.parent_id) : null;
  const children = all<{ id: number; code: string; name: string; status: string }>(db, 'SELECT id, code, name, status FROM sample WHERE parent_id = ? ORDER BY code', id);
  const entries = all<{ id: number; title: string; entry_date: string; status: string }>(db, `
    SELECT e.id, e.title, e.entry_date, e.status FROM entry e JOIN entry_sample es ON es.entry_id = e.id WHERE es.sample_id = ? ORDER BY e.entry_date DESC`, id);
  const results = all<{ result_set_id: number; name: string; assay: string; n: number }>(db, `
    SELECT rs.id result_set_id, rs.name, rs.assay, count(*) n FROM result r JOIN result_set rs ON rs.id = r.result_set_id WHERE r.sample_id = ? GROUP BY rs.id ORDER BY rs.created_at DESC`, id);
  const creator = s.created_by ? get<{ display_name: string }>(db, 'SELECT display_name FROM person WHERE id = ?', s.created_by)?.display_name ?? null : null;
  return { ...s, type: { id: type.id, name: type.name, schema: type.schema, is_inventory: type.is_inventory }, location_path: locationPath(db, s.location_id), parent, children, entries, results, created_by_name: creator };
}
