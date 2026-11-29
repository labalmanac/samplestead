import { useEffect, useState } from 'react';
import { api } from '../api';
import { Field, Loc, LocationPick, Modal, Page, SampleType, SchemaFields, Status, attempt, go, href, useLoad } from '../ui';
import { fmtNumber } from '../views/format';
import { Icon } from '../brand/icons';

export interface SampleRow { id: number; code: string; name: string; type_id: number; type: string; status: string; location_id: number | null; position: string | null; quantity: number | null; unit: string | null; lot: string | null; expires_on: string | null; parent_code: string | null; fields: Record<string, unknown>; location_path: string; created_at: string }
export const STATUSES = ['available', 'in_use', 'depleted', 'discarded'];

export function SampleForm({ types, locations, initial, onSaved, onClose }: { types: SampleType[]; locations: Loc[]; initial?: Partial<SampleRow> & { parent_id?: number | null; notes?: string; low_stock_at?: number | null }; onSaved: (s: { id: number; code: string }) => void; onClose: () => void }) {
  const editing = !!initial?.id;
  const [f, setF] = useState({
    type_id: initial?.type_id ?? types[0]?.id ?? 0, name: initial?.name ?? '', fields: (initial?.fields ?? {}) as Record<string, unknown>,
    location_id: initial?.location_id ?? null, position: initial?.position ?? null, status: initial?.status ?? 'available',
    quantity: initial?.quantity ?? null, unit: initial?.unit ?? '', lot: initial?.lot ?? '', expires_on: initial?.expires_on ?? '', low_stock_at: initial?.low_stock_at ?? null, notes: initial?.notes ?? '',
  });
  const type = types.find((t) => t.id === f.type_id);
  const [busy, setBusy] = useState(false);
  const num = (v: string) => (v === '' ? null : Number(v));
  const save = async () => {
    setBusy(true);
    const body = { ...f, unit: f.unit || null, lot: f.lot || null, expires_on: f.expires_on || null, ...(editing ? {} : { parent_id: initial?.parent_id ?? null }) };
    const s = await attempt(() => (editing ? api.patch(`/samples/${initial!.id}`, body) : api.post('/samples', body)), editing ? 'Saved' : undefined);
    setBusy(false);
    if (s) onSaved(s);
  };
  return (
    <Modal wide title={editing ? `Edit ${initial?.code}` : 'New sample'} onClose={onClose} footer={<><button onClick={onClose}>Cancel</button><button className="primary" disabled={busy || !f.name.trim() || !type} onClick={() => void save()}>{editing ? 'Save' : 'Create sample'}</button></>}>
      <div className="form-grid">
        <Field label="Type"><select value={f.type_id} disabled={editing} onChange={(e) => setF({ ...f, type_id: Number(e.target.value), fields: {} })}>{types.filter((t) => !t.archived || t.id === f.type_id).map((t) => <option key={t.id} value={t.id}>{t.name}</option>)}</select></Field>
        <Field label="Name *"><input value={f.name} onChange={(e) => setF({ ...f, name: e.target.value })} /></Field>
        <Field label="Status"><select value={f.status} onChange={(e) => setF({ ...f, status: e.target.value })}>{STATUSES.map((s) => <option key={s} value={s}>{s.replace('_', ' ')}</option>)}</select></Field>
        {type && <SchemaFields schema={type.schema} value={f.fields} onChange={(fields) => setF({ ...f, fields })} />}
        <LocationPick locations={locations} locationId={f.location_id} position={f.position} onChange={(location_id, position) => setF({ ...f, location_id, position })} />
        <Field label="Quantity"><input type="number" step="any" value={f.quantity ?? ''} onChange={(e) => setF({ ...f, quantity: num(e.target.value) })} /></Field>
        <Field label="Unit"><input value={f.unit ?? ''} placeholder="vial, mL, mg" onChange={(e) => setF({ ...f, unit: e.target.value })} /></Field>
        <Field label="Lot"><input value={f.lot ?? ''} onChange={(e) => setF({ ...f, lot: e.target.value })} /></Field>
        <Field label="Expires on"><input type="date" value={f.expires_on ?? ''} onChange={(e) => setF({ ...f, expires_on: e.target.value })} /></Field>
        {type?.is_inventory ? <Field label="Warn when quantity is at or below"><input type="number" step="any" value={f.low_stock_at ?? ''} onChange={(e) => setF({ ...f, low_stock_at: num(e.target.value) })} /></Field> : null}
        <Field label="Notes" wide><textarea value={f.notes} onChange={(e) => setF({ ...f, notes: e.target.value })} /></Field>
      </div>
    </Modal>
  );
}

