import { useState } from 'react';
import { api } from '../api';
import { Field, Loading, Loc, Modal, Page, attempt, go, href, today, useLoad } from '../ui';

interface Row { id: number; code: string; name: string; kind: string; manufacturer: string; model: string; serial: string; location_id: number | null; location: string | null; status: string; notes: string; next_due: string | null; calibration_due: string | null }
interface Schedule { id: number; kind: string; name: string; interval_days: number; next_due: string; active: number }
interface Event { id: number; kind: string; performed_on: string; result: string | null; performed_by: string; certificate: string; entry_id: number | null; note: string; schedule: string | null; actor_name: string }
interface Detail extends Row { schedules: Schedule[]; events: Event[]; entries: { id: number; title: string; entry_date: string }[]; result_sets: { id: number; name: string; run_date: string | null }[] }

export const STATUS_BADGE: Record<string, string> = { in_service: 'ok', out_of_service: 'expired', retired: 'depleted' };
const RESULT_BADGE: Record<string, string> = { pass: 'ok', adjusted: 'pending', fail: 'expired' };
const soon = () => { const d = new Date(); d.setDate(d.getDate() + 30); return d.toISOString().slice(0, 10); };
/** A due date with its state: past, within 30 days, or later. */
export function Due({ date }: { date: string | null }) {
  if (!date) return <span className="muted">none</span>;
  const state = date < today() ? 'expired' : date <= soon() ? 'soon' : 'ok';
  return <span className={`badge ${state}`}>{state === 'expired' ? `overdue since ${date}` : `due ${date}`}</span>;
}
const blank = { code: '', name: '', kind: '', manufacturer: '', model: '', serial: '', location_id: '', notes: '' };

function EquipmentForm({ initial, id, onClose, onSaved }: { initial: typeof blank; id?: number; onClose: () => void; onSaved: (e: Detail) => void }) {
  const [f, setF] = useState(initial);
  const locations = useLoad<Loc[]>(() => api.get('/locations'), []);
  const set = (k: keyof typeof blank) => (e: { target: { value: string } }) => setF({ ...f, [k]: e.target.value });
  const save = async () => {
    const body = { ...f, location_id: f.location_id ? Number(f.location_id) : null };
    const r = await attempt(() => (id ? api.patch(`/equipment/${id}`, body) : api.post('/equipment', body)), 'Saved');
    if (r) onSaved(r);
  };
  return (
    <Modal title={id ? 'Edit equipment' : 'Add equipment'} onClose={onClose} footer={<><button onClick={onClose}>Cancel</button><button className="primary" disabled={!f.name.trim()} onClick={() => void save()}>Save</button></>}>
      <div className="form-grid">
        <Field label="Name *" wide><input value={f.name} onChange={set('name')} /></Field>
        {!id && <Field label="Code" hint="Left empty, the next free code is used"><input value={f.code} placeholder="EQ-0001" onChange={set('code')} /></Field>}
        <Field label="Kind"><input value={f.kind} placeholder="Balance, pipette, plate reader" onChange={set('kind')} /></Field>
        <Field label="Manufacturer"><input value={f.manufacturer} onChange={set('manufacturer')} /></Field>
        <Field label="Model"><input value={f.model} onChange={set('model')} /></Field>
        <Field label="Serial number"><input value={f.serial} onChange={set('serial')} /></Field>
        <Field label="Where it stands"><select value={f.location_id} onChange={set('location_id')}><option value="">Not set</option>{locations.data?.filter((l) => !l.archived).map((l) => <option key={l.id} value={l.id}>{l.path}</option>)}</select></Field>
        <Field label="Notes" wide><textarea value={f.notes} onChange={set('notes')} /></Field>
      </div>
    </Modal>
  );
}

