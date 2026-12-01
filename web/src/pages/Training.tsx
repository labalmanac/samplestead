import { useState } from 'react';
import { useSession } from '../App';
import { api } from '../api';
import { Field, Loading, Modal, Page, Tabs, attempt, href, today, useLoad } from '../ui';
import { Signature, signedAt } from './Notebook';

interface Matrix { required: boolean; people: { id: number; display_name: string }[]; protocols: { id: number; name: string; version: number; version_id: number; counts_from: number; trained: number[] }[] }
interface Rec {
  id: number; user_id: number; person: string; protocol_id: number; protocol: string; trained_version: number; trained_on: string; expires_on: string | null;
  trainer_name: string; note: string; withdrawn_at: string | null; withdrawn_by: string | null; withdrawn_reason: string | null; signatures: Signature[];
}

function RecordForm({ matrix, onClose, onSaved }: { matrix: Matrix; onClose: () => void; onSaved: () => void }) {
  const { me } = useSession();
  const [f, setF] = useState({ user_id: '', protocol_id: '', trained_on: today(), expires_on: '', note: '', password: '' });
  const p = matrix.protocols.find((x) => String(x.id) === f.protocol_id);
  const save = async () => {
    const r = await attempt(() => api.post('/training', { user_id: Number(f.user_id), protocol_id: Number(f.protocol_id), trained_on: f.trained_on, expires_on: f.expires_on || null, note: f.note, password: f.password }), 'Training recorded');
    if (r) onSaved(); else setF({ ...f, password: '' });
  };
  return (
    <Modal title="Record training" onClose={onClose} footer={<><button onClick={onClose}>Cancel</button><button className="primary" disabled={!f.user_id || !f.protocol_id || !f.password} onClick={() => void save()}>Record and sign</button></>}>
      <p className="muted" style={{ marginTop: 0 }}>Signing as <b>{me.display_name}</b>, the trainer. A training record cannot be edited afterwards. It can be withdrawn, with a reason.</p>
      <div className="form-grid">
        <Field label="Person *"><select value={f.user_id} onChange={(e) => setF({ ...f, user_id: e.target.value })}><option value="" />{matrix.people.map((u) => <option key={u.id} value={u.id}>{u.display_name}</option>)}</select></Field>
        <Field label="Protocol *" hint={p ? `Recorded on version ${p.version}, the current one` : undefined}><select value={f.protocol_id} onChange={(e) => setF({ ...f, protocol_id: e.target.value })}><option value="" />{matrix.protocols.map((x) => <option key={x.id} value={x.id}>{x.name}</option>)}</select></Field>
        <Field label="Trained on"><input type="date" max={today()} value={f.trained_on} onChange={(e) => setF({ ...f, trained_on: e.target.value })} /></Field>
        <Field label="Runs out on" hint="Empty means it does not run out"><input type="date" value={f.expires_on} onChange={(e) => setF({ ...f, expires_on: e.target.value })} /></Field>
        <Field label="Note" wide><input value={f.note} placeholder="How the training was done and checked" onChange={(e) => setF({ ...f, note: e.target.value })} /></Field>
        <Field label="Your password" wide><input type="password" autoComplete="current-password" value={f.password} onChange={(e) => setF({ ...f, password: e.target.value })} /></Field>
      </div>
    </Modal>
  );
}

