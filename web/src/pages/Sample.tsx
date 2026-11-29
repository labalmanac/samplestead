import { useState } from 'react';
import { api } from '../api';
import { Field, Loading, Loc, LocationPick, Modal, Page, SampleType, Status, Tabs, attempt, go, href, useLoad } from '../ui';
import { HistoryList, LineageTree } from '../views/View';
import { fmt, fmtNumber } from '../views/format';
import { Attachments } from './Notebook';
import { SampleForm } from './Samples';

export function SamplePage({ refOrId }: { refOrId: string }) {
  const s = useLoad<any>(() => api.get(/^\d+$/.test(refOrId) ? `/samples/${refOrId}` : `/samples/code/${encodeURIComponent(refOrId)}`), [refOrId]);
  const types = useLoad<SampleType[]>(() => api.get('/types?archived=1'), []);
  const locations = useLoad<Loc[]>(() => api.get('/locations'), []);
  const [tab, setTab] = useState<'lineage' | 'log' | 'history' | 'files'>('lineage');
  const [rec, setRec] = useState<{ kind: 'use' | 'thaw' | 'note'; amount: string; note: string } | null>(null);
  const [modal, setModal] = useState<'edit' | 'aliquot' | 'move' | 'derive' | null>(null);
  const d = s.data;
  const lineage = useLoad<any>(() => (d ? api.get(`/samples/${d.id}/lineage`) : Promise.resolve(null)), [d?.id, d?.updated_at]);
  const history = useLoad<any[]>(() => (d && tab === 'history' ? api.get(`/history/sample/${d.id}`) : Promise.resolve([])), [d?.id, d?.updated_at, tab]);
  const log = useLoad<{ events: any[]; thaw_count: number } | null>(() => (d ? api.get(`/samples/${d.id}/events`) : Promise.resolve(null)), [d?.id, d?.updated_at]);
  if (!d) return <Loading what={s} />;
  const record = async () => {
    if (!rec) return;
    const r = await attempt(() => api.post(`/samples/${d.id}/events`, { kind: rec.kind, amount: rec.kind === 'use' ? Number(rec.amount) : undefined, note: rec.note }), 'Recorded');
    if (r) { setRec(null); setTab('log'); s.reload(); log.reload(); }
  };
  const props: Record<string, { title?: string; unit?: string }> = d.type.schema.properties;
  const expired = d.expires_on && d.expires_on < new Date().toISOString().slice(0, 10);
  const low = d.low_stock_at != null && d.quantity != null && d.quantity <= d.low_stock_at;
  return (
    <Page title={<><span className="mono">{d.code}</span> {d.name}</>} sub={<span className="row"><Status value={d.status} /><span>{d.type.name}</span><span>added {d.created_at.slice(0, 10)} by {d.created_by_name ?? 'unknown'}</span></span>}
      actions={<>
        <button onClick={() => go(`/samples/labels?ids=${d.id}`)}>Label</button>
        <button onClick={() => setRec({ kind: d.quantity != null && d.quantity > 0 ? 'use' : 'thaw', amount: '1', note: '' })}>Record use</button>
        <button onClick={() => setModal('move')}>Move</button>
        <button onClick={() => setModal('aliquot')}>Aliquot</button>
        <button onClick={() => setModal('derive')}>Derive</button>
        <a className="btn" href={`#/notebook/new?sample=${d.id}`}>Write entry</a>
        <button className="primary" onClick={() => setModal('edit')}>Edit</button>
      </>}>
      {(expired || low) && <div className="notice warning" style={{ marginBottom: 12 }}>{expired ? `Expired on ${d.expires_on}. ` : ''}{low ? `Low on stock: ${fmtNumber(d.quantity)} ${d.unit ?? ''} left, warning level is ${fmtNumber(d.low_stock_at)}.` : ''}</div>}
      <div className="grid-2">
        <div className="col">
          <div className="card">
            <dl className="kv">
              <dt>Location</dt><dd>{d.location_path ? <a href={href.location(d.location_id)}>{d.location_path}</a> : <span className="muted">Not in storage</span>}{d.position ? `, slot ${d.position}` : ''}</dd>
              {d.quantity != null && <><dt>Quantity</dt><dd>{fmtNumber(d.quantity)} {d.unit ?? ''}</dd></>}
              {log.data && log.data.thaw_count > 0 && <><dt>Freeze-thaw cycles</dt><dd>{log.data.thaw_count}</dd></>}
              {d.lot && <><dt>Lot</dt><dd>{d.lot}</dd></>}
              {d.expires_on && <><dt>Expires on</dt><dd>{d.expires_on}</dd></>}
              {d.parent && <><dt>Derived from</dt><dd><a className="code" href={href.sample(d.parent.code)}>{d.parent.code}</a> {d.parent.name}</dd></>}
              {Object.entries(props).map(([k, def]) => <span key={k} style={{ display: 'contents' }}><dt>{def.title ?? k}</dt><dd>{d.fields[k] == null || d.fields[k] === '' ? <span className="muted">–</span> : `${fmt(d.fields[k])}${def.unit ? ` ${def.unit}` : ''}`}</dd></span>)}
              {d.notes && <><dt>Notes</dt><dd style={{ whiteSpace: 'pre-wrap' }}>{d.notes}</dd></>}
            </dl>
          </div>
          <div className="card">
            <Tabs value={tab} onChange={setTab} options={[['lineage', `Lineage${d.children.length ? ` (${d.children.length} derived)` : ''}`], ['log', `Use log${log.data?.events.length ? ` (${log.data.events.length})` : ''}`], ['history', 'History'], ['files', 'Files']]} />
            {tab === 'log' && (!log.data ? <Loading what={log} /> : log.data.events.length === 0 ? <div className="muted">Nothing recorded yet. Use "Record use" when you take some, thaw it, or want to leave a note.</div> : (
              <div className="lines">{log.data.events.map((ev) => (
                <div key={ev.id} className="line"><span className={`badge plain`}>{ev.kind}</span><span className="grow">{ev.kind === 'use' ? <b>{fmtNumber(ev.amount)} {ev.unit ?? ''} </b> : null}{ev.note}</span><span className="muted small nowrap">{ev.actor_name} · {String(ev.at).slice(0, 16).replace('T', ' ')}</span></div>
              ))}</div>
            ))}
            {tab === 'lineage' && (lineage.data ? <LineageTree data={lineage.data} /> : <Loading what={lineage} />)}
            {tab === 'history' && (history.data ? <HistoryList rows={history.data} /> : <Loading what={history} />)}
            {tab === 'files' && <Attachments ownerKind="sample" ownerId={d.id} />}
          </div>
        </div>
        <div className="col">
          <div className="card">
            <h2>Notebook entries</h2>
            {d.entries.length === 0 ? <div className="muted">Not mentioned in any entry yet.</div> : d.entries.map((e: any) => <div key={e.id}><a href={href.entry(e.id)}>{e.title}</a> <span className="muted small">{e.entry_date}</span></div>)}
          </div>
          <div className="card">
            <h2>Results</h2>
            {d.results.length === 0 ? <div className="muted">No measurements linked to this sample.</div> : d.results.map((r: any) => <div key={r.result_set_id}><a href={href.result_set(r.result_set_id)}>{r.name}</a> <span className="muted small">{r.assay}, {r.n} value{r.n === 1 ? '' : 's'}</span></div>)}
          </div>
        </div>
      </div>
      {rec && (
        <Modal title={`Record on ${d.code}`} onClose={() => setRec(null)} footer={<><button onClick={() => setRec(null)}>Cancel</button><button className="primary" onClick={() => void record()}>Record</button></>}>
          <Tabs value={rec.kind} onChange={(kind) => setRec({ ...rec, kind })} options={[['use', 'Used some'], ['thaw', 'Thawed'], ['note', 'Note']]} />
          <div className="col">
            {rec.kind === 'use' && (d.quantity == null ? <div className="notice warning">This sample has no quantity recorded. Edit it to add one, or record a thaw or a note instead.</div>
              : <Field label={`Amount used${d.unit ? ` (${d.unit})` : ''}`} hint={`${fmtNumber(d.quantity)} ${d.unit ?? ''} left now`}><input type="number" step="any" min={0} value={rec.amount} onChange={(e) => setRec({ ...rec, amount: e.target.value })} /></Field>)}
            {rec.kind === 'thaw' && <p className="muted" style={{ margin: 0 }}>Adds one freeze-thaw cycle to this sample.</p>}
            <Field label={rec.kind === 'note' ? 'Note' : 'What for'}><input value={rec.note} placeholder={rec.kind === 'note' ? '' : 'Optional'} onChange={(e) => setRec({ ...rec, note: e.target.value })} /></Field>
          </div>
        </Modal>
      )}
      {modal === 'edit' && types.data && locations.data && <SampleForm types={types.data} locations={locations.data} initial={d} onClose={() => setModal(null)} onSaved={() => { setModal(null); s.reload(); }} />}
      {modal === 'derive' && types.data && locations.data && <SampleForm types={types.data} locations={locations.data} initial={{ type_id: d.type_id, parent_id: d.id, name: d.name, fields: d.fields }} onClose={() => setModal(null)} onSaved={(n) => { setModal(null); go(`/samples/${n.code}`); }} />}
      {modal === 'aliquot' && locations.data && <AliquotModal sample={d} locations={locations.data} onClose={() => setModal(null)} onDone={() => { setModal(null); s.reload(); }} />}
      {modal === 'move' && locations.data && <MoveModal sample={d} locations={locations.data} onClose={() => setModal(null)} onDone={() => { setModal(null); s.reload(); }} />}
    </Page>
  );
}