function LogForm({ eq, scheduleId, onClose, onSaved }: { eq: Detail; scheduleId: number | null; onClose: () => void; onSaved: (e: Detail) => void }) {
  const [f, setF] = useState({ schedule_id: scheduleId ? String(scheduleId) : '', kind: 'note', performed_on: today(), result: 'pass', performed_by: '', certificate: '', note: '' });
  const schedule = eq.schedules.find((s) => String(s.id) === f.schedule_id);
  const kind = schedule?.kind ?? f.kind;
  const checked = kind === 'calibration' || kind === 'verification';
  const save = async () => {
    const r = await attempt(() => api.post(`/equipment/${eq.id}/events`, { ...f, kind, schedule_id: schedule?.id ?? null, result: checked ? f.result : null }), 'Logged');
    if (r) onSaved(r);
  };
  return (
    <Modal title={`Log work on ${eq.code}`} onClose={onClose} footer={<><button onClick={onClose}>Cancel</button><button className="primary" onClick={() => void save()}>Add to the log</button></>}>
      <p className="muted" style={{ marginTop: 0 }}>A log entry cannot be changed afterwards. Work logged against a schedule moves its due date on by the interval. A failed calibration or verification takes the instrument out of service.</p>
      <div className="form-grid">
        <Field label="For schedule"><select value={f.schedule_id} onChange={(e) => setF({ ...f, schedule_id: e.target.value })}><option value="">Not on a schedule</option>{eq.schedules.filter((s) => s.active).map((s) => <option key={s.id} value={s.id}>{s.name}</option>)}</select></Field>
        {!schedule && <Field label="Kind"><select value={f.kind} onChange={(e) => setF({ ...f, kind: e.target.value })}>{['note', 'repair', 'calibration', 'verification', 'maintenance'].map((k) => <option key={k}>{k}</option>)}</select></Field>}
        <Field label="Done on"><input type="date" max={today()} value={f.performed_on} onChange={(e) => setF({ ...f, performed_on: e.target.value })} /></Field>
        {checked && <Field label="Result"><select value={f.result} onChange={(e) => setF({ ...f, result: e.target.value })}><option value="pass">Pass</option><option value="adjusted">Pass after adjustment</option><option value="fail">Fail</option></select></Field>}
        <Field label="Done by" hint="Left empty, your name is used"><input value={f.performed_by} placeholder="A person or a service provider" onChange={(e) => setF({ ...f, performed_by: e.target.value })} /></Field>
        {checked && <Field label="Certificate or report number"><input value={f.certificate} onChange={(e) => setF({ ...f, certificate: e.target.value })} /></Field>}
        <Field label="Note" wide><textarea value={f.note} onChange={(e) => setF({ ...f, note: e.target.value })} /></Field>
      </div>
    </Modal>
  );
}

function ScheduleForm({ eq, onClose, onSaved }: { eq: Detail; onClose: () => void; onSaved: (e: Detail) => void }) {
  const [f, setF] = useState({ kind: 'calibration', name: '', interval_days: '365', next_due: today() });
  const save = async () => { const r = await attempt(() => api.post(`/equipment/${eq.id}/schedules`, { ...f, interval_days: Number(f.interval_days) }), 'Schedule added'); if (r) onSaved(r); };
  return (
    <Modal title={`Add a schedule to ${eq.code}`} onClose={onClose} footer={<><button onClick={onClose}>Cancel</button><button className="primary" disabled={!(Number(f.interval_days) > 0)} onClick={() => void save()}>Add</button></>}>
      <div className="form-grid">
        <Field label="Kind"><select value={f.kind} onChange={(e) => setF({ ...f, kind: e.target.value })}><option value="calibration">Calibration</option><option value="verification">Verification</option><option value="maintenance">Maintenance</option></select></Field>
        <Field label="Name"><input value={f.name} placeholder="Annual calibration" onChange={(e) => setF({ ...f, name: e.target.value })} /></Field>
        <Field label="Every (days)"><input type="number" min={1} step={1} value={f.interval_days} onChange={(e) => setF({ ...f, interval_days: e.target.value })} /></Field>
        <Field label="Next due"><input type="date" value={f.next_due} onChange={(e) => setF({ ...f, next_due: e.target.value })} /></Field>
      </div>
    </Modal>
  );
}

