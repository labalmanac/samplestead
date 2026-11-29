import { Ctx, audit } from './audit.js';
import { DB, all, bad, get, notFound, now, run, tx } from './db.js';
import { findSampleByCode } from './samples.js';

export interface ResultRowInput {
  sample_id?: number | null; sample_code?: string | null; well?: string | null; analyte: string;
  value?: number | string | null; text_value?: string | null; unit?: string | null;
  compound?: string | null; dose?: number | string | null; dose_unit?: string | null; replicate?: number | string | null;
  extra?: Record<string, unknown>;
}
export interface ResultSetInput { name: string; assay?: string; run_date?: string | null; entry_id?: number | null; notes?: string; source_attachment_id?: number | null }
export interface ResultSet { id: number; name: string; assay: string; run_date: string | null; entry_id: number | null; source_attachment_id: number | null; notes: string; created_by: number | null; created_at: string }

const WELL = /^([A-P])0*(\d{1,2})$/i;
export function normalizeWell(w: unknown): string | null {
  if (w == null || w === '') return null;
  const m = WELL.exec(String(w).trim());
  if (!m) throw bad(`Well "${String(w)}" is not valid. Use a row letter and column number, for example C7`);
  return `${m[1].toUpperCase()}${Number(m[2])}`;
}
function num(v: unknown): number | null {
  if (v == null || v === '') return null;
  const n = typeof v === 'number' ? v : Number(String(v).trim().replace(/,(?=\d{1,2}$)/, '.'));
  return Number.isFinite(n) ? n : null;
}

export function createResultSet(ctx: Ctx, meta: ResultSetInput, rows: ResultRowInput[]): ResultSet & { row_count: number; unmatched_samples: string[] } {
  const name = String(meta.name ?? '').trim();
  if (!name) throw bad('Result set name is required');
  if (!rows.length) throw bad('A result set needs at least one row');
  if (rows.length > 200_000) throw bad('A result set is limited to 200,000 rows');
  return tx(ctx.db, () => {
    if (meta.entry_id != null && !get(ctx.db, 'SELECT 1 FROM entry WHERE id = ?', meta.entry_id)) throw notFound('Entry');
    const { id } = run(ctx.db, 'INSERT INTO result_set (name, assay, run_date, entry_id, source_attachment_id, notes, created_by, created_at) VALUES (?,?,?,?,?,?,?,?)',
      name, meta.assay ?? '', meta.run_date || null, meta.entry_id ?? null, meta.source_attachment_id ?? null, meta.notes ?? '', ctx.actor.id, now());
    const ins = ctx.db.prepare('INSERT INTO result (result_set_id, sample_id, well, analyte, value, text_value, unit, compound, dose, dose_unit, replicate, extra) VALUES (?,?,?,?,?,?,?,?,?,?,?,?)');
    const codeCache = new Map<string, number | null>();
    const unmatched = new Set<string>();
    rows.forEach((r, i) => {
      const analyte = String(r.analyte ?? '').trim();
      if (!analyte) throw bad(`Row ${i + 1} has no analyte`);
      let sampleId = r.sample_id ?? null;
      if (sampleId == null && r.sample_code) {
        const code = String(r.sample_code).trim();
        if (!codeCache.has(code)) codeCache.set(code, findSampleByCode(ctx.db, code)?.id ?? null);
        sampleId = codeCache.get(code)!;
        if (sampleId == null) unmatched.add(code);
      }
      const value = num(r.value);
      const text = r.text_value ?? (value == null && r.value != null && r.value !== '' ? String(r.value) : null);
      const extra = { ...(r.extra ?? {}) };
      if (sampleId == null && r.sample_code) extra.sample_code = String(r.sample_code).trim();
      ins.run(id, sampleId, normalizeWell(r.well), analyte, value, text, r.unit?.toString().trim() || null, r.compound?.toString().trim() || null,
        num(r.dose), r.dose_unit?.toString().trim() || null, num(r.replicate), JSON.stringify(extra));
    });
    audit(ctx, 'create', 'result_set', id, null, { name, assay: meta.assay ?? '', run_date: meta.run_date ?? null, entry_id: meta.entry_id ?? null, row_count: rows.length });
    return { ...getResultSetMeta(ctx.db, id), row_count: rows.length, unmatched_samples: [...unmatched] };
  });
}

function getResultSetMeta(db: DB, id: number): ResultSet {
  const rs = get<ResultSet>(db, 'SELECT * FROM result_set WHERE id = ?', id);
  if (!rs) throw notFound('Result set');
  return rs;
}
export function listResultSets(db: DB) {
  return all<ResultSet & { row_count: number; author: string | null; analytes: string }>(db, `
    SELECT rs.*, (SELECT count(*) FROM result r WHERE r.result_set_id = rs.id) row_count, u.display_name author,
      (SELECT group_concat(a, ', ') FROM (SELECT DISTINCT analyte a FROM result r WHERE r.result_set_id = rs.id LIMIT 6)) analytes
    FROM result_set rs LEFT JOIN person u ON u.id = rs.created_by ORDER BY rs.id DESC`);
}
export function getResultSet(db: DB, id: number, limit = 5000) {
  const rs = getResultSetMeta(db, id);
  const rows = all(db, `
    SELECT r.id, r.sample_id, s.code sample_code, r.well, r.analyte, r.value, r.text_value, r.unit, r.compound, r.dose, r.dose_unit, r.replicate, r.extra
    FROM result r LEFT JOIN sample s ON s.id = r.sample_id WHERE r.result_set_id = ? ORDER BY r.id LIMIT ?`, id, limit);
  const total = get<{ n: number }>(db, 'SELECT count(*) n FROM result WHERE result_set_id = ?', id)!.n;
  const analytes = all<{ analyte: string; n: number; wells: number; compounds: number }>(db, `
    SELECT analyte, count(*) n, count(well) wells, count(DISTINCT compound) compounds FROM result WHERE result_set_id = ? GROUP BY analyte ORDER BY analyte`, id);
  return { ...rs, total, rows: rows.map((r) => ({ ...r, extra: JSON.parse(r.extra as string) })), analytes };
}
export function deleteResultSet(ctx: Ctx, id: number): void {
  tx(ctx.db, () => {
    const rs = getResultSetMeta(ctx.db, id);
    const n = get<{ n: number }>(ctx.db, 'SELECT count(*) n FROM result WHERE result_set_id = ?', id)!.n;
    run(ctx.db, 'DELETE FROM result WHERE result_set_id = ?', id);
    run(ctx.db, 'DELETE FROM result_set WHERE id = ?', id);
    audit(ctx, 'delete', 'result_set', id, { ...rs, row_count: n }, null);
  });
}
