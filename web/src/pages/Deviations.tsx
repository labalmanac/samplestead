import { useEffect, useState } from 'react';
import { useSession } from '../App';
import { api } from '../api';
import { Field, Loading, Modal, Page, Tabs, attempt, go, href, today, useLoad } from '../ui';
import { MEANING, SignDialog, Signature, signedAt } from './Notebook';

interface Row { id: number; code: string; title: string; occurred_on: string; severity: string; status: string; raised_by_name: string | null; open_actions: number; actions: number }
interface Action { id: number; kind: string; description: string; owner_id: number | null; owner: string | null; due_on: string | null; status: string; outcome: string; done_at: string | null; done_by: string | null }
interface Detail extends Omit<Row, 'actions'> {
  description: string; root_cause: string; raised_at: string; closed_at: string | null;
  entry: { id: number; title: string } | null; equipment: { id: number; code: string; name: string } | null; protocol: { id: number; name: string } | null; sample: { id: number; code: string; name: string } | null;
  actions: Action[]; signatures: Signature[];
}
const SEVERITY: Record<string, string> = { minor: 'plain', major: 'pending', critical: 'expired' };
const ACTION: Record<string, string> = { open: 'pending', done: 'ok', cancelled: 'depleted' };
const KIND: Record<string, string> = { correction: 'Correction', corrective: 'Corrective action', preventive: 'Preventive action' };

function RaiseForm({ link, onClose }: { link: { equipment_id?: number; entry_id?: number; protocol_id?: number }; onClose: () => void }) {
  const [f, setF] = useState({ title: '', description: '', occurred_on: today(), severity: 'minor' });
  const save = async () => { const r = await attempt(() => api.post('/deviations', { ...f, ...link }), 'Deviation raised'); if (r) go(`/deviations/${r.id}`); };
  return (
    <Modal title="Raise a deviation" onClose={onClose} footer={<><button onClick={onClose}>Cancel</button><button className="primary" disabled={!f.title.trim()} onClick={() => void save()}>Raise</button></>}>
      <div className="form-grid">
        <Field label="What happened, in a few words *" wide><input value={f.title} onChange={(e) => setF({ ...f, title: e.target.value })} /></Field>
        <Field label="When"><input type="date" max={today()} value={f.occurred_on} onChange={(e) => setF({ ...f, occurred_on: e.target.value })} /></Field>
        <Field label="Severity"><select value={f.severity} onChange={(e) => setF({ ...f, severity: e.target.value })}><option value="minor">Minor</option><option value="major">Major</option><option value="critical">Critical</option></select></Field>
        <Field label="What was seen, and what it may have affected" wide><textarea style={{ minHeight: 120 }} value={f.description} onChange={(e) => setF({ ...f, description: e.target.value })} /></Field>
      </div>
      {(link.equipment_id || link.entry_id || link.protocol_id) && <p className="muted">The deviation will point at the {link.equipment_id ? 'instrument' : link.entry_id ? 'entry' : 'protocol'} you came from.</p>}
    </Modal>
  );
}

