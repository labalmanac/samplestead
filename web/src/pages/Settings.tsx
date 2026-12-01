import { useEffect, useState } from 'react';
import { useSession } from '../App';
import { api } from '../api';
import { Field, Loading, Modal, Page, Tabs, attempt, toast, useLoad } from '../ui';

function Model() {
  const { refresh } = useSession();
  const cfg = useLoad<any>(() => api.get('/settings/llm'), []);
  const [f, setF] = useState<any>(null);
  const [test, setTest] = useState<{ ok: boolean; text: string } | null>(null);
  const [busy, setBusy] = useState(false);
  useEffect(() => { if (cfg.data) setF({ provider: cfg.data.provider, model: cfg.data.model, base_url: cfg.data.base_url, effort: cfg.data.effort, api_key: '' }); }, [cfg.data]);
  if (!cfg.data || !f) return <Loading what={cfg} />;
  const d = cfg.data;
  const save = async () => { const r = await attempt(() => api.put('/settings/llm', f), 'Saved'); if (r) { cfg.set(r); setTest(null); refresh(); } };
  const run = async () => { setBusy(true); setTest(null); try { const r = await api.post('/settings/llm/test'); setTest({ ok: true, text: `${r.label} answered in ${r.ms} ms: "${r.reply}"` }); } catch (e) { setTest({ ok: false, text: e instanceof Error ? e.message : 'The test failed' }); } setBusy(false); };
  return (
    <div className="card col">
      <div><h2>Language model</h2><p className="muted" style={{ margin: 0 }}>The assistant needs a model to turn questions into queries and views. Everything else in samplestead works without one.</p></div>
      {d.from_environment && <div className="notice">A model is set through environment variables ({d.effective.provider}, {d.effective.model || 'default model'}). Saving a choice here takes over from them.</div>}
      <div className="form-grid">
        <Field label="Provider" wide>
          <select value={f.provider} onChange={(e) => setF({ ...f, provider: e.target.value, base_url: e.target.value === 'openai_compatible' && !f.base_url ? d.defaults.ollama_base_url : e.target.value === 'anthropic' ? '' : f.base_url, model: '' })}>
            <option value="none">None</option>
            <option value="anthropic">Anthropic API</option>
            <option value="openai_compatible">A model on your own machine or network (Ollama, LM Studio, vLLM, or any OpenAI-compatible server)</option>
          </select>
        </Field>
        {f.provider === 'anthropic' && <>
          <Field label="API key" hint={d.has_api_key ? 'A key is saved. Leave empty to keep it.' : 'From console.anthropic.com. Stored in this lab\'s database file and never shown again.'}><input type="password" autoComplete="off" value={f.api_key} placeholder={d.has_api_key ? 'saved' : 'sk-ant-...'} onChange={(e) => setF({ ...f, api_key: e.target.value })} /></Field>
          <Field label="Model" hint={`Empty uses ${d.defaults.anthropic_model}`}><input value={f.model} placeholder={d.defaults.anthropic_model} onChange={(e) => setF({ ...f, model: e.target.value })} /></Field>
          <Field label="Effort" hint="Higher thinks longer and costs more"><select value={f.effort} onChange={(e) => setF({ ...f, effort: e.target.value })}><option value="">Model default</option>{['low', 'medium', 'high', 'xhigh', 'max'].map((x) => <option key={x}>{x}</option>)}</select></Field>
        </>}
        {f.provider === 'openai_compatible' && <>
          <Field label="Server address" hint="Ollama's default is filled in"><input value={f.base_url} onChange={(e) => setF({ ...f, base_url: e.target.value })} /></Field>
          <Field label="Model name *" hint="As the server lists it, for example qwen3:14b. It must support tool calling."><input value={f.model} onChange={(e) => setF({ ...f, model: e.target.value })} /></Field>
          <Field label="API key" hint="Only if the server asks for one"><input type="password" autoComplete="off" value={f.api_key} placeholder={d.has_api_key ? 'saved' : ''} onChange={(e) => setF({ ...f, api_key: e.target.value })} /></Field>
        </>}
      </div>
      {f.provider === 'anthropic' && <div className="notice">With this choice, your questions and the query results the assistant reads are sent to Anthropic's API. Choose a model on your own machine if the data must not leave the building.</div>}
      {f.provider === 'openai_compatible' && <div className="notice">Questions and query results go only to the address above. Small local models make more mistakes with queries than large hosted ones. The app still checks every view and computes every fit itself.</div>}
      <div className="row"><button className="primary" onClick={() => void save()}>Save</button><button disabled={busy || d.effective.provider === 'none'} onClick={() => void run()}>{busy ? 'Testing' : 'Test the connection'}</button>{d.has_api_key && <button className="ghost" onClick={async () => { const r = await attempt(() => api.put('/settings/llm', { clear_api_key: true }), 'Key removed'); if (r) { cfg.set(r); refresh(); } }}>Remove the saved key</button>}</div>
      {test && <div className={`notice ${test.ok ? 'success' : 'error'}`}>{test.text}</div>}
    </div>
  );
}

function People() {
  const { me } = useSession();
  const users = useLoad<any[]>(() => api.get('/users'), []);
  const [form, setForm] = useState<any | null>(null);
  if (!users.data) return <Loading what={users} />;
  const save = async () => { if (await attempt(() => api.post('/users', form), 'Account created')) { setForm(null); users.reload(); } };
  const patch = async (id: number, body: unknown, msg: string) => { await attempt(() => api.patch(`/users/${id}`, body), msg); users.reload(); };
  return (
    <div className="card flush">
      <div className="card-head"><h2 className="grow">People</h2><button className="primary sm" onClick={() => setForm({ username: '', display_name: '', password: '', role: 'member' })}>Add a person</button></div>
      <div className="table-wrap"><table>
        <thead><tr><th>Name</th><th>Username</th><th>Role</th><th>Status</th><th /></tr></thead>
        <tbody>{users.data.map((u) => (
          <tr key={u.id}><td><b>{u.display_name}</b></td><td className="mono">{u.username}</td>
            <td><select aria-label={`Role of ${u.display_name}`} value={u.role} disabled={u.id === me.id} onChange={(e) => void patch(u.id, { role: e.target.value }, 'Role changed')}><option value="member">member</option><option value="admin">admin</option></select></td>
            <td>{u.active ? 'active' : <span className="muted">deactivated</span>}</td>
            <td className="right nowrap">
              <button className="sm ghost" onClick={() => { const p = window.prompt(`New password for ${u.display_name} (at least 8 characters). They will be signed out everywhere.`); if (p) void patch(u.id, u.id === me.id ? { password: p, current_password: window.prompt('Your current password') ?? '' } : { password: p }, 'Password changed'); }}>Set password</button>
              {u.id !== me.id && <button className="sm ghost" onClick={() => void patch(u.id, { active: !u.active }, u.active ? 'Deactivated' : 'Reactivated')}>{u.active ? 'Deactivate' : 'Reactivate'}</button>}
            </td></tr>
        ))}</tbody>
      </table></div>
      <div className="pager">Members can do everything except manage people, sample types, the language model and full exports. Accounts are deactivated, never deleted, so the history keeps its names.</div>
      {form && (
        <Modal title="Add a person" onClose={() => setForm(null)} footer={<><button onClick={() => setForm(null)}>Cancel</button><button className="primary" onClick={() => void save()}>Create account</button></>}>
          <div className="form-grid">
            <Field label="Name"><input value={form.display_name} onChange={(e) => setForm({ ...form, display_name: e.target.value })} /></Field>
            <Field label="Username"><input value={form.username} onChange={(e) => setForm({ ...form, username: e.target.value })} /></Field>
            <Field label="First password" hint="At least 8 characters"><input type="password" autoComplete="new-password" value={form.password} onChange={(e) => setForm({ ...form, password: e.target.value })} /></Field>
            <Field label="Role"><select value={form.role} onChange={(e) => setForm({ ...form, role: e.target.value })}><option value="member">member</option><option value="admin">admin</option></select></Field>
          </div>
        </Modal>
      )}
    </div>
  );
}

const RULES = [
  ['require_change_control', 'A protocol changes only through a change request that another admin has approved'],
  ['require_training', 'An entry that follows a protocol is written, locked and reviewed only by people with current training on it'],
  ['require_equipment_in_calibration', 'An entry names only equipment whose calibration is not overdue'],
] as const;
function Security() {
  const cfg = useLoad<{ session_idle_minutes: number; require_approved_protocols: boolean } & Record<(typeof RULES)[number][0], boolean>>(() => api.get('/settings/security'), []);
  const [rules, setRules] = useState<Record<string, boolean>>({});
  const [idle, setIdle] = useState('');
  const [approved, setApproved] = useState(false);
  useEffect(() => { if (cfg.data) { setIdle(String(cfg.data.session_idle_minutes)); setApproved(cfg.data.require_approved_protocols); setRules(Object.fromEntries(RULES.map(([k]) => [k, cfg.data![k]]))); } }, [cfg.data]);
  if (!cfg.data) return <Loading what={cfg} />;
  return (
    <div className="card col">
      <div><h2>Sign-in and approvals</h2><p className="muted" style={{ margin: 0 }}>Sign-ins, sign-outs and refused passwords are written to the history. Eight wrong passwords in ten minutes pause sign-in for that account.</p></div>
      <div className="form-grid">
        <Field label="Sign out after minutes without activity" hint="0 keeps people signed in for 30 days"><input type="number" min={0} max={43200} step={1} value={idle} onChange={(e) => setIdle(e.target.value)} /></Field>
      </div>
      <label className="row"><input type="checkbox" checked={approved} onChange={(e) => setApproved(e.target.checked)} /><span>An entry can only follow a protocol version that an admin has approved</span></label>
      {RULES.map(([k, label]) => <label key={k} className="row"><input type="checkbox" checked={!!rules[k]} onChange={(e) => setRules({ ...rules, [k]: e.target.checked })} /><span>{label}</span></label>)}
      <div><button disabled={idle === String(cfg.data.session_idle_minutes) && approved === cfg.data.require_approved_protocols && RULES.every(([k]) => !!rules[k] === cfg.data![k])} onClick={async () => { const r = await attempt(() => api.put('/settings/security', { session_idle_minutes: Number(idle), require_approved_protocols: approved, ...rules }), 'Saved'); if (r) cfg.set(r); }}>Save</button></div>
    </div>
  );
}

function Anchoring() {
  const cfg = useLoad<{ opentimestamps_url: string; rfc3161_url: string }>(() => api.get('/settings/anchoring'), []);
  const [ots, setOts] = useState('');
  const [tsa, setTsa] = useState('');
  useEffect(() => { if (cfg.data) { setOts(cfg.data.opentimestamps_url); setTsa(cfg.data.rfc3161_url); } }, [cfg.data]);
  if (!cfg.data) return <Loading what={cfg} />;
  return (
    <div className="card col">
      <div><h2>Anchoring the history</h2><p className="muted" style={{ margin: 0 }}>Once a day, the fingerprint of the newest history entry is sent to a timestamping service, and the proof that comes back is stored. A history that was rewritten later cannot match a proof made earlier. Only the fingerprint leaves this server, never a record. Both are off while the fields are empty.</p></div>
      <div className="form-grid">
        <Field label="OpenTimestamps calendar (Bitcoin)" hint="For example https://a.pool.opentimestamps.org"><input type="url" value={ots} placeholder="Off" onChange={(e) => setOts(e.target.value)} /></Field>
        <Field label="RFC 3161 timestamp authority" hint="The address your organisation's timestamp authority gives for requests"><input type="url" value={tsa} placeholder="Off" onChange={(e) => setTsa(e.target.value)} /></Field>
      </div>
      <div><button disabled={ots === cfg.data.opentimestamps_url && tsa === cfg.data.rfc3161_url} onClick={async () => { const r = await attempt(() => api.put('/settings/anchoring', { opentimestamps_url: ots.trim(), rfc3161_url: tsa.trim() }), 'Saved'); if (r) cfg.set(r); }}>Save</button></div>
    </div>
  );
}

function SingleSignOn() {
  const { refresh } = useSession();
  const cfg = useLoad<any>(() => api.get('/settings/sso'), []);
  const [f, setF] = useState<any>(null);
  const [test, setTest] = useState<{ ok: boolean; text: string } | null>(null);
  useEffect(() => { if (cfg.data) setF({ enabled: cfg.data.enabled, issuer: cfg.data.issuer, client_id: cfg.data.client_id, client_secret: '', label: cfg.data.label, auto_create: cfg.data.auto_create, allowed_domains: cfg.data.allowed_domains.join(', '), public_url: cfg.data.public_url }); }, [cfg.data]);
  if (!cfg.data || !f) return <Loading what={cfg} />;
  const d = cfg.data;
  const locked = d.from_environment;
  const save = async () => { const r = await attempt(() => api.put('/settings/sso', { ...f, allowed_domains: f.allowed_domains.split(/[\s,]+/).filter(Boolean) }), 'Saved'); if (r) { cfg.set(r); setTest(null); refresh(); } };
  const run = async () => { setTest(null); try { const r = await api.post('/settings/sso/test'); setTest({ ok: true, text: `The sign-in service answered. People will be sent to ${r.authorization_endpoint}` }); } catch (e) { setTest({ ok: false, text: e instanceof Error ? e.message : 'The test failed' }); } };
  return (
    <div className="card col">
      <div><h2>Single sign-on</h2><p className="muted" style={{ margin: 0 }}>Let people sign in with the account they already have at your organisation, through OpenID Connect. It is off until you switch it on. Passwords keep working next to it, and a password is still asked for when someone signs a record.</p></div>
      {locked && <div className="notice">Single sign-on is set through <span className="mono">SAMPLESTEAD_OIDC_*</span> in the environment of the server, so it is changed there.</div>}
      <label className="row"><input type="checkbox" disabled={locked} checked={f.enabled} onChange={(e) => setF({ ...f, enabled: e.target.checked })} /><span>Show a single sign-on button on the sign-in page</span></label>
      <div className="form-grid">
        <Field label="Issuer" hint="The address of the sign-in service, for example https://login.example.org/realms/lab"><input type="url" disabled={locked} value={f.issuer} onChange={(e) => setF({ ...f, issuer: e.target.value })} /></Field>
        <Field label="Client id"><input disabled={locked} value={f.client_id} onChange={(e) => setF({ ...f, client_id: e.target.value })} /></Field>
        <Field label="Client secret" hint={d.has_client_secret ? 'A secret is saved. Leave empty to keep it' : 'Leave empty for a public client'}><input type="password" autoComplete="off" disabled={locked} value={f.client_secret} onChange={(e) => setF({ ...f, client_secret: e.target.value })} /></Field>
        <Field label="Words on the button" hint="Shown after the words Sign in with"><input disabled={locked} maxLength={40} value={f.label} onChange={(e) => setF({ ...f, label: e.target.value })} /></Field>
        <Field label="Address of this server" hint="As people type it, for example https://lab.example.org. Needed behind a proxy"><input type="url" disabled={locked} value={f.public_url} onChange={(e) => setF({ ...f, public_url: e.target.value })} /></Field>
        <Field label="Allowed email domains" hint="Separated by commas. Empty: usernames must match exactly"><input disabled={locked} value={f.allowed_domains} onChange={(e) => setF({ ...f, allowed_domains: e.target.value })} /></Field>
      </div>
      <label className="row"><input type="checkbox" disabled={locked} checked={f.auto_create} onChange={(e) => setF({ ...f, auto_create: e.target.checked })} /><span>Create a member account the first time someone new signs in</span></label>
      <div className="small">Register this address with the sign-in service as the redirect address: <span className="mono">{d.redirect_uri}</span></div>
      {test && <div className={`notice ${test.ok ? '' : 'error'}`} role="status">{test.text}</div>}
      <div className="row"><button disabled={locked} onClick={() => void save()}>Save</button><button className="ghost" disabled={!d.issuer} onClick={() => void run()}>Test the connection</button></div>
      <div className="muted small">Without the last box ticked, only people who already have an account under People can come in: the username there must equal the username at the sign-in service.</div>
    </div>
  );
}

function Backups() {
  const b = useLoad<{ dir: string; backups: { file: string; size: number; at: string }[] }>(() => api.get('/backups'), []);
  return (
    <div className="card col">
      <div><h2>Automatic backups</h2><p className="muted" style={{ margin: 0 }}>While the server runs it writes one copy of the database a day and keeps the newest 14. They sit next to the data, so copy that folder to another disk or a synced drive to be safe against a lost computer.</p></div>
      {b.data && <div className="small">Folder: <span className="mono">{b.data.dir}</span></div>}
      {b.data?.backups.length === 0 && <div className="muted">No backup has been written yet. The first one is made a few seconds after the server starts.</div>}
      {b.data && b.data.backups.length > 0 && (
        <div className="table-wrap"><table>
          <thead><tr><th>File</th><th>Written</th><th className="num">Size</th></tr></thead>
          <tbody>{b.data.backups.map((x) => <tr key={x.file}><td className="mono">{x.file}</td><td>{x.at.slice(0, 16).replace('T', ' ')} UTC</td><td className="num">{x.size > 1e6 ? `${(x.size / 1e6).toFixed(1)} MB` : `${Math.round(x.size / 1000)} kB`}</td></tr>)}</tbody>
        </table></div>
      )}
      <div><button onClick={async () => { if (await attempt(() => api.post('/backups'), 'Backup written')) b.reload(); }}>Back up now</button></div>
      <div className="muted small">These copies hold the database alone. A full backup also holds the attached files and the timestamp proofs, in one archive that is checked after it is written: run <span className="mono">samplestead backup --full</span> on the server, or download one below. <span className="mono">samplestead restore FILE</span> brings a full backup back and checks the history before and after.</div>
    </div>
  );
}

function Data() {
  return (
    <div className="card col">
      <div><h2>Your data, out</h2><p className="muted" style={{ margin: 0 }}>Nothing is locked in. All of these contain every record. Attachments are included in the .eln archive and sit as plain files in the data folder.</p></div>
      <div className="row">
        <a className="btn" href="/api/export/backup.tar">Full backup (.tar)</a>
        <a className="btn" href="/api/export/backup.db">Database backup (.db)</a>
        <a className="btn" href="/api/export/all.crate.zip">Open formats (RO-Crate .zip)</a>
        <a className="btn" href="/api/export/all.eln">ELN archive (.eln)</a>
        <a className="btn" href="/api/export/all.json">Everything as JSON</a>
        <a className="btn" href="/api/export/samples.xlsx?limit=1000">Samples as Excel</a>
      </div>
      <div className="muted small">The full backup is what <span className="mono">samplestead restore</span> takes: the database, the attached files and the timestamp proofs, with a fingerprint of each. The open-formats export is for reading the data without samplestead: every table as CSV, entries and protocols as Markdown, the attached files, and an RO-Crate description of all of it. The .eln file is a zipped RO-Crate in the exchange format of the ELN Consortium. Importing it into other notebooks has not been tested yet.</div>
    </div>
  );
}

function Account() {
  const { me, refresh } = useSession();
  const [f, setF] = useState({ current_password: '', password: '' });
  const first = me.has_password === false;
  return (
    <div className="card col">
      <h2>Your account</h2>
      {first && <p className="muted" style={{ margin: 0 }}>You sign in through single sign-on, so this account has no password yet. Set one to be able to sign records: locking an entry, reviewing and approving all ask for it. It can be set in the ten minutes after you signed in.</p>}
      <div className="form-grid">
        {!first && <Field label="Current password"><input type="password" autoComplete="current-password" value={f.current_password} onChange={(e) => setF({ ...f, current_password: e.target.value })} /></Field>}
        <Field label={first ? 'Password for signing' : 'New password'} hint="At least 8 characters"><input type="password" autoComplete="new-password" value={f.password} onChange={(e) => setF({ ...f, password: e.target.value })} /></Field>
      </div>
      <div><button disabled={f.password.length < 8} onClick={async () => { if (await attempt(() => api.patch(`/users/${me.id}`, f))) { toast(first ? 'Password set' : 'Password changed. Other devices were signed out'); setF({ current_password: '', password: '' }); refresh(); } }}>{first ? 'Set password' : 'Change password'}</button></div>
    </div>
  );
}

export function SettingsPage() {
  const { me } = useSession();
  const admin = me.role === 'admin';
  const [tab, setTab] = useState<'model' | 'people' | 'data' | 'account'>(admin ? 'model' : 'account');
  return (
    <Page title="Settings">
      <Tabs value={tab} onChange={setTab} options={admin ? [['model', 'Language model'], ['people', 'People'], ['data', 'Export and backup'], ['account', 'Your account']] : [['account', 'Your account']]} />
      {tab === 'model' && admin && <Model />}
      {tab === 'people' && admin && <div className="col"><People /><Security /><SingleSignOn /><Anchoring /></div>}
      {tab === 'data' && admin && <div className="col"><Backups /><Data /></div>}
      {tab === 'account' && <Account />}
    </Page>
  );
}
