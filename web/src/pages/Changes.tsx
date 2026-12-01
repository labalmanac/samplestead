import { useEffect, useState } from 'react';
import { useSession } from '../App';
import { api } from '../api';
import { Markdown } from '../md';
import { Field, Loading, Page, Tabs, attempt, go, href, useLoad } from '../ui';
import { MEANING, SignDialog, Signature, signedAt } from './Notebook';

interface Row { id: number; code: string; protocol_id: number; protocol: string; base_version: number; new_version: number | null; title: string; reason: string; impact: string; retraining: number; status: string; requested_by: number | null; requested_by_name: string; requested_at: string; decided_by_name: string | null; decided_at: string | null; decision_note: string }
interface Detail extends Row { proposed_body_md: string; base_body_md: string; latest_version: number; signatures: Signature[] }
const BADGE: Record<string, string> = { open: 'pending', approved: 'ok', rejected: 'expired', withdrawn: 'depleted' };

function ChangeForm({ protocolId }: { protocolId: string | null }) {
  const protocols = useLoad<{ id: number; name: string; latest_version: number }[]>(() => api.get('/protocols'), []);
  const [f, setF] = useState({ protocol_id: protocolId ?? '', title: '', reason: '', impact: '', proposed_body_md: '', retraining: false });
  const [mode, setMode] = useState<'write' | 'preview'>('write');
  // the proposal starts from the current text of the protocol
  useEffect(() => { if (f.protocol_id) api.get(`/protocols/${f.protocol_id}`).then((p) => setF((x) => ({ ...x, proposed_body_md: p.versions[0].body_md }))).catch(() => undefined); }, [f.protocol_id]);
  const save = async () => { const r = await attempt(() => api.post('/changes', { ...f, protocol_id: Number(f.protocol_id) }), 'Change requested'); if (r) go(`/changes/${r.id}`); };
  const p = protocols.data?.find((x) => String(x.id) === f.protocol_id);
  return (
    <Page title="Ask for a change" sub="Propose the next text of a protocol, with the reason. An admin other than you approves it by signing, and the approval writes the new version."
      actions={<><a className="btn" href="#/changes">Cancel</a><button className="primary" disabled={!f.protocol_id || !f.title.trim() || !f.reason.trim() || !f.proposed_body_md.trim()} onClick={() => void save()}>Ask for the change</button></>}>
      <div className="card col">
        <div className="form-grid">
          <Field label="Protocol *" hint={p ? `Current version: ${p.latest_version}` : undefined}><select value={f.protocol_id} onChange={(e) => setF({ ...f, protocol_id: e.target.value })}><option value="" />{protocols.data?.map((x) => <option key={x.id} value={x.id}>{x.name}</option>)}</select></Field>
          <Field label="Title *"><input value={f.title} placeholder="What changes, in a few words" onChange={(e) => setF({ ...f, title: e.target.value })} /></Field>
          <Field label="Why the change is needed *" wide><textarea value={f.reason} onChange={(e) => setF({ ...f, reason: e.target.value })} /></Field>
          <Field label="What it affects" wide hint="Running work, results already recorded, equipment, other protocols"><textarea value={f.impact} onChange={(e) => setF({ ...f, impact: e.target.value })} /></Field>
        </div>
        <label className="check"><input type="checkbox" checked={f.retraining} onChange={(e) => setF({ ...f, retraining: e.target.checked })} />People have to be trained again before they follow the new version</label>
        <Tabs value={mode} onChange={setMode} options={[['write', 'Proposed text'], ['preview', 'Preview']]} />
        {mode === 'write' ? <textarea aria-label="Proposed text" style={{ minHeight: 300, fontFamily: 'var(--mono)', fontSize: 13 }} value={f.proposed_body_md} onChange={(e) => setF({ ...f, proposed_body_md: e.target.value })} /> : <Markdown text={f.proposed_body_md} />}
      </div>
    </Page>
  );
}

