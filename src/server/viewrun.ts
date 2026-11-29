import { Block, FitResult, QueryResult, ViewData, ViewSpec, parseViewSpec } from '../shared/viewspec.js';
import { history } from './audit.js';
import { DB, get } from './db.js';
import { fit4pl } from './fit.js';
import { getEntry, getProtocol } from './notebook.js';
import { QueryRunner } from './queryrunner.js';
import { boxContents, findSampleByCode, lineage, sampleDetail } from './samples.js';

export interface ViewDeps { db: DB; runner: QueryRunner }

function resolveSampleId(db: DB, ref: string): number | null {
  const byCode = findSampleByCode(db, ref);
  if (byCode) return byCode.id;
  if (/^\d+$/.test(ref)) return get<{ id: number }>(db, 'SELECT id FROM sample WHERE id = ?', Number(ref))?.id ?? null;
  return null;
}
function resolveRecord(db: DB, kind: 'sample' | 'entry' | 'protocol', ref: string): number | null {
  if (kind === 'sample') return resolveSampleId(db, ref);
  if (kind === 'entry') return /^\d+$/.test(ref) ? get<{ id: number }>(db, 'SELECT id FROM entry WHERE id = ?', Number(ref))?.id ?? null : null;
  if (/^\d+$/.test(ref)) return get<{ id: number }>(db, 'SELECT id FROM protocol WHERE id = ?', Number(ref))?.id ?? null;
  return get<{ id: number }>(db, 'SELECT id FROM protocol WHERE name = ?', ref)?.id ?? null;
}

function needColumns(q: QueryResult | undefined, qid: string, fields: (string | undefined)[]): string | null {
  if (!q) return `Query "${qid}" is not defined`;
  if (q.error) return `Query "${qid}" failed: ${q.error}`;
  const missing = fields.filter((f): f is string => !!f && !q.columns.includes(f));
  if (missing.length) return `Query "${qid}" has no column ${missing.map((m) => `"${m}"`).join(', ')}. Its columns are: ${q.columns.join(', ') || '(none)'}`;
  return null;
}

function blockData(deps: ViewDeps, b: Block, queries: Record<string, QueryResult>): Record<string, unknown> | null {
  const { db } = deps;
  switch (b.type) {
    case 'table': {
      const err = needColumns(queries[b.query], b.query, (b.columns ?? []).map((c) => c.field));
      return err ? { error: err } : null;
    }
    case 'chart': {
      const err = needColumns(queries[b.query], b.query, [b.x.field, b.y.aggregate === 'count' ? undefined : b.y.field, b.color?.field, b.facet?.field]);
      return err ? { error: err } : null;
    }
    case 'stats': {
      const err = needColumns(queries[b.query], b.query, b.tiles.map((t) => t.field));
      if (err) return { error: err };
      return queries[b.query].row_count === 0 ? { error: `Query "${b.query}" returned no rows, so there is nothing to show` } : null;
    }
    case 'plate': {
      const err = needColumns(queries[b.query], b.query, [b.well, b.value, b.label]);
      return err ? { error: err } : null;
    }
    case 'timeline': {
      const err = needColumns(queries[b.query], b.query, [b.date, b.label, b.kind, b.detail]);
      return err ? { error: err } : null;
    }
    case 'box': {
      let box;
      try { box = boxContents(db, b.location_id); } catch { return { error: `Location ${b.location_id} does not exist` }; }
      if (!box.rows) return { error: `"${box.location.name}" has no grid. Use a table instead` };
      let highlight: (number | string)[] = [];
      if (b.highlight) {
        const err = needColumns(queries[b.highlight.query], b.highlight.query, [b.highlight.field]);
        if (err) return { error: err };
        const q = queries[b.highlight.query];
        const idx = q.columns.indexOf(b.highlight.field);
        highlight = q.rows.map((r) => r[idx] as number | string).filter((v) => v != null);
      }
      return { box, highlight };
    }
    case 'lineage': {
      const id = resolveSampleId(db, b.sample);
      if (id == null) return { error: `Sample "${b.sample}" does not exist` };
      return { lineage: lineage(db, id) };
    }
    case 'record': {
      const id = resolveRecord(db, b.kind, b.ref);
      if (id == null) return { error: `${b.kind} "${b.ref}" does not exist` };
      if (b.kind === 'sample') return { record: sampleDetail(db, id) };
      if (b.kind === 'entry') return { record: getEntry(db, id) };
      const p = getProtocol(db, id);
      return { record: { id: p.id, name: p.name, version: p.versions[0].version, body_md: p.versions[0].body_md, created_at: p.versions[0].created_at } };
    }
    case 'history': {
      const id = resolveRecord(db, b.kind, b.ref);
      if (id == null) return { error: `${b.kind} "${b.ref}" does not exist` };
      return { history: history(db, b.kind, id).slice(0, 60) };
    }
    case 'dose_response': {
      const q = queries[b.query];
      const err = needColumns(q, b.query, [b.dose, b.response, b.group]);
      if (err) return { error: err };
      const di = q.columns.indexOf(b.dose), ri = q.columns.indexOf(b.response), gi = b.group ? q.columns.indexOf(b.group) : -1;
      const groups = new Map<string, { dose: number; response: number }[]>();
      for (const row of q.rows) {
        const dose = Number(row[di]), response = Number(row[ri]);
        if (row[di] == null || row[ri] == null || !Number.isFinite(dose) || !Number.isFinite(response)) continue;
        const g = gi >= 0 ? String(row[gi] ?? '') : '';
        if (!groups.has(g)) groups.set(g, []);
        groups.get(g)!.push({ dose, response });
      }
      if (!groups.size) return { error: `Query "${b.query}" returned no numeric dose and response pairs` };
      const fits: FitResult[] = [...groups.entries()].slice(0, 24).map(([g, pts]) => fit4pl(pts, g));
      return { fits };
    }
    case 'callout':
      return null;
  }
}

/** Validate a spec, run its queries read-only and gather what each block needs. */
export async function runView(deps: ViewDeps, rawSpec: unknown): Promise<ViewData> {
  const spec: ViewSpec = parseViewSpec(rawSpec);
  const queries: Record<string, QueryResult> = {};
  for (const q of spec.queries) queries[q.id] = await deps.runner.run(q.sql);
  const blocks = spec.blocks.map((b) => {
    try { return blockData(deps, b, queries); } catch (e) { return { error: e instanceof Error ? e.message : 'This block could not be built' }; }
  });
  return { spec, queries, blocks, ran_at: new Date().toISOString() };
}

/** Problems the agent should fix before a view is shown. Empty means the view is sound. */
export function viewProblems(data: ViewData): string[] {
  const out: string[] = [];
  for (const [id, q] of Object.entries(data.queries)) if (q.error) out.push(`Query "${id}" failed: ${q.error}`);
  data.blocks.forEach((b, i) => {
    const err = b && typeof b.error === 'string' ? b.error : null;
    if (err && !out.some((o) => err.includes(o))) out.push(`Block ${i + 1} (${data.spec.blocks[i].type}): ${err}`);
  });
  return [...new Set(out)];
}