export function TrainingPage() {
  const { me } = useSession();
  const matrix = useLoad<Matrix>(() => api.get('/training/matrix'), []);
  const records = useLoad<Rec[]>(() => api.get('/training'), []);
  const [tab, setTab] = useState<'matrix' | 'records'>('matrix');
  const [adding, setAdding] = useState(false);
  if (!matrix.data || !records.data) return <Loading what={matrix.data ? records : matrix} />;
  const m = matrix.data;
  const reload = () => { matrix.reload(); records.reload(); };
  const withdraw = async (r: Rec) => {
    const reason = window.prompt(`Withdraw the training of ${r.person} on "${r.protocol}"? Give the reason. It is kept with the record.`)?.trim();
    if (!reason) return;
    if (await attempt(() => api.post(`/training/${r.id}/withdraw`, { reason }), 'Withdrawn')) reload();
  };
  const state = (r: Rec) => (r.withdrawn_at ? ['depleted', 'withdrawn'] : r.expires_on && r.expires_on < today() ? ['expired', 'run out'] : ['ok', 'current']);
  return (
    <Page title="Training" sub="Who is trained on which protocol. An admin records training by signing it. Training carries over to new versions of a protocol until a change asks for retraining."
      actions={me.role === 'admin' ? <button className="primary" onClick={() => setAdding(true)}>Record training</button> : undefined}>
      <div className={`notice${m.required ? '' : ' warning'}`} style={{ marginBottom: 12 }}>
        {m.required ? 'The rule is on: an entry that follows a protocol can only be written, locked or reviewed by a person with current training on it.' : 'The rule is off: training is recorded, and nobody is stopped from following a protocol. An admin can switch the rule on under Settings, People.'}
      </div>
      <Tabs value={tab} onChange={setTab} options={[['matrix', 'Who is trained'], ['records', `Records (${records.data.length})`]]} />
      {tab === 'matrix' ? (
        <div className="card flush">
          {m.protocols.length === 0 ? <div className="empty">No protocols yet. Write one under <a href="#/protocols">Protocols</a>.</div> : (
            <div className="table-wrap"><table>
              <thead><tr><th>Protocol</th>{m.people.map((u) => <th key={u.id}>{u.display_name}</th>)}</tr></thead>
              <tbody>{m.protocols.map((p) => (
                <tr key={p.id}>
                  <td><a href={href.protocol(p.id)}><b>{p.name}</b></a><div className="muted small">version {p.version}{p.counts_from > 1 ? `, training counts from version ${p.counts_from}` : ''}</div></td>
                  {m.people.map((u) => <td key={u.id}>{p.trained.includes(u.id) ? <span className="badge ok">trained</span> : <span className="muted small">not trained</span>}</td>)}
                </tr>
              ))}</tbody>
            </table></div>
          )}
        </div>
      ) : (
        <div className="card flush">
          {records.data.length === 0 ? <div className="empty">No training has been recorded yet.</div> : (
            <div className="table-wrap"><table>
              <thead><tr><th>Person</th><th>Protocol</th><th>Trained on</th><th>Runs out</th><th>Signed by</th><th>State</th><th /></tr></thead>
              <tbody>{records.data.map((r) => { const [badge, label] = state(r); return (
                <tr key={r.id}>
                  <td><b>{r.person}</b></td>
                  <td><a href={href.protocol(r.protocol_id)}>{r.protocol}</a><div className="muted small">version {r.trained_version}</div></td>
                  <td className="mono nowrap">{r.trained_on}</td><td className="mono nowrap">{r.expires_on ?? ''}</td>
                  <td className="small">{r.signatures.map((g) => <div key={g.id}>{g.signer_name}<div className="muted nowrap">{signedAt(g.signed_at)}</div></div>)}{r.note && <div className="muted">{r.note}</div>}</td>
                  <td><span className={`badge ${badge}`}>{label}</span>{r.withdrawn_at && <div className="muted small">{r.withdrawn_by}: {r.withdrawn_reason}</div>}</td>
                  <td className="right">{me.role === 'admin' && !r.withdrawn_at && <button className="ghost sm" onClick={() => void withdraw(r)}>Withdraw</button>}</td>
                </tr>
              ); })}</tbody>
            </table></div>
          )}
        </div>
      )}
      {adding && <RecordForm matrix={m} onClose={() => setAdding(false)} onSaved={() => { setAdding(false); reload(); }} />}
    </Page>
  );
}