function AliquotModal({ sample, locations, onClose, onDone }: { sample: any; locations: Loc[]; onClose: () => void; onDone: () => void }) {
  const [f, setF] = useState({ count: 4, quantity_each: null as number | null, unit: sample.unit ?? '', location_id: sample.location_id as number | null, deduct_from_parent: false });
  const save = async () => { const r = await attempt(() => api.post(`/samples/${sample.id}/aliquot`, { ...f, unit: f.unit || null }), `${f.count} ${Number(f.count) === 1 ? 'aliquot' : 'aliquots'} created`); if (r) onDone(); };
  return (
    <Modal title={`Aliquot ${sample.code}`} onClose={onClose} footer={<><button onClick={onClose}>Cancel</button><button className="primary" onClick={() => void save()}>Create aliquots</button></>}>
      <p className="muted">Each aliquot becomes its own sample, linked to {sample.code} as its parent, and takes the next free slots in the chosen box.</p>
      <div className="form-grid">
        <Field label="How many"><input type="number" min={1} max={384} value={f.count} onChange={(e) => setF({ ...f, count: Number(e.target.value) })} /></Field>
        <Field label="Quantity in each"><input type="number" step="any" value={f.quantity_each ?? ''} onChange={(e) => setF({ ...f, quantity_each: e.target.value === '' ? null : Number(e.target.value) })} /></Field>
        <Field label="Unit"><input value={f.unit} onChange={(e) => setF({ ...f, unit: e.target.value })} /></Field>
        <LocationPick locations={locations} locationId={f.location_id} position={null} onChange={(location_id) => setF({ ...f, location_id })} />
        <label className="check wide"><input type="checkbox" checked={f.deduct_from_parent} onChange={(e) => setF({ ...f, deduct_from_parent: e.target.checked })} />Take the total out of the parent's quantity</label>
      </div>
    </Modal>
  );
}

function MoveModal({ sample, locations, onClose, onDone }: { sample: any; locations: Loc[]; onClose: () => void; onDone: () => void }) {
  const [loc, setLoc] = useState<number | null>(sample.location_id);
  const [pos, setPos] = useState<string | null>(sample.position);
  const save = async () => { const r = await attempt(() => api.post('/samples/move', { moves: [{ id: sample.id, location_id: loc, position: pos }] }), 'Moved'); if (r) onDone(); };
  return (
    <Modal title={`Move ${sample.code}`} onClose={onClose} footer={<><button onClick={onClose}>Cancel</button><button className="primary" onClick={() => void save()}>Move</button></>}>
      <div className="form-grid"><LocationPick locations={locations} locationId={loc} position={pos} onChange={(l, p) => { setLoc(l); setPos(p); }} /></div>
    </Modal>
  );
}