function EquipmentDetail({ id }: { id: number }) {
  const eq = useLoad<Detail>(() => api.get(`/equipment/${id}`), [id]);
  const [dialog, setDialog] = useState<'edit' | 'schedule' | { log: number | null } | null>(null);
  const d = eq.data;
  if (!d) return <Loading what={eq} />;
  const done = (e: Detail) => { eq.set(e); setDialog(null); };
  const setStatus = async (status: string, ask: string) => {
    const reason = window.prompt(ask)?.trim();
    if (!reason) return;
    const r = await attempt(() => api.sendWithReason('PATCH', `/equipment/${id}`, { status }, reason), 'Status changed');
    if (r) eq.set(r);
  };
  const moveDue = async (s: Schedule) => {
    const next_due = window.prompt(`New due date for "${s.name}" (YYYY-MM-DD)`, s.next_due)?.trim();
    if (!next_due || next_due === s.next_due) return;
    const reason = window.prompt('Give the reason for moving the due date. It is kept in the history.')?.trim();
    if (!reason) return;
    const r = await attempt(() => api.sendWithReason('PATCH', `/equipment/schedules/${s.id}`, { next_due }, reason), 'Due date moved');
    if (r) eq.set(r);
  };
  return (
    <Page title={<><span className="code">{d.code}</span> {d.name}</>} sub={<span className="row"><span className={`badge ${STATUS_BADGE[d.status]}`}>{d.status.replace(/_/g, ' ')}</span><span>{[d.kind, d.manufacturer, d.model].filter(Boolean).join(', ')}</span>{d.serial && <span>serial {d.serial}</span>}{d.location && <span>in {d.location}</span>}</span>}
      actions={<>
        <a className="btn" href="#/equipment">All equipment</a>
        <button onClick={() => setDialog('edit')}>Edit</button>
        {d.status === 'in_service' && <button onClick={() => void setStatus('out_of_service', `Take ${d.code} out of service? Give the reason. It is kept in the history.`)}>Take out of service</button>}
        {d.status === 'out_of_service' && <button onClick={() => void setStatus('in_service', `Return ${d.code} to service? Say what was done to make it fit for use. It is kept in the history.`)}>Return to service</button>}
        {d.status !== 'retired' && <button onClick={() => void setStatus('retired', `Retire ${d.code}? Give the reason. It is kept in the history.`)}>Retire</button>}
        <a className="btn" href={`#/deviations?raise=1&equipment=${d.id}`}>Raise a deviation</a>
        <button className="primary" onClick={() => setDialog({ log: null })}>Log work</button>
      </>}>
      {d.status === 'out_of_service' && <div className="notice error" style={{ marginBottom: 12 }}>This instrument is out of service. It cannot be named in a notebook entry until someone returns it to service.</div>}
      <div className="grid-2">
        <div className="col">
          <div className="card flush">
            <h2 className="section-head" style={{ padding: '10px 12px 0' }}>Log<span className="count">{d.events.length}</span></h2>
            {d.events.length === 0 ? <div className="empty">Nothing has been logged yet.</div> : (
              <div className="table-wrap"><table>
                <thead><tr><th>Date</th><th>Work</th><th>Result</th><th>Done by</th><th>Note</th></tr></thead>
                <tbody>{d.events.map((ev) => (
                  <tr key={ev.id}>
                    <td className="nowrap mono">{ev.performed_on}</td>
                    <td>{ev.schedule ?? ev.kind}{ev.schedule && <div className="muted small">{ev.kind}</div>}</td>
                    <td>{ev.result ? <span className={`badge ${RESULT_BADGE[ev.result]}`}>{ev.result}</span> : ''}{ev.certificate && <div className="muted small">{ev.certificate}</div>}</td>
                    <td className="small">{ev.performed_by}{ev.performed_by !== ev.actor_name && <div className="muted">logged by {ev.actor_name}</div>}</td>
                    <td className="small">{ev.note}{ev.entry_id && <div><a href={href.entry(ev.entry_id)}>entry {ev.entry_id}</a></div>}</td>
                  </tr>
                ))}</tbody>
              </table></div>
            )}
          </div>
          {d.notes && <div className="card">{d.notes}</div>}
        </div>
        <div className="col">
          <div className="card col" style={{ gap: 8 }}>
            <div className="row"><h2 className="grow" style={{ margin: 0 }}>Schedules</h2><button className="sm" onClick={() => setDialog('schedule')}>Add</button></div>
            {d.schedules.length === 0 && <div className="muted">No calibration or maintenance is scheduled.</div>}
            {d.schedules.map((s) => (
              <div key={s.id} className="col" style={{ gap: 2 }}>
                <div className="row"><b className="grow">{s.name}</b>{s.active ? <Due date={s.next_due} /> : <span className="muted small">stopped</span>}</div>
                <div className="row small"><span className="muted grow">{s.kind}, every {s.interval_days} days</span>{s.active ? <><button className="ghost sm" onClick={() => void moveDue(s)}>Move date</button><button className="sm" onClick={() => setDialog({ log: s.id })}>Log</button></> : null}</div>
              </div>
            ))}
          </div>
          {d.entries.length > 0 && <div className="card"><h2>Used in entries</h2><div className="lines">{d.entries.map((n) => <div key={n.id} className="line small"><a className="grow" href={href.entry(n.id)}>{n.title}</a><span className="muted mono">{n.entry_date}</span></div>)}</div></div>}
          {d.result_sets.length > 0 && <div className="card"><h2>Result sets from this instrument</h2><div className="lines">{d.result_sets.map((r) => <div key={r.id} className="line small"><a className="grow" href={href.result_set(r.id)}>{r.name}</a><span className="muted mono">{r.run_date ?? ''}</span></div>)}</div></div>}
        </div>
      </div>
      {dialog === 'edit' && <EquipmentForm id={d.id} initial={{ code: d.code, name: d.name, kind: d.kind, manufacturer: d.manufacturer, model: d.model, serial: d.serial, location_id: d.location_id ? String(d.location_id) : '', notes: d.notes }} onClose={() => setDialog(null)} onSaved={done} />}
      {dialog === 'schedule' && <ScheduleForm eq={d} onClose={() => setDialog(null)} onSaved={done} />}
      {dialog && typeof dialog === 'object' && <LogForm eq={d} scheduleId={dialog.log} onClose={() => setDialog(null)} onSaved={done} />}
    </Page>
  );
}

