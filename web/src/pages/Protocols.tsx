import { useEffect, useState } from 'react';
import { api } from '../api';
import { Markdown } from '../md';
import { useSession } from '../App';
import { Field, Loading, Page, Tabs, attempt, go, useLoad } from '../ui';
import { MEANING, SignDialog, Signature, signedAt } from './Notebook';

export function ProtocolsPage({ id }: { id: number | 'new' | null }) {
  const list = useLoad<any[]>(() => api.get('/protocols'), [id]);
  const p = useLoad<any>(() => (typeof id === 'number' ? api.get(`/protocols/${id}`) : Promise.resolve(null)), [id]);
  const [version, setVersion] = useState<number | null>(null);
  const [edit, setEdit] = useState<{ name: string; body_md: string; change_note: string } | null>(null);
  const [mode, setMode] = useState<'write' | 'preview'>('write');
  const [approving, setApproving] = useState(false);
  const { me } = useSession();
  useEffect(() => { setVersion(null); setEdit(id === 'new' ? { name: '', body_md: '', change_note: '' } : null); }, [id]);
  const d = p.data;
  const shown = d ? d.versions.find((v: any) => v.version === version) ?? d.versions[0] : null;
  const save = async () => {
    if (!edit) return;
    if (id === 'new') { const r = await attempt(() => api.post('/protocols', { name: edit.name, body_md: edit.body_md }), 'Protocol created'); if (r) go(`/protocols/${r.id}`); }
    else { const r = await attempt(() => api.post(`/protocols/${id}/versions`, { body_md: edit.body_md, change_note: edit.change_note }), 'New version saved'); if (r) { setEdit(null); p.reload(); list.reload(); } }
  };
  const approvals: Signature[] = shown?.approvals ?? [];
  const approve = async (password: string, comment: string) => {
    if (!(await attempt(() => api.post(`/protocols/versions/${shown.id}/approve`, { password, comment }), 'Approved'))) return false;
    setApproving(false); p.reload(); list.reload();
    return true;
  };
  return (
    <Page title="Protocols" sub="Every change makes a new version, and an admin approves a version by signing it. An entry keeps pointing at the version it actually followed." actions={<button className="primary" onClick={() => go('/protocols/new')}>New protocol</button>}>
      <div className="grid-2" style={{ gridTemplateColumns: '260px minmax(0, 1fr)' }}>
        <div className="card flush loc-tree" style={{ padding: 6 }}>
          {!list.data ? <Loading what={list} /> : list.data.length === 0 ? <div className="empty">No protocols yet.</div> : list.data.map((x) => <a key={x.id} href={`#/protocols/${x.id}`} className={x.id === id ? 'on' : ''}><span>{x.name}{x.archived ? ' (archived)' : ''}</span><span className="count">v{x.latest_version}{x.latest_approved ? '' : ' draft'}</span></a>)}
        </div>
        <div>
          {edit ? (
            <div className="card col">
              <h2>{id === 'new' ? 'New protocol' : `New version of ${d?.name}`}</h2>
              {id === 'new' && <Field label="Name *"><input value={edit.name} onChange={(e) => setEdit({ ...edit, name: e.target.value })} /></Field>}
              <Tabs value={mode} onChange={setMode} options={[['write', 'Write'], ['preview', 'Preview']]} />
              {mode === 'write' ? <textarea style={{ minHeight: 300, fontFamily: 'var(--mono)', fontSize: 13 }} placeholder="Steps, in Markdown" value={edit.body_md} onChange={(e) => setEdit({ ...edit, body_md: e.target.value })} /> : <Markdown text={edit.body_md} />}
              {id !== 'new' && <Field label="What changed"><input value={edit.change_note} onChange={(e) => setEdit({ ...edit, change_note: e.target.value })} /></Field>}
              <div className="row"><button className="primary" disabled={!edit.body_md.trim() || (id === 'new' && !edit.name.trim())} onClick={() => void save()}>Save</button><button onClick={() => (id === 'new' ? go('/protocols') : setEdit(null))}>Cancel</button></div>
            </div>
          ) : d && shown ? (
            <div className="card col">
              <div className="row">
                <h2 className="grow" style={{ margin: 0 }}>{d.name}</h2>
                <select aria-label="Version" value={shown.version} onChange={(e) => setVersion(Number(e.target.value))}>{d.versions.map((v: any) => <option key={v.id} value={v.version}>Version {v.version}, {String(v.created_at).slice(0, 10)}</option>)}</select>
                <a className="btn" href={`#/changes/new?protocol=${d.id}`}>Ask for a change</a>
                <button onClick={() => { setEdit({ name: d.name, body_md: d.versions[0].body_md, change_note: '' }); setMode('write'); }}>Edit as new version</button>
                <button className="ghost" onClick={async () => { await attempt(() => api.patch(`/protocols/${d.id}`, { archived: !d.archived }), d.archived ? 'Restored' : 'Archived'); p.reload(); list.reload(); }}>{d.archived ? 'Restore' : 'Archive'}</button>
              </div>
              <div className="muted small">By {shown.author ?? 'unknown'}{shown.change_note ? `. Change: ${shown.change_note}` : ''}{shown.version !== d.versions[0].version ? '. This is an older version.' : ''}{shown.retrain ? '. People have to be trained again from this version on.' : ''}</div>
              <div className="col" style={{ gap: 4 }}>
                {approvals.length === 0 && <div className="notice">Version {shown.version} has not been approved.</div>}
                {approvals.map((g) => <div key={g.id}><b>{g.signer_name}</b> <span className="badge plain">{MEANING[g.meaning] ?? g.meaning}</span> <span className="muted nowrap">{signedAt(g.signed_at)}</span>{g.comment && <div className="muted">{g.comment}</div>}</div>)}
                {me.role === 'admin' && !approvals.some((g) => g.signer_id === me.id) && <div className="no-print"><button onClick={() => setApproving(true)}>Approve version {shown.version}</button></div>}
              </div>
              {approving && <SignDialog title={`Approve version ${shown.version}`} action="Approve and sign" what="protocol version" name={me.display_name} meaning="its approver" lead={`You approve version ${shown.version} of ${d.name} for use, exactly as it reads now. An approval cannot be withdrawn. To replace it, write a new version.`} onClose={() => setApproving(false)} onSign={approve} />}
              <Markdown text={shown.body_md} />
            </div>
          ) : typeof id === 'number' ? <Loading what={p} /> : <div className="card empty">Choose a protocol, or write a new one.</div>}
        </div>
      </div>
    </Page>
  );
}
