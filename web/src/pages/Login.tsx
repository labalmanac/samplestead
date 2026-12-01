import { FormEvent, useState } from 'react';
import { api } from '../api';
import { Wordmark } from '../brand/icons';
import { Field } from '../ui';

/** Why a single sign-on did not end in a session. The server keeps the detail in its log and in the history. */
const SSO_ERRORS: Record<string, string> = {
  no_account: 'There is no account for you in this lab yet. Ask an admin to add you with the username you have at the sign-in service.',
  inactive: 'Your account in this lab is deactivated. Ask an admin.',
  denied: 'The sign-in service confirmed who you are, and this lab does not accept that identity. Ask an admin.',
  state: 'The sign-in took too long or did not start in this browser. Try again.',
  token: 'The answer of the sign-in service could not be verified. Try again, and tell an admin if it keeps happening.',
  provider: 'The sign-in service could not be reached or refused. Try again, and tell an admin if it keeps happening.',
  not_enabled: 'Single sign-on is not switched on.',
};
function ssoError(): string | null {
  const code = new URLSearchParams(window.location.search).get('sso_error');
  if (!code) return null;
  window.history.replaceState(null, '', window.location.pathname + window.location.hash);
  return SSO_ERRORS[code] ?? SSO_ERRORS.provider!;
}

export function LoginPage({ setup, sso, onDone }: { setup: boolean; sso: { label: string } | null; onDone: () => void }) {
  const [f, setF] = useState({ username: '', display_name: '', password: '' });
  const [err, setErr] = useState<string | null>(ssoError);
  const [busy, setBusy] = useState(false);
  const run = async (fn: () => Promise<unknown>) => { setBusy(true); setErr(null); try { await fn(); onDone(); } catch (e) { setErr(e instanceof Error ? e.message : 'That did not work'); } finally { setBusy(false); } };
  const submit = (e: FormEvent) => { e.preventDefault(); void run(() => api.post(setup ? '/setup' : '/login', f)); };
  return (
    <div className="center-page">
      <div className="login col">
        <h1 className="brand"><Wordmark /></h1>
        <p className="tagline">The lab notebook where every sample has a place.</p>
        <form className="card col" onSubmit={submit}>
          <div>
            <h2>{setup ? 'Set up your lab' : 'Sign in'}</h2>
            {setup && <p className="muted">Create the first account. It becomes the lab admin. Everything stays in one file on this computer.</p>}
          </div>
          <Field label="Username"><input autoFocus autoComplete="username" value={f.username} onChange={(e) => setF({ ...f, username: e.target.value })} required /></Field>
          {setup && <Field label="Your name"><input autoComplete="name" value={f.display_name} onChange={(e) => setF({ ...f, display_name: e.target.value })} required /></Field>}
          <Field label="Password" hint={setup ? 'At least 8 characters' : undefined}><input type="password" autoComplete={setup ? 'new-password' : 'current-password'} value={f.password} onChange={(e) => setF({ ...f, password: e.target.value })} required minLength={setup ? 8 : 1} /></Field>
          {err && <div className="notice error" role="alert">{err}</div>}
          <button className="primary" disabled={busy} style={{ justifyContent: 'center' }}>{setup ? 'Create the lab' : 'Sign in'}</button>
        </form>
        {!setup && sso && <a className="btn" href="/api/auth/oidc/login" style={{ justifyContent: 'center' }}>Sign in with {sso.label}</a>}
        {setup && (
          <div className="card col">
            <div><h2>Try it with a demo lab</h2><p className="muted" style={{ margin: 0 }}>Load a demo lab with cell lines, plasmids, reagents, notebook entries and a dose-response plate. You can explore every page with it.</p></div>
            <button disabled={busy} onClick={() => void run(() => api.post('/setup', { demo: true }))} style={{ justifyContent: 'center' }}>Open the demo lab</button>
          </div>
        )}
      </div>
    </div>
  );
}
