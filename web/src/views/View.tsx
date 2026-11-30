import { ReactNode, createContext, useContext, useEffect, useMemo, useRef, useState } from 'react';
import type { Block, FitResult, Format, QueryResult, ViewData } from '../../../src/shared/viewspec';
import { PLATE_DIMS } from '../../../src/shared/viewspec';
import { Icon } from '../brand/icons';
import { Markdown } from '../md';
import { BoxData, BoxGrid } from './BoxGrid';
import { chartSpec, doseResponseSpec } from './chart';
import { cssVar, downloadText, fmt, fmtDate, fmtNumber, inkOn, isNumericColumn, labelOf, mix, toCsv } from './format';

export type LinkKind = 'sample' | 'entry' | 'protocol' | 'result_set' | 'location';
/** How a view links to records. The web app gives routes; the MCP view gives none, so codes stay plain text. */
export interface ViewEnv { href: (kind: LinkKind, ref: string | number) => string | undefined }
const Env = createContext<ViewEnv>({ href: () => undefined });
export const ViewEnvProvider = Env.Provider;

function RecordLink({ kind, value, children }: { kind: LinkKind; value: string | number; children?: ReactNode }) {
  const href = useContext(Env).href(kind, value);
  const cls = kind === 'sample' && children == null ? 'code' : undefined;
  return href ? <a className={cls} href={href}>{children ?? String(value)}</a> : <span className={cls}>{children ?? String(value)}</span>;
}

/* ───────── charts ───────── */

export function VegaChart({ spec }: { spec: Record<string, unknown> }) {
  const host = useRef<HTMLDivElement>(null);
  const [err, setErr] = useState<string | null>(null);
  const [scheme, setScheme] = useState(0);
  useEffect(() => {
    const mq = window.matchMedia('(prefers-color-scheme: dark)');
    const on = () => setScheme((n) => n + 1);
    mq.addEventListener('change', on);
    return () => mq.removeEventListener('change', on);
  }, []);
  useEffect(() => {
    let dead = false;
    let fin: (() => void) | undefined;
    (async () => {
      try {
        const [{ default: embed }, { expressionInterpreter }] = await Promise.all([import('vega-embed'), import('vega-interpreter')]);
        if (dead || !host.current) return;
        // the interpreter evaluates chart expressions without eval, so the page can keep a strict content policy
        const res = await embed(host.current, spec as never, { actions: false, renderer: 'svg', ast: true, expr: expressionInterpreter, tooltip: { theme: 'custom' } } as never);
        fin = () => res.finalize();
        if (dead) fin();
      } catch (e) { if (!dead) setErr(e instanceof Error ? e.message : 'The chart could not be drawn'); }
    })();
    return () => { dead = true; fin?.(); };
  }, [spec, scheme]);
  if (err) return <div className="notice error">This chart could not be drawn: {err}</div>;
  return <div className="chart-host" ref={host} />;
}

/* ───────── blocks ───────── */

function Cell({ v, format }: { v: unknown; format?: Format }) {
  if (v == null || v === '') return <span className="muted">–</span>;
  if (format === 'sample') return <RecordLink kind="sample" value={String(v)} />;
  if (format === 'entry') return <RecordLink kind="entry" value={String(v)}>Entry {String(v)}</RecordLink>;
  if (format === 'location') return <RecordLink kind="location" value={String(v)}>Location {String(v)}</RecordLink>;
  return <>{fmt(v, format)}</>;
}