const PAGE = 50;
export function SamplesPage({ query }: { query: URLSearchParams }) {
  const types = useLoad<SampleType[]>(() => api.get('/types?archived=1'), []);
  const locations = useLoad<Loc[]>(() => api.get('/locations'), []);
  const [q, setQ] = useState(query.get('q') ?? '');
  const [typeId, setTypeId] = useState(query.get('type') ?? '');
  const [status, setStatus] = useState(query.get('status') ?? '');
  const [loc, setLoc] = useState(query.get('location') ?? '');
  const [sort, setSort] = useState('created_at:desc');
  const [page, setPage] = useState(0);
  const [sel, setSel] = useState<Set<number>>(new Set());
  const [creating, setCreating] = useState(false);
  const [debounced, setDebounced] = useState(q);
  useEffect(() => { const t = setTimeout(() => { setDebounced(q); setPage(0); }, 220); return () => clearTimeout(t); }, [q]);
  const params = new URLSearchParams();
  if (debounced) params.set('q', debounced);
  if (typeId) params.set('type_id', typeId);
  if (status) params.set('status', status);
  if (loc) params.set('location_id', loc);
  params.set('sort', sort);
  const list = useLoad<{ rows: SampleRow[]; total: number }>(() => api.get(`/samples?${params}&limit=${PAGE}&offset=${page * PAGE}`), [params.toString(), page]);
  const rows = list.data?.rows ?? [];
  const type = types.data?.find((t) => String(t.id) === typeId);
  const extra = type ? Object.entries(type.schema.properties).slice(0, 4) : [];
  const head = (key: string, label: string, cls = '') => {
    const [k, d] = sort.split(':');
    return <th className={`sortable ${cls}`} onClick={() => setSort(k === key && d === 'asc' ? `${key}:desc` : `${key}:asc`)}>{label}{k === key ? <Icon name={d === 'asc' ? 'up' : 'down'} /> : null}</th>;
  };
  const allOn = rows.length > 0 && rows.every((r) => sel.has(r.id));
  const ids = [...sel];
  const bulkStatus = async (s: string) => { if (await attempt(() => api.post('/samples/bulk', { ids, patch: { status: s } }), `${ids.length} ${ids.length === 1 ? 'sample' : 'samples'} marked ${s.replace('_', ' ')}`)) { setSel(new Set()); list.reload(); } };
  return (
    <Page title="Samples" sub={list.data ? `${list.data.total} sample${list.data.total === 1 ? '' : 's'}${status ? '' : ', not counting discarded ones'}` : undefined}
      actions={<>
        <a className="btn" href={`/api/export/samples.csv?${params}&limit=1000`}>Export CSV</a>
        <a className="btn" href={`/api/export/samples.xlsx?${params}&limit=1000`}>Export Excel</a>
        <a className="btn" href="#/import">Import</a>
        <button className="primary" onClick={() => setCreating(true)}>New sample</button>
      </>}>
      <div className="row" style={{ marginBottom: 12 }}>
        <input type="search" placeholder="Filter by code, name or any field" value={q} onChange={(e) => setQ(e.target.value)} style={{ width: 280 }} aria-label="Filter samples" />
        <select value={typeId} onChange={(e) => { setTypeId(e.target.value); setPage(0); }} aria-label="Type"><option value="">All types</option>{types.data?.map((t) => <option key={t.id} value={t.id}>{t.name}</option>)}</select>
        <select value={status} onChange={(e) => { setStatus(e.target.value); setPage(0); }} aria-label="Status"><option value="">Any status but discarded</option>{STATUSES.map((s) => <option key={s} value={s}>{s.replace('_', ' ')}</option>)}</select>
        <select value={loc} onChange={(e) => { setLoc(e.target.value); setPage(0); }} aria-label="Location" style={{ maxWidth: 260 }}><option value="">Anywhere</option>{locations.data?.map((l) => <option key={l.id} value={l.id}>{l.path}</option>)}</select>
      </div>
      {sel.size > 0 && (
        <div className="notice row" style={{ marginBottom: 12 }}>
          <b>{sel.size} selected</b>
          <button className="sm" onClick={() => go(`/samples/labels?ids=${ids.join(',')}`)}>Print labels</button>
          <a className="btn sm" href={`/api/export/samples.csv?ids=${ids.join(',')}`}>Export these</a>
          <select value="" onChange={(e) => e.target.value && void bulkStatus(e.target.value)} aria-label="Set status"><option value="">Set status</option>{STATUSES.map((s) => <option key={s} value={s}>{s.replace('_', ' ')}</option>)}</select>
          <button className="sm ghost" onClick={() => setSel(new Set())}>Clear</button>
        </div>
      )}
      <div className="card flush">
        <div className="table-wrap">
          <table>
            <thead><tr>
              <th style={{ width: 28 }}><input type="checkbox" aria-label="Select all on this page" checked={allOn} onChange={() => setSel((s) => { const n = new Set(s); rows.forEach((r) => (allOn ? n.delete(r.id) : n.add(r.id))); return n; })} /></th>
              {head('code', 'Code')}{head('name', 'Name')}{head('type', 'Type')}{head('status', 'Status')}
              {extra.map(([k, d]) => <th key={k}>{d.title ?? k}</th>)}
              <th>Location</th>{head('quantity', 'Quantity', 'num')}{head('expires_on', 'Expires')}{head('created_at', 'Added')}
            </tr></thead>
            <tbody>
              {rows.map((r) => (
                <tr key={r.id}>
                  <td><input type="checkbox" aria-label={`Select ${r.code}`} checked={sel.has(r.id)} onChange={() => setSel((s) => { const n = new Set(s); n.has(r.id) ? n.delete(r.id) : n.add(r.id); return n; })} /></td>
                  <td className="nowrap"><a className="code" href={href.sample(r.code)}>{r.code}</a></td>
                  <td>{r.name}{r.parent_code && <span className="muted small"> from {r.parent_code}</span>}</td>
                  <td>{r.type}</td><td><Status value={r.status} /></td>
                  {extra.map(([k]) => <td key={k}>{r.fields[k] == null ? '' : String(r.fields[k])}</td>)}
                  <td className="small">{r.location_path ? <a href={href.location(r.location_id!)}>{r.location_path.split(' / ').slice(-2).join(' / ')}</a> : <span className="muted">–</span>}{r.position ? ` · ${r.position}` : ''}</td>
                  <td className="num">{r.quantity == null ? '' : `${fmtNumber(r.quantity)} ${r.unit ?? ''}`}</td>
                  <td className="nowrap">{r.expires_on ?? ''}</td><td className="nowrap muted">{r.created_at.slice(0, 10)}</td>
                </tr>
              ))}
            </tbody>
          </table>
        </div>
        {list.data && rows.length === 0 && <div className="empty">No samples match. {list.data.total === 0 && !debounced && !typeId && !status && !loc ? <>Create one, or <a href="#/import">import a spreadsheet</a>.</> : null}</div>}
        {list.error && <div className="notice error" style={{ margin: 10 }}>{list.error}</div>}
        {list.data && list.data.total > PAGE && (
          <div className="pager"><span>{page * PAGE + 1} to {Math.min((page + 1) * PAGE, list.data.total)} of {list.data.total}</span><span className="grow" />
            <button className="sm ghost" disabled={page === 0} onClick={() => setPage(page - 1)}>Previous</button><button className="sm ghost" disabled={(page + 1) * PAGE >= list.data.total} onClick={() => setPage(page + 1)}>Next</button></div>
        )}
      </div>
      {creating && types.data && locations.data && <SampleForm types={types.data} locations={locations.data} initial={{ type_id: typeId ? Number(typeId) : undefined }} onClose={() => setCreating(false)} onSaved={(s) => { setCreating(false); go(`/samples/${s.code}`); }} />}
    </Page>
  );
}
