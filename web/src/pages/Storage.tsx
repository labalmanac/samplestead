import { useState } from 'react';
import { api } from '../api';
import { Field, Loading, Loc, Modal, Page, Status, attempt, go, href, useLoad } from '../ui';
import { BoxCell, BoxData, BoxGrid } from '../views/BoxGrid';

const KINDS = ['room', 'freezer', 'fridge', 'shelf', 'rack', 'box', 'cabinet', 'other'];

function LocationForm({ locations, initial, parentId, onClose, onSaved }: { locations: Loc[]; initial?: Loc; parentId?: number | null; onClose: () => void; onSaved: (l: Loc) => void }) {
  const [f, setF] = useState({ name: initial?.name ?? '', kind: initial?.kind ?? (parentId ? 'box' : 'room'), parent_id: initial ? initial.parent_id : parentId ?? null, grid_rows: initial?.grid_rows ?? 9, grid_cols: initial?.grid_cols ?? 9, notes: initial?.notes ?? '' });
  const save = async () => {
    const body = { ...f, grid_rows: f.kind === 'box' ? f.grid_rows : null, grid_cols: f.kind === 'box' ? f.grid_cols : null };
    const r = await attempt(() => (initial ? api.patch(`/locations/${initial.id}`, body) : api.post('/locations', body)), 'Saved');
    if (r) onSaved(r);
  };
  return (
    <Modal title={initial ? `Edit ${initial.name}` : 'New location'} onClose={onClose} footer={<><button onClick={onClose}>Cancel</button><button className="primary" disabled={!f.name.trim()} onClick={() => void save()}>Save</button></>}>
      <div className="form-grid">
        <Field label="Name *"><input value={f.name} onChange={(e) => setF({ ...f, name: e.target.value })} /></Field>
        <Field label="Kind"><select value={f.kind} disabled={!!initial} onChange={(e) => setF({ ...f, kind: e.target.value })}>{KINDS.map((k) => <option key={k}>{k}</option>)}</select></Field>
        <Field label="Inside" wide><select value={f.parent_id ?? ''} onChange={(e) => setF({ ...f, parent_id: e.target.value ? Number(e.target.value) : null })}><option value="">Top level</option>{locations.filter((l) => !l.archived && l.id !== initial?.id && !l.grid_rows).map((l) => <option key={l.id} value={l.id}>{l.path}</option>)}</select></Field>
        {f.kind === 'box' && <>
          <Field label="Rows" hint="Lettered A, B, C. Up to 26"><input type="number" min={1} max={26} value={f.grid_rows ?? ''} onChange={(e) => setF({ ...f, grid_rows: Number(e.target.value) })} /></Field>
          <Field label="Columns" hint="Numbered. Up to 99"><input type="number" min={1} max={99} value={f.grid_cols ?? ''} onChange={(e) => setF({ ...f, grid_cols: Number(e.target.value) })} /></Field>
        </>}
        <Field label="Notes" wide><input value={f.notes} onChange={(e) => setF({ ...f, notes: e.target.value })} /></Field>
      </div>
    </Modal>
  );
}

function BoxPanel({ loc, onChanged }: { loc: Loc; onChanged: () => void }) {
  const box = useLoad<BoxData>(() => api.get(`/locations/${loc.id}/box`), [loc.id]);
  const [picked, setPicked] = useState<BoxCell | null>(null);
  if (!box.data) return <Loading what={box} />;
  const click = async (c: BoxCell) => {
    if (c.sample) { setPicked(picked?.position === c.position ? null : c); return; }
    if (picked?.sample) {
      const ok = await attempt(() => api.post('/samples/move', { moves: [{ id: picked.sample!.id, location_id: loc.id, position: c.position }] }), `${picked.sample.code} moved to ${c.position}`);
      if (ok) { setPicked(null); box.reload(); onChanged(); }
    }
  };
  return (
    <div className="col">
      <div className="table-wrap"><BoxGrid box={box.data} selected={picked?.position} targets={!!picked} onCell={(c) => void click(c)} /></div>
      {picked?.sample
        ? <div className="notice row"><b>{picked.sample.code}</b> {picked.sample.name} <Status value={picked.sample.status} /><span className="grow" />Click an empty slot to move it there.<a className="btn sm" href={href.sample(picked.sample.code)}>Open</a><button className="sm ghost" onClick={() => setPicked(null)}>Cancel</button></div>
        : <div className="muted small">Click a sample to open or move it.</div>}
      {box.data.unplaced && box.data.unplaced.length > 0 && <div><h3>In this box without a slot</h3><div className="row">{box.data.unplaced.map((s) => <a key={s.id} className="badge plain" href={href.sample(s.code)}>{s.code} {s.name}</a>)}</div></div>}
    </div>
  );
}