export function DataTable({ q, columns, pageSize = 15, name = 'table' }: { q: QueryResult; columns?: { field: string; label?: string; format?: Format }[]; pageSize?: number; name?: string }) {
  const cols = useMemo(() => (columns?.length ? columns : q.columns.map((field) => ({ field } as { field: string; label?: string; format?: Format }))).map((c) => {
    const i = q.columns.indexOf(c.field);
    const looksLikeCode = !c.format && i >= 0 && /^(code|sample|sample_code|parent_code)$/i.test(c.field) && q.rows.slice(0, 20).every((r) => r[i] == null || /^[A-Z]{2,5}-\d{4,}$/.test(String(r[i])));
    return { ...c, i, format: c.format ?? (looksLikeCode ? 'sample' as Format : undefined), numeric: i >= 0 && isNumericColumn(q, i) && c.format !== 'entry' && c.format !== 'location' };
  }).filter((c) => c.i >= 0), [q, columns]);
  const [sort, setSort] = useState<{ i: number; dir: 1 | -1 } | null>(null);
  const [page, setPage] = useState(0);
  const rows = useMemo(() => {
    if (!sort) return q.rows;
    return [...q.rows].sort((a, b) => {
      const x = a[sort.i], y = b[sort.i];
      if (x == null) return 1; if (y == null) return -1;
      return (typeof x === 'number' && typeof y === 'number' ? x - y : String(x).localeCompare(String(y), undefined, { numeric: true })) * sort.dir;
    });
  }, [q, sort]);
  if (!q.rows.length) return <div className="empty">Nothing matched.</div>;
  const pages = Math.ceil(rows.length / pageSize);
  const shown = rows.slice(page * pageSize, page * pageSize + pageSize);
  return (
    <div>
      <div className="table-wrap">
        <table>
          <thead><tr>{cols.map((c) => (
            <th key={c.field} className={`sortable${c.numeric ? ' num' : ''}`} onClick={() => { setSort((s) => (s && s.i === c.i ? (s.dir === 1 ? { i: c.i, dir: -1 } : null) : { i: c.i, dir: 1 })); setPage(0); }} aria-sort={sort?.i === c.i ? (sort.dir === 1 ? 'ascending' : 'descending') : 'none'}>
              {c.label ?? labelOf(c.field)}{sort?.i === c.i ? <Icon name={sort.dir === 1 ? 'up' : 'down'} /> : null}
            </th>))}</tr></thead>
          <tbody>{shown.map((r, ri) => <tr key={ri}>{cols.map((c) => <td key={c.field} className={c.numeric ? 'num' : ''}><Cell v={r[c.i]} format={c.format} /></td>)}</tr>)}</tbody>
        </table>
      </div>
      <div className="pager no-print">
        <span>{q.row_count} row{q.row_count === 1 ? '' : 's'}{q.truncated ? ' (capped: narrow the question to see the rest)' : ''}</span>
        <span className="grow" />
        {pages > 1 && <>
          <button className="sm ghost" disabled={page === 0} onClick={() => setPage(page - 1)}>Previous</button>
          <span>{page + 1} of {pages}</span>
          <button className="sm ghost" disabled={page >= pages - 1} onClick={() => setPage(page + 1)}>Next</button>
        </>}
        <button className="sm ghost" onClick={() => downloadText(`${name.replace(/[^\w-]+/g, '-').slice(0, 60) || 'table'}.csv`, toCsv(cols.map((c) => c.label ?? c.field), rows.map((r) => cols.map((c) => r[c.i]))))}>Download CSV</button>
      </div>
    </div>
  );
}

function Stats({ b, q }: { b: Extract<Block, { type: 'stats' }>; q: QueryResult }) {
  const row = q.rows[0] ?? [];
  return (
    <div className="tiles">
      {b.tiles.map((t, i) => {
        const v = row[q.columns.indexOf(t.field)];
        return <div className="tile" key={i}><div className="label">{t.label}</div><div className="value">{v == null ? '–' : fmt(v, t.format)}{t.unit && v != null ? <span className="unit">{t.unit}</span> : null}</div></div>;
      })}
    </div>
  );
}