export function EquipmentPage({ id }: { id: number | null }) {
  const [retired, setRetired] = useState(false);
  const [adding, setAdding] = useState(false);
  const list = useLoad<Row[]>(() => (id ? Promise.resolve([]) : api.get(`/equipment${retired ? '?retired=1' : ''}`)), [id, retired]);
  if (id) return <EquipmentDetail id={id} />;
  if (!list.data) return <Loading what={list} />;
  return (
    <Page title="Equipment" sub="Instruments with their calibration and maintenance schedules. Each has a log that can only grow, and an entry names the equipment it used."
      actions={<><label className="check"><input type="checkbox" checked={retired} onChange={(e) => setRetired(e.target.checked)} />Show retired</label><button className="primary" onClick={() => setAdding(true)}>Add equipment</button></>}>
      <div className="card flush">
        {list.data.length === 0 ? <div className="empty">No equipment yet. Add an instrument, then give it a calibration or maintenance schedule.</div> : (
          <div className="table-wrap"><table>
            <thead><tr><th>Code</th><th>Name</th><th>Kind</th><th>Where</th><th>Status</th><th>Next due</th></tr></thead>
            <tbody>{list.data.map((e) => (
              <tr key={e.id}>
                <td><a className="code" href={href.equipment(e.id)}>{e.code}</a></td>
                <td><a href={href.equipment(e.id)}><b>{e.name}</b></a><div className="muted small">{[e.manufacturer, e.model].filter(Boolean).join(' ')}</div></td>
                <td>{e.kind}</td><td className="small">{e.location ?? ''}</td>
                <td><span className={`badge ${STATUS_BADGE[e.status]}`}>{e.status.replace(/_/g, ' ')}</span></td>
                <td><Due date={e.next_due} /></td>
              </tr>
            ))}</tbody>
          </table></div>
        )}
      </div>
      {adding && <EquipmentForm initial={blank} onClose={() => setAdding(false)} onSaved={(e) => { setAdding(false); go(`/equipment/${e.id}`); }} />}
    </Page>
  );
}