export function StoragePage({ id }: { id: number | null }) {
  const locs = useLoad<Loc[]>(() => api.get('/locations'), []);
  const [form, setForm] = useState<{ initial?: Loc; parentId?: number | null } | null>(null);
  const cur = locs.data?.find((l) => l.id === id) ?? null;
  const inside = useLoad<{ rows: any[]; total: number }>(() => (cur && !cur.grid_rows ? api.get(`/samples?location_id=${cur.id}&limit=200&sort=code:asc`) : Promise.resolve({ rows: [], total: 0 })), [cur?.id, cur?.grid_rows]);
  if (!locs.data) return <Loading what={locs} />;
  const active = locs.data.filter((l) => !l.archived);
  const kids = (pid: number | null) => active.filter((l) => l.parent_id === pid);
  const total = (l: Loc): number => l.sample_count + kids(l.id).reduce((n, k) => n + total(k), 0);
  const tree = (pid: number | null, depth: number): React.ReactNode => kids(pid).map((l) => (
    <div key={l.id}>
      <a href={href.location(l.id)} className={l.id === id ? 'on' : ''} style={{ paddingLeft: 8 + depth * 14 }}><span>{l.name}</span><span className="count">{total(l) || ''}</span></a>
      {tree(l.id, depth + 1)}
    </div>
  ));
  return (
    <Page title="Storage" sub="Rooms, freezers, racks and boxes. A box has a grid of slots, and a slot holds one sample." actions={<button className="primary" onClick={() => setForm({ parentId: cur && !cur.grid_rows ? cur.id : cur?.parent_id ?? null })}>New location</button>}>
      <div className="grid-2" style={{ gridTemplateColumns: '280px minmax(0, 1fr)' }}>
        <div className="card flush loc-tree" style={{ padding: 6 }}>{active.length === 0 ? <div className="empty">No locations yet. Start with a room or a freezer.</div> : tree(null, 0)}</div>
        <div>
          {!cur ? <div className="card empty">Choose a location to see what is in it.</div> : (
            <div className="card col">
              <div className="row">
                <div className="grow"><h2 style={{ margin: 0 }}>{cur.name}</h2><div className="muted small">{cur.path} · {cur.kind}{cur.grid_rows ? ` · ${cur.grid_rows} × ${cur.grid_cols}` : ''}</div></div>
                <button onClick={() => setForm({ initial: cur })}>Edit</button>
                <button className="ghost" onClick={async () => { if (!window.confirm(`Archive "${cur.name}"? Only an empty location can be archived.`)) return; if (await attempt(() => api.patch(`/locations/${cur.id}`, { archived: true }), 'Archived')) { locs.reload(); go('/storage'); } }}>Archive</button>
              </div>
              {cur.notes && <div>{cur.notes}</div>}
              {cur.grid_rows ? <BoxPanel loc={cur} onChanged={locs.reload} /> : (
                <>
                  {kids(cur.id).length > 0 && <div><h3>Inside</h3><div className="row">{kids(cur.id).map((k) => <a key={k.id} className="btn" href={href.location(k.id)}>{k.name} <span className="muted">{total(k) || ''}</span></a>)}</div></div>}
                  <div>
                    <h3>Samples here and below ({inside.data?.total ?? 0})</h3>
                    {inside.data && inside.data.rows.length > 0 ? (
                      <div className="table-wrap"><table><thead><tr><th>Code</th><th>Name</th><th>Type</th><th>Where</th><th>Status</th></tr></thead>
                        <tbody>{inside.data.rows.map((s) => <tr key={s.id}><td><a className="code" href={href.sample(s.code)}>{s.code}</a></td><td>{s.name}</td><td>{s.type}</td><td className="small">{s.location_path.replace(`${cur.path} / `, '').replace(cur.path, 'here')}{s.position ? ` · ${s.position}` : ''}</td><td><Status value={s.status} /></td></tr>)}</tbody></table></div>
                    ) : <div className="muted">Nothing stored here.</div>}
                  </div>
                </>
              )}
            </div>
          )}
        </div>
      </div>
      {form && <LocationForm locations={locs.data} initial={form.initial} parentId={form.parentId} onClose={() => setForm(null)} onSaved={(l) => { setForm(null); locs.reload(); go(`/storage/${l.id}`); }} />}
    </Page>
  );
}