function Plate({ b, q }: { b: Extract<Block, { type: 'plate' }>; q: QueryResult }) {
  const [hover, setHover] = useState<string | null>(null);
  const [rows, cols] = PLATE_DIMS[b.size] ?? PLATE_DIMS[96];
  const wi = q.columns.indexOf(b.well), vi = q.columns.indexOf(b.value), li = b.label ? q.columns.indexOf(b.label) : -1;
  const wells = new Map<string, { v: number | null; label?: string }>();
  for (const r of q.rows) {
    const m = /^([A-Za-z]{1,2})0*(\d{1,2})$/.exec(String(r[wi] ?? '').trim());
    if (!m) continue;
    wells.set(`${m[1].toUpperCase()}${Number(m[2])}`, { v: typeof r[vi] === 'number' ? (r[vi] as number) : r[vi] == null ? null : Number(r[vi]), label: li >= 0 && r[li] != null ? String(r[li]) : undefined });
  }
  const vals = [...wells.values()].map((w) => w.v).filter((v): v is number => v != null && Number.isFinite(v));
  const log = b.scale === 'log' && vals.every((v) => v > 0);
  const tr = (v: number) => (log ? Math.log10(v) : v);
  const lo = vals.length ? Math.min(...vals.map(tr)) : 0, hi = vals.length ? Math.max(...vals.map(tr)) : 1;
  const [c0, c1] = [cssVar('--seq-lo'), cssVar('--seq-hi')];
  const rowName = (r: number) => String.fromCharCode(65 + r);
  const cls = b.size === 384 ? 'w384' : b.size <= 24 ? 'wbig' : '';
  return (
    <div>
      <div className="table-wrap">
        <div className={`gridbox ${cls}`} style={{ gridTemplateColumns: `18px repeat(${cols}, max-content)` }} role="img" aria-label={`${b.size}-well plate coloured by ${b.value}. Lowest ${vals.length ? fmtNumber(Math.min(...vals)) : 'none'}, highest ${vals.length ? fmtNumber(Math.max(...vals)) : 'none'}.`}>
          <div />
          {Array.from({ length: cols }, (_, c) => <div key={c} className="hdr">{b.size === 384 && c % 2 ? '' : c + 1}</div>)}
          {Array.from({ length: rows }, (_, r) => [
            <div key={`h${r}`} className="hdr">{rowName(r)}</div>,
            ...Array.from({ length: cols }, (_, c) => {
              const id = `${rowName(r)}${c + 1}`;
              const w = wells.get(id);
              if (!w || w.v == null || !Number.isFinite(w.v)) return <div key={id} className="well none" onMouseEnter={() => setHover(`${id}: no value`)} onMouseLeave={() => setHover(null)} />;
              const bg = mix(c0, c1, hi === lo ? 0.5 : (tr(w.v) - lo) / (hi - lo));
              const text = `${id}: ${fmtNumber(w.v)}${w.label ? ` · ${w.label}` : ''}`;
              return <div key={id} className="well" style={{ background: bg, color: inkOn(bg), borderColor: bg }} title={text} onMouseEnter={() => setHover(text)} onMouseLeave={() => setHover(null)}>{b.size <= 24 ? fmtNumber(w.v) : ''}</div>;
            }),
          ])}
        </div>
      </div>
      <div className="ramp"><span>{vals.length ? fmtNumber(Math.min(...vals)) : ''}</span><i /><span>{vals.length ? fmtNumber(Math.max(...vals)) : ''}</span><span className="what">{labelOf(b.value)}{log ? ' (log scale)' : ''}</span></div>
      <div className="hover-read" aria-live="polite">{hover ?? `${wells.size} of ${b.size} wells have a value. Point at a well to read it.`}</div>
    </div>
  );
}

interface LNode { id: number; code: string; name: string; type: string; status: string; parent_id: number | null; focus: boolean }
export function LineageTree({ data }: { data: { root_id: number; nodes: LNode[] } }) {
  const kids = new Map<number | null, LNode[]>();
  for (const n of data.nodes) { const k = n.parent_id; if (!kids.has(k)) kids.set(k, []); kids.get(k)!.push(n); }
  const root = data.nodes.find((n) => n.id === data.root_id);
  const render = (n: LNode): ReactNode => {
    const children = kids.get(n.id) ?? [];
    return (
      <li key={n.id}>
        <span className={`node${n.focus ? ' focus' : ''}`}><RecordLink kind="sample" value={n.code} /><span>{n.name}</span><span className={`badge ${n.status}`}>{n.status.replace('_', ' ')}</span></span>
        {children.length > 0 && <ul>{children.map(render)}</ul>}
      </li>
    );
  };
  if (!root) return <div className="empty">No lineage.</div>;
  return <ul className="tree">{render(root)}</ul>;
}