function ChangeDetail({ id }: { id: number }) {
  const { me } = useSession();
  const change = useLoad<Detail>(() => api.get(`/changes/${id}`), [id]);
  const [approving, setApproving] = useState(false);
  const [tab, setTab] = useState<'proposed' | 'current'>('proposed');
  const c = change.data;
  if (!c) return <Loading what={change} />;
  const open = c.status === 'open';
  const mine = c.requested_by === me.id;
  const approve = async (password: string, note: string) => {
    const r = await attempt(() => api.post(`/changes/${id}/approve`, { password, note }), 'Approved. The new version is written');
    if (!r) return false;
    change.set(r); setApproving(false);
    return true;
  };
  const reject = async () => {
    const note = window.prompt('Why is the change rejected? The reason is kept with the request.')?.trim();
    if (!note) return;
    const r = await attempt(() => api.post(`/changes/${id}/reject`, { note }), 'Rejected');
    if (r) change.set(r);
  };
  const withdraw = async () => { if (!window.confirm(`Withdraw ${c.code}?`)) return; const r = await attempt(() => api.post(`/changes/${id}/withdraw`), 'Withdrawn'); if (r) change.set(r); };
  return (
    <Page title={<><span className="code">{c.code}</span> {c.title}</>} sub={<span className="row"><span className={`badge ${BADGE[c.status]}`}>{c.status}</span><span>for <a href={href.protocol(c.protocol_id)}>{c.protocol}</a>, written against version {c.base_version}</span><span>asked by {c.requested_by_name} on {c.requested_at.slice(0, 10)}</span></span>}
      actions={<>
        <a className="btn" href="#/changes">All changes</a>
        {open && (mine || me.role === 'admin') && <button onClick={() => void withdraw()}>Withdraw</button>}
        {open && me.role === 'admin' && <button onClick={() => void reject()}>Reject</button>}
        {open && me.role === 'admin' && !mine && <button className="primary" onClick={() => setApproving(true)}>Approve and sign</button>}
      </>}>
      {approving && <SignDialog title={`Approve ${c.code}`} action="Approve and sign" what="change request" name={me.display_name} meaning="its approver" lead={`You approve this change to ${c.protocol}. The proposed text becomes version ${c.base_version + 1}, approved for use, in the same step. This cannot be undone: a later change needs a new request.`} onClose={() => setApproving(false)} onSign={approve} />}
      {open && me.role === 'admin' && mine && <div className="notice" style={{ marginBottom: 12 }}>You asked for this change, so another admin has to approve it.</div>}
      {open && c.latest_version !== c.base_version && <div className="notice warning" style={{ marginBottom: 12 }}>The protocol has moved to version {c.latest_version} since this was written. It can no longer be approved. Withdraw it and ask again from the current text.</div>}
      <div className="grid-2">
        <div className="col">
          <div className="card col">
            <Tabs value={tab} onChange={setTab} options={[['proposed', 'Proposed text'], ['current', `Version ${c.base_version}`]]} />
            <Markdown text={tab === 'proposed' ? c.proposed_body_md : c.base_body_md} />
          </div>
        </div>
        <div className="col">
          <div className="card col" style={{ gap: 8 }}>
            <div><h2>Why</h2><div style={{ whiteSpace: 'pre-wrap' }}>{c.reason}</div></div>
            <div><h2>What it affects</h2><div style={{ whiteSpace: 'pre-wrap' }}>{c.impact || <span className="muted">Nothing written.</span>}</div></div>
            <div>{c.retraining ? <span className="badge pending">retraining needed</span> : <span className="muted">Training on the earlier version carries over.</span>}</div>
          </div>
          <div className="card col" style={{ gap: 8 }}>
            <h2 style={{ margin: 0 }}>Decision</h2>
            {open && <div className="muted">Waiting for an admin.</div>}
            {!open && <div><b>{c.decided_by_name}</b> <span className="muted nowrap">{String(c.decided_at).slice(0, 10)}</span>{c.new_version && <div>Written as <a href={href.protocol(c.protocol_id)}>version {c.new_version}</a>.</div>}{c.decision_note && <div className="muted">{c.decision_note}</div>}</div>}
            {c.signatures.map((g) => <div key={g.id}><b>{g.signer_name}</b> <span className="badge plain">{MEANING[g.meaning] ?? g.meaning}</span><div className="muted small nowrap">{signedAt(g.signed_at)}</div></div>)}
          </div>
        </div>
      </div>
    </Page>
  );
}

export function ChangesPage({ id, protocolId }: { id: number | 'new' | null; protocolId: string | null }) {
  const list = useLoad<Row[]>(() => (id ? Promise.resolve([]) : api.get('/changes')), [id]);
  if (id === 'new') return <ChangeForm protocolId={protocolId} />;
  if (id) return <ChangeDetail id={id} />;
  if (!list.data) return <Loading what={list} />;
  return (
    <Page title="Change control" sub="Changes to protocols, each with its reason, its impact and the decision. Approving a change writes the new version of the protocol."
      actions={<a className="btn primary" href="#/changes/new">Ask for a change</a>}>
      <div className="card flush">
        {list.data.length === 0 ? <div className="empty">No change has been asked for yet.</div> : (
          <div className="table-wrap"><table>
            <thead><tr><th>Code</th><th>Change</th><th>Protocol</th><th>Asked by</th><th>Status</th></tr></thead>
            <tbody>{list.data.map((c) => (
              <tr key={c.id}>
                <td><a className="code" href={href.change(c.id)}>{c.code}</a></td>
                <td><a href={href.change(c.id)}><b>{c.title}</b></a>{c.retraining ? <div className="muted small">retraining needed</div> : null}</td>
                <td><a href={href.protocol(c.protocol_id)}>{c.protocol}</a><div className="muted small">{c.new_version ? `became version ${c.new_version}` : `against version ${c.base_version}`}</div></td>
                <td className="small">{c.requested_by_name}<div className="muted">{c.requested_at.slice(0, 10)}</div></td>
                <td><span className={`badge ${BADGE[c.status]}`}>{c.status}</span></td>
              </tr>
            ))}</tbody>
          </table></div>
        )}
      </div>
    </Page>
  );
}