function DeviationDetail({ id }: { id: number }) {
  const { me } = useSession();
  const dev = useLoad<Detail>(() => api.get(`/deviations/${id}`), [id]);
  const people = useLoad<{ id: number; display_name: string; active: number }[]>(() => api.get('/people'), []);
  const [text, setText] = useState<{ description: string; root_cause: string } | null>(null);
  const [act, setAct] = useState<{ kind: string; description: string; owner_id: string; due_on: string } | null>(null);
  const [closing, setClosing] = useState(false);
  useEffect(() => { if (dev.data) setText({ description: dev.data.description, root_cause: dev.data.root_cause }); }, [dev.data]);
  const d = dev.data;
  if (!d || !text) return <Loading what={dev} />;
  const actions = d.actions;
  const closed = d.status === 'closed';
  const dirty = text.description !== d.description || text.root_cause !== d.root_cause;
  const save = async () => { const r = await attempt(() => api.patch(`/deviations/${id}`, text), 'Saved'); if (r) dev.set(r); };
  const addAction = async () => {
    if (!act) return;
    const r = await attempt(() => api.post(`/deviations/${id}/actions`, { ...act, owner_id: act.owner_id ? Number(act.owner_id) : null, due_on: act.due_on || null }), 'Action added');
    if (r) { dev.set(r); setAct(null); }
  };
  const resolve = async (a: Action, status: 'done' | 'cancelled') => {
    const outcome = window.prompt(status === 'done' ? 'What was done, and how do you know it worked?' : 'Why is this action no longer needed?')?.trim();
    if (!outcome) return;
    const r = await attempt(() => api.post(`/deviations/actions/${a.id}/resolve`, { status, outcome }), status === 'done' ? 'Action finished' : 'Action cancelled');
    if (r) dev.set(r);
  };
  const close = async (password: string, comment: string) => {
    const r = await attempt(() => api.post(`/deviations/${id}/close`, { password, comment }), 'Closed and signed');
    if (!r) return false;
    dev.set(r); setClosing(false);
    return true;
  };
  const open = actions.filter((a) => a.status === 'open').length;
  return (
    <Page title={<><span className="code">{d.code}</span> {d.title}</>} sub={<span className="row"><span className={`badge ${closed ? 'locked' : 'pending'}`}>{d.status}</span><span className={`badge ${SEVERITY[d.severity]}`}>{d.severity}</span><span>happened {d.occurred_on}</span><span>raised by {d.raised_by_name ?? 'unknown'}</span></span>}
      actions={<>
        <a className="btn" href="#/deviations">All deviations</a>
        <button onClick={() => window.print()}>Print</button>
        {!closed && <button disabled={!dirty} onClick={() => void save()}>Save</button>}
        {!closed && me.role === 'admin' && <button className="primary" disabled={dirty} onClick={() => setClosing(true)}>Close and sign</button>}
      </>}>
      {closing && <SignDialog title={`Close ${d.code}`} action="Close and sign" what="deviation" name={me.display_name} meaning="its approver" lead="You sign that the root cause is understood and the actions are finished. A closed deviation can never be changed again." onClose={() => setClosing(false)} onSign={close} />}
      <div className="grid-2">
        <div className="col">
          <div className="card col">
            <Field label="What was seen, and what it may have affected">{closed ? <div style={{ whiteSpace: 'pre-wrap' }}>{d.description || 'Nothing written.'}</div> : <textarea style={{ minHeight: 110 }} value={text.description} onChange={(e) => setText({ ...text, description: e.target.value })} />}</Field>
            <Field label="Root cause" hint={closed ? undefined : 'Needed before the deviation can be closed'}>{closed ? <div style={{ whiteSpace: 'pre-wrap' }}>{d.root_cause}</div> : <textarea style={{ minHeight: 90 }} value={text.root_cause} onChange={(e) => setText({ ...text, root_cause: e.target.value })} />}</Field>
          </div>
          <div className="card col" style={{ gap: 8 }}>
            <div className="row"><h2 className="grow" style={{ margin: 0 }}>Actions</h2>{!closed && <button className="sm no-print" onClick={() => setAct({ kind: 'corrective', description: '', owner_id: String(me.id), due_on: '' })}>Add an action</button>}</div>
            {actions.length === 0 && <div className="muted">No actions yet. Add what will be done to put it right and to keep it from happening again.</div>}
            {actions.map((a) => (
              <div key={a.id} className="col" style={{ gap: 2, borderTop: '1px solid var(--border)', paddingTop: 8 }}>
                <div className="row"><span className="badge plain">{KIND[a.kind]}</span><span className="grow">{a.description}</span><span className={`badge ${a.status === 'open' && a.due_on && a.due_on < today() ? 'expired' : ACTION[a.status]}`}>{a.status}</span></div>
                <div className="row small"><span className="muted grow">{a.owner ?? 'Nobody'} owns it{a.due_on ? `, due ${a.due_on}` : ''}</span>
                  {a.status === 'open' && !closed && <span className="no-print"><button className="sm" onClick={() => void resolve(a, 'done')}>Finish</button> <button className="ghost sm" onClick={() => void resolve(a, 'cancelled')}>Cancel</button></span>}
                </div>
                {a.outcome && <div className="small">{a.done_by}, {String(a.done_at).slice(0, 10)}: {a.outcome}</div>}
              </div>
            ))}
          </div>
        </div>
        <div className="col">
          <div className="card col" style={{ gap: 6 }}>
            <h2 style={{ margin: 0 }}>Concerns</h2>
            {!d.entry && !d.equipment && !d.protocol && !d.sample && <div className="muted">Not linked to a record.</div>}
            {d.entry && <div>Entry <a href={href.entry(d.entry.id)}>{d.entry.title}</a></div>}
            {d.equipment && <div>Equipment <a href={href.equipment(d.equipment.id)}><span className="code">{d.equipment.code}</span> {d.equipment.name}</a></div>}
            {d.protocol && <div>Protocol <a href={href.protocol(d.protocol.id)}>{d.protocol.name}</a></div>}
            {d.sample && <div>Sample <a href={href.sample(d.sample.code)}><span className="code">{d.sample.code}</span> {d.sample.name}</a></div>}
          </div>
          <div className="card col" style={{ gap: 8 }}>
            <h2 style={{ margin: 0 }}>Signatures</h2>
            {d.signatures.length === 0 && <div className="muted">{open ? `${open} ${open === 1 ? 'action is' : 'actions are'} still open.` : 'Not closed yet. An admin closes a deviation by signing it.'}</div>}
            {d.signatures.map((g) => <div key={g.id}><b>{g.signer_name}</b> <span className="badge plain">{MEANING[g.meaning] ?? g.meaning}</span><div className="muted small nowrap">{signedAt(g.signed_at)}</div>{g.comment && <div className="muted">{g.comment}</div>}</div>)}
          </div>
        </div>
      </div>
      {act && (
        <Modal title="Add an action" onClose={() => setAct(null)} footer={<><button onClick={() => setAct(null)}>Cancel</button><button className="primary" disabled={!act.description.trim()} onClick={() => void addAction()}>Add</button></>}>
          <div className="form-grid">
            <Field label="Kind"><select value={act.kind} onChange={(e) => setAct({ ...act, kind: e.target.value })}><option value="correction">Correction: put this case right</option><option value="corrective">Corrective: remove the cause</option><option value="preventive">Preventive: stop it elsewhere</option></select></Field>
            <Field label="Owner"><select value={act.owner_id} onChange={(e) => setAct({ ...act, owner_id: e.target.value })}><option value="">Nobody yet</option>{people.data?.filter((u) => u.active).map((u) => <option key={u.id} value={u.id}>{u.display_name}</option>)}</select></Field>
            <Field label="Due on"><input type="date" value={act.due_on} onChange={(e) => setAct({ ...act, due_on: e.target.value })} /></Field>
            <Field label="What has to be done *" wide><textarea value={act.description} onChange={(e) => setAct({ ...act, description: e.target.value })} /></Field>
          </div>
        </Modal>
      )}
    </Page>
  );
}