function Timeline({ b, q }: { b: Extract<Block, { type: 'timeline' }>; q: QueryResult }) {
  const ix = (f?: string) => (f ? q.columns.indexOf(f) : -1);
  const [di, li, ki, xi] = [ix(b.date), ix(b.label), ix(b.kind), ix(b.detail)];
  if (!q.rows.length) return <div className="empty">Nothing happened in this period.</div>;
  const rows = [...q.rows].sort((a, c) => String(a[di]).localeCompare(String(c[di]))).slice(0, 200);
  return (
    <div className="timeline">
      {rows.map((r, i) => (
        <div className="ev" key={i}>
          <div className="row"><span className="muted small nowrap">{fmtDate(r[di], String(r[di]).length > 10)}</span>{ki >= 0 && r[ki] != null && <span className="badge plain">{String(r[ki])}</span>}<b>{String(r[li] ?? '')}</b></div>
          {xi >= 0 && r[xi] != null && <div className="muted small">{String(r[xi]).slice(0, 400)}</div>}
        </div>
      ))}
    </div>
  );
}

function flat(o: unknown, prefix = ''): Record<string, unknown> {
  const out: Record<string, unknown> = {};
  if (!o || typeof o !== 'object') return out;
  for (const [k, v] of Object.entries(o as Record<string, unknown>)) {
    if (v && typeof v === 'object' && !Array.isArray(v)) Object.assign(out, flat(v, `${prefix}${k}.`));
    else out[`${prefix}${k}`] = v;
  }
  return out;
}
const HIDE = new Set(['updated_at', 'created_at', 'id', 'created_by', 'pw_hash']);
const show = (v: unknown) => (v == null || v === '' ? 'empty' : typeof v === 'object' ? JSON.stringify(v) : String(v));
export interface AuditRow { id: number; at: string; actor_name: string; via: string; action: string; entity: string; entity_id: number | null; before: string | null; after: string | null; reason?: string | null }
export function AuditDiff({ row }: { row: AuditRow }) {
  const parse = (s: string | null) => { try { return s ? JSON.parse(s) : null; } catch { return null; } };
  const before = flat(parse(row.before)), after = flat(parse(row.after));
  const keys = [...new Set([...Object.keys(before), ...Object.keys(after)])].filter((k) => !HIDE.has(k) && JSON.stringify(before[k]) !== JSON.stringify(after[k]));
  if (!row.before) return <span className="diff muted">{Object.entries(after).filter(([k, v]) => !HIDE.has(k) && v != null && v !== '').slice(0, 6).map(([k, v]) => `${k.replace(/^fields\./, '')}: ${show(v).slice(0, 60)}`).join(' · ')}</span>;
  if (!keys.length) return <span className="diff muted">no field changes</span>;
  return <span className="diff">{keys.slice(0, 12).map((k) => <span key={k} style={{ marginRight: 10 }}>{k.replace(/^fields\./, '')}: <del>{show(before[k]).slice(0, 80)}</del> <ins>{show(after[k]).slice(0, 80)}</ins></span>)}</span>;
}
const VIA: Record<string, string> = { user: '', agent: 'through the assistant', import: 'by import', system: 'by the system', mcp: 'through MCP' };
export function HistoryList({ rows }: { rows: AuditRow[] }) {
  if (!rows.length) return <div className="empty">No history yet.</div>;
  return (
    <div className="timeline">
      {rows.map((r) => (
        <div className="ev" key={r.id}>
          <div className="row"><span className="muted small nowrap">{fmtDate(r.at, true)}</span><b>{r.actor_name}</b><span>{r.action.replace(/_/g, ' ')}</span>{VIA[r.via] ? <span className="badge plain">{VIA[r.via]}</span> : null}</div>
          <AuditDiff row={r} />
          {r.reason && <div className="muted small">Reason: {r.reason}</div>}
        </div>
      ))}
    </div>
  );
}

function RecordCard({ kind, record }: { kind: string; record: any }) {
  if (kind === 'sample') {
    const props: Record<string, { title?: string; unit?: string }> = record.type?.schema?.properties ?? {};
    return (
      <div>
        <div className="row" style={{ marginBottom: 8 }}><RecordLink kind="sample" value={record.code} /><b>{record.name}</b><span className={`badge ${record.status}`}>{String(record.status).replace('_', ' ')}</span><span className="muted">{record.type?.name}</span></div>
        <dl className="kv">
          {record.location_path && <><dt>Location</dt><dd>{record.location_path}{record.position ? `, slot ${record.position}` : ''}</dd></>}
          {record.quantity != null && <><dt>Quantity</dt><dd>{fmtNumber(record.quantity)} {record.unit ?? ''}</dd></>}
          {record.lot && <><dt>Lot</dt><dd>{record.lot}</dd></>}
          {record.expires_on && <><dt>Expires</dt><dd>{record.expires_on}</dd></>}
          {record.parent && <><dt>Derived from</dt><dd><RecordLink kind="sample" value={record.parent.code} /> {record.parent.name}</dd></>}
          {Object.entries(record.fields ?? {}).filter(([, v]) => v != null && v !== '').map(([k, v]) => <span key={k} style={{ display: 'contents' }}><dt>{props[k]?.title ?? k}</dt><dd>{fmt(v)}{props[k]?.unit ? ` ${props[k].unit}` : ''}</dd></span>)}
          {record.notes && <><dt>Notes</dt><dd>{record.notes}</dd></>}
        </dl>
      </div>
    );
  }
  if (kind === 'entry') {
    return (
      <div>
        <div className="row" style={{ marginBottom: 8 }}><b><RecordLink kind="entry" value={record.id}>{record.title}</RecordLink></b><span className="muted">{record.entry_date}</span><span className="muted">{record.author}</span><span className={`badge ${record.status}`}>{record.status}</span></div>
        <Markdown text={record.body_md ?? ''} />
        {record.samples?.length > 0 && <div className="row small muted">Samples: {record.samples.map((s: any) => <RecordLink key={s.id} kind="sample" value={s.code} />)}</div>}
      </div>
    );
  }
  return (
    <div>
      <div className="row" style={{ marginBottom: 8 }}><b><RecordLink kind="protocol" value={record.id}>{record.name}</RecordLink></b><span className="muted">version {record.version}</span></div>
      <Markdown text={record.body_md ?? ''} />
    </div>
  );
}

function DoseResponse({ b, fits }: { b: Extract<Block, { type: 'dose_response' }>; fits: FitResult[] }) {
  const spec = useMemo(() => doseResponseSpec(b, fits), [b, fits]);
  return (
    <div>
      <VegaChart spec={spec} />
      <div className="table-wrap" style={{ marginTop: 8 }}>
        <table>
          <thead><tr><th>{labelOf(b.group ?? 'Series')}</th><th className="num">IC50</th><th className="num">Hill slope</th><th className="num">Top</th><th className="num">Bottom</th><th className="num">R²</th><th className="num">Points</th><th>Fit</th></tr></thead>
          <tbody>{fits.map((f) => (
            <tr key={f.group}>
              <td>{f.group || 'all'}</td>
              <td className="num"><b>{f.ok && f.ic50 != null ? fmtNumber(Number(f.ic50.toPrecision(3))) : '–'}</b></td>
              <td className="num">{f.ok && f.hill != null ? f.hill.toFixed(2) : '–'}</td>
              <td className="num">{f.ok && f.top != null ? fmtNumber(Math.round(f.top)) : '–'}</td>
              <td className="num">{f.ok && f.bottom != null ? fmtNumber(Math.round(f.bottom)) : '–'}</td>
              <td className="num">{f.ok && f.r2 != null ? f.r2.toFixed(3) : '–'}</td>
              <td className="num">{f.n}</td>
              <td>{f.ok ? <span className="badge ok">fitted</span> : <span className="muted">No fit: {f.reason}</span>}</td>
            </tr>))}</tbody>
        </table>
      </div>
      <div className="muted small" style={{ marginTop: 6 }}>Four-parameter logistic fit, computed by samplestead from the rows of the query. IC50 is in the units of the dose column. Dashed lines mark each IC50.</div>
    </div>
  );
}