export function DeviationsPage({ id, query }: { id: number | null; query: URLSearchParams }) {
  const list = useLoad<Row[]>(() => (id ? Promise.resolve([]) : api.get('/deviations')), [id]);
  const [tab, setTab] = useState<'open' | 'closed'>('open');
  const [raising, setRaising] = useState(query.get('raise') === '1');
  if (id) return <DeviationDetail id={id} />;
  if (!list.data) return <Loading what={list} />;
  const n = (k: string) => { const v = Number(query.get(k)); return Number.isInteger(v) && v > 0 ? v : undefined; };
  const open = list.data.filter((d) => d.status === 'open');
  const shown = tab === 'open' ? open : list.data.filter((d) => d.status === 'closed');
  return (
    <Page title="Deviations" sub="What did not go as the procedure says, with the actions that put it right and keep it from happening again. An admin closes a deviation by signing it."
      actions={<button className="primary" onClick={() => setRaising(true)}>Raise a deviation</button>}>
      <Tabs value={tab} onChange={setTab} options={[['open', `Open (${open.length})`], ['closed', 'Closed']]} />
      <div className="card flush">
        {shown.length === 0 ? <div className="empty">{tab === 'open' ? 'No open deviations.' : 'No closed deviations yet.'}</div> : (
          <div className="table-wrap"><table>
            <thead><tr><th>Code</th><th>What happened</th><th>When</th><th>Severity</th><th>Actions</th><th>Raised by</th></tr></thead>
            <tbody>{shown.map((d) => (
              <tr key={d.id}>
                <td><a className="code" href={href.deviation(d.id)}>{d.code}</a></td>
                <td><a href={href.deviation(d.id)}><b>{d.title}</b></a></td>
                <td className="mono nowrap">{d.occurred_on}</td>
                <td><span className={`badge ${SEVERITY[d.severity]}`}>{d.severity}</span></td>
                <td>{d.actions === 0 ? <span className="muted">none</span> : d.open_actions ? <span className="badge pending">{d.open_actions} open of {d.actions}</span> : <span className="badge ok">{d.actions} finished</span>}</td>
                <td className="small">{d.raised_by_name ?? ''}</td>
              </tr>
            ))}</tbody>
          </table></div>
        )}
      </div>
      {raising && <RaiseForm link={{ equipment_id: n('equipment'), entry_id: n('entry'), protocol_id: n('protocol') }} onClose={() => setRaising(false)} />}
    </Page>
  );
}