function ChartBlockView({ b, q }: { b: Extract<Block, { type: 'chart' }>; q: QueryResult }) {
  const spec = useMemo(() => chartSpec(b, q), [b, q]);
  const [table, setTable] = useState(false);
  if (!q.rows.length) return <div className="empty">Nothing matched, so there is nothing to plot.</div>;
  return (
    <div>
      {table ? <DataTable q={q} name={b.title ?? 'chart-data'} /> : <VegaChart spec={spec} />}
      <div className="no-print"><button className="sm ghost" onClick={() => setTable(!table)}>{table ? 'Show the chart' : 'Show as a table'}</button></div>
    </div>
  );
}

function BlockView({ b, data, queries, viewTitle }: { b: Block; data: Record<string, unknown> | null; queries: Record<string, QueryResult>; viewTitle: string }) {
  if (data && typeof data.error === 'string') return <div className="notice error">{data.error}</div>;
  const q = 'query' in b ? queries[b.query] : undefined;
  if ('query' in b && (!q || q.error)) return <div className="notice error">{q?.error ?? 'The query for this block is missing.'}</div>;
  switch (b.type) {
    case 'table': return <DataTable q={q!} columns={b.columns} name={b.title ?? viewTitle} />;
    case 'chart': return <ChartBlockView b={b} q={q!} />;
    case 'stats': return <Stats b={b} q={q!} />;
    case 'plate': return <Plate b={b} q={q!} />;
    case 'timeline': return <Timeline b={b} q={q!} />;
    case 'box': return <BoxBlock box={data!.box as BoxData} highlight={(data!.highlight as (number | string)[]) ?? []} />;
    case 'lineage': return <LineageTree data={data!.lineage as never} />;
    case 'record': return <RecordCard kind={b.kind} record={data!.record} />;
    case 'history': return <HistoryList rows={data!.history as AuditRow[]} />;
    case 'dose_response': return <DoseResponse b={b} fits={data!.fits as FitResult[]} />;
    case 'callout': return <div className={`callout ${b.tone}`}><Icon name={b.tone === 'warning' ? 'warning' : b.tone === 'success' ? 'check' : 'info'} /><span>{b.text}</span></div>;
  }
}

function BoxBlock({ box, highlight }: { box: BoxData; highlight: (number | string)[] }) {
  const env = useContext(Env);
  return (
    <div>
      <div className="muted small" style={{ marginBottom: 6 }}><RecordLink kind="location" value={box.location.id}>{box.location.path ?? box.location.name}</RecordLink></div>
      <div className="table-wrap"><BoxGrid box={box} highlight={highlight} onCell={(c) => { const h = c.sample && env.href('sample', c.sample.code); if (h) window.location.href = h; }} /></div>
    </div>
  );
}

/** One view: a title, its blocks, and a footer that shows exactly which queries produced it. */
export function View({ data, actions, title }: { data: ViewData; actions?: ReactNode; title?: string }) {
  const queries = Object.entries(data.queries);
  return (
    <section className="view">
      <div className="view-head"><h2>{title ?? data.spec.title}</h2>{actions}</div>
      <div className="view-body">
        {data.spec.blocks.map((b, i) => (
          <div key={i}>
            {'title' in b && b.title ? <div className="block-title">{b.title}</div> : null}
            <BlockView b={b} data={data.blocks[i]} queries={data.queries} viewTitle={data.spec.title} />
          </div>
        ))}
      </div>
      {queries.length > 0 && (
        <details className="view-foot">
          <summary>From {queries.length === 1 ? '1 query' : `${queries.length} queries`} on the lab database, run {fmtDate(data.ran_at, true)}. Show {queries.length === 1 ? 'it' : 'them'}</summary>
          {queries.map(([id, q]) => <div key={id}><pre>{q.sql}</pre><div>{q.error ? `Failed: ${q.error}` : `${q.row_count} row${q.row_count === 1 ? '' : 's'}${q.truncated ? ', capped' : ''} in ${q.ms} ms`}</div></div>)}
        </details>
      )}
    </section>
  );
}
