import crypto from 'node:crypto';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { afterAll, afterEach, beforeAll, beforeEach, describe, expect, it } from 'vitest';
import { createApp } from '../src/server/api.js';
import { DB, openDb } from '../src/server/db.js';
import { loadOidc, resetOidcState } from '../src/server/oidc.js';
import { QueryRunner } from '../src/server/queryrunner.js';
import { FakeIdp, authorize, fakeIdp } from './fake-idp.js';

const CLIENT = 'samplestead-lab', PW = 'correct horse';
let db: DB, runner: QueryRunner, dataDir: string, app: ReturnType<typeof createApp>, idp: FakeIdp;
/** one cookie jar per "browser" */
let jar: Record<string, string> = {};
const adminJar: Record<string, string> = {};

async function req(method: string, url: string, body?: unknown, cookies = jar) {
  const headers: Record<string, string> = { host: 'lab.test', ...(method !== 'GET' ? { 'x-samplestead': '1', origin: 'http://lab.test' } : {}) };
  if (Object.keys(cookies).length) headers.cookie = Object.entries(cookies).map(([k, v]) => `${k}=${v}`).join('; ');
  if (body !== undefined) headers['content-type'] = 'application/json';
  const res = await app.request(`http://lab.test/api${url}`, { method, headers, body: body === undefined ? undefined : JSON.stringify(body) });
  for (const c of res.headers.getSetCookie()) {
    const [pair] = c.split(';');
    const [k, v] = pair!.split('=') as [string, string];
    if (/Max-Age=0/i.test(c) || !v) delete cookies[k]; else cookies[k] = v;
  }
  const text = await res.text();
  let data: any = text;
  try { data = JSON.parse(text); } catch { /* not JSON */ }
  return { status: res.status, res, data, location: res.headers.get('location') };
}
const audits = (action: string) => db.prepare(`SELECT * FROM audit WHERE action = ? ORDER BY id`).all(action) as Record<string, any>[];
/** the whole round trip a browser makes; returns where it ends up */
async function signIn(cookies = jar, bend?: (step: { code: string; state: string }) => { code?: string; state?: string; extra?: string }) {
  const start = await req('GET', '/auth/oidc/login', undefined, cookies);
  if (start.status !== 302 || !start.location!.startsWith(idp.issuer)) return start;
  const back = authorize(idp, start.location!);
  const b = { ...back, ...(bend ? bend(back) : {}) } as { code: string; state: string; extra?: string };
  return req('GET', `/auth/oidc/callback?code=${b.code}&state=${b.state}${b.extra ?? ''}`, undefined, cookies);
}

beforeAll(async () => {
  dataDir = fs.mkdtempSync(path.join(os.tmpdir(), 'samplestead-sso-'));
  db = openDb(path.join(dataDir, 'lab.db'));
  runner = new QueryRunner(path.join(dataDir, 'lab.db'));
  idp = fakeIdp(CLIENT);
  app = createApp({ db, dataDir, runner, llmOverride: null, ssoFetch: idp.fetch });
  await req('POST', '/setup', { username: 'ada', display_name: 'Ada Admin', password: PW }, adminJar);
  await req('POST', '/users', { username: 'mel', display_name: 'Mel Member', password: 'mels password', role: 'member' }, adminJar);
});
afterAll(async () => { await runner.close(); db.close(); fs.rmSync(dataDir, { recursive: true, force: true }); });
beforeEach(() => { jar = {}; idp.tamper = {}; idp.down = false; idp.person = { sub: 'sub-mel', preferred_username: 'mel', name: 'Mel Member', email: 'mel@example.org', email_verified: true }; });

const configure = (patch: Record<string, unknown> = {}) => req('PUT', '/settings/sso', { enabled: true, issuer: idp.issuer, client_id: CLIENT, client_secret: 's3cret-value', label: 'Example University', ...patch }, adminJar);

describe('single sign-on is off until an admin sets it up', () => {
  it('offers nothing and starts nothing by default', async () => {
    expect((await req('GET', '/state')).data.sso).toBeNull();
    expect((await req('GET', '/auth/oidc/login')).status).toBe(404);
    const cb = await req('GET', '/auth/oidc/callback?code=x&state=y');
    expect(cb.location).toBe('/?sso_error=not_enabled');
    expect(jar.samplestead_session).toBeUndefined();
    expect(idp.calls).toEqual([]);
  });

  it('keeps the settings to admins, checks them, and never hands the secret back', async () => {
    await req('POST', '/login', { username: 'mel', password: 'mels password' });
    expect((await req('GET', '/settings/sso')).status).toBe(403);
    expect((await req('PUT', '/settings/sso', { enabled: true })).status).toBe(403);
    expect((await configure({ issuer: 'http://login.example.org' })).data.error).toMatch(/https/);
    expect((await configure({ issuer: '', client_id: '' })).data.error).toMatch(/issuer and a client id/);
    expect((await configure({ scopes: 'profile' })).data.error).toMatch(/openid/);
    expect((await configure({ allowed_domains: ['not a domain'] })).status).toBe(400);
    const saved = await configure();
    expect(saved.status).toBe(200);
    expect(saved.data).toMatchObject({ enabled: true, has_client_secret: true, label: 'Example University', redirect_uri: 'http://lab.test/api/auth/oidc/callback', from_environment: false });
    expect(JSON.stringify(saved.data)).not.toContain('s3cret-value');
    expect(JSON.stringify(db.prepare(`SELECT before, after FROM audit WHERE entity = 'settings'`).all())).not.toContain('s3cret-value');
    expect((await req('POST', '/settings/sso/test', {}, adminJar)).data).toMatchObject({ ok: true, authorization_endpoint: `${idp.issuer}/auth` });
    expect((await req('GET', '/state', undefined, {})).data.sso).toEqual({ label: 'Example University' });
  });
});

describe('a sign-in through the identity provider', () => {
  beforeAll(async () => { await configure(); });

  it('sends the browser away with a state, a nonce and a PKCE challenge, and brings it back signed in', async () => {
    const start = await req('GET', '/auth/oidc/login');
    const q = new URL(start.location!).searchParams;
    expect(start.location).toMatch(new RegExp(`^${idp.issuer}/auth\\?`));
    expect(Object.fromEntries(q)).toMatchObject({ response_type: 'code', client_id: CLIENT, redirect_uri: 'http://lab.test/api/auth/oidc/callback', scope: 'openid profile email', code_challenge_method: 'S256' });
    expect(q.get('state')!.length).toBeGreaterThan(30);
    expect(q.get('nonce')!.length).toBeGreaterThan(30);
    expect(jar.samplestead_sso).toBe(q.get('state'));
    const { code, state } = authorize(idp, start.location!);
    const back = await req('GET', `/auth/oidc/callback?code=${code}&state=${state}`);
    expect(back.status).toBe(302);
    expect(back.location).toBe('/');
    expect(jar.samplestead_sso).toBeUndefined();
    const tr = idp.lastTokenRequest!;
    // the verifier that goes to the token endpoint is the one the challenge was made from
    expect(crypto.createHash('sha256').update(tr.form.get('code_verifier')!).digest('base64url')).toBe(q.get('code_challenge'));
    expect(tr.headers.authorization).toBe(`Basic ${Buffer.from(`${CLIENT}:s3cret-value`).toString('base64')}`);
    expect(tr.form.get('client_secret')).toBeNull();
    const st = (await req('GET', '/state')).data;
    expect(st.user).toMatchObject({ username: 'mel', has_password: true });
    const linked = db.prepare('SELECT * FROM auth_identity').all() as Record<string, any>[];
    expect(linked).toHaveLength(1);
    expect(linked[0]).toMatchObject({ issuer: idp.issuer, subject: 'sub-mel', email: 'mel@example.org' });
    expect(JSON.parse(audits('sign_in').at(-1)!.after)).toEqual({ method: 'sso', issuer: idp.issuer });
    expect(audits('link_identity')).toHaveLength(1);
  });

  it('knows the person again by the identity, also after the name at the provider changed', async () => {
    idp.person = { ...idp.person, preferred_username: 'melanie' };
    expect((await signIn()).location).toBe('/');
    expect((await req('GET', '/state')).data.user.username).toBe('mel');
    expect(db.prepare('SELECT count(*) n FROM auth_identity').get()).toEqual({ n: 1 });
  });

  it('turns away someone the lab does not know, and writes that down', async () => {
    idp.person = { sub: 'sub-zed', preferred_username: 'zed', name: 'Zed' };
    const before = audits('sign_in_failed').length;
    expect((await signIn()).location).toBe('/?sso_error=no_account');
    expect(jar.samplestead_session).toBeUndefined();
    const row = audits('sign_in_failed').at(-1)!;
    expect(audits('sign_in_failed')).toHaveLength(before + 1);
    expect(JSON.parse(row.after)).toMatchObject({ method: 'sso' });
    expect(db.prepare(`SELECT count(*) n FROM auth_user WHERE username = 'zed'`).get()).toEqual({ n: 0 });
  });

  it('does not let a second identity take an account that is already tied to one', async () => {
    idp.person = { sub: 'sub-impostor', preferred_username: 'mel' };
    expect((await signIn()).location).toBe('/?sso_error=denied');
    expect(jar.samplestead_session).toBeUndefined();
  });

  it('refuses a deactivated account', async () => {
    const mel = db.prepare(`SELECT id FROM auth_user WHERE username = 'mel'`).get() as { id: number };
    await req('PATCH', `/users/${mel.id}`, { active: false }, adminJar);
    expect((await signIn()).location).toBe('/?sso_error=inactive');
    await req('PATCH', `/users/${mel.id}`, { active: true }, adminJar);
    expect((await signIn()).location).toBe('/');
  });

  const refused: [string, () => void][] = [
    ['signed by another key', () => { idp.tamper.signWith = crypto.generateKeyPairSync('rsa', { modulusLength: 2048 }).privateKey; }],
    ['not signed at all', () => { idp.tamper.header = { alg: 'none' }; }],
    ['signed with the public key as a shared secret', () => { idp.tamper.header = { alg: 'HS256' }; idp.tamper.hmacWithPublicKey = true; }],
    ['changed after it was signed', () => { idp.tamper.token = (t) => { const [h, p, s] = t.split('.') as [string, string, string]; const c = JSON.parse(Buffer.from(p, 'base64url').toString()); c.preferred_username = 'ada'; c.sub = 'sub-ada'; return `${h}.${Buffer.from(JSON.stringify(c)).toString('base64url')}.${s}`; }; }],
    ['issued by another issuer', () => { idp.tamper.claims = (c) => ({ ...c, iss: 'https://evil.example' }); }],
    ['issued for another application', () => { idp.tamper.claims = (c) => ({ ...c, aud: 'some-other-app' }); }],
    ['issued for several applications without naming this one', () => { idp.tamper.claims = (c) => ({ ...c, aud: [CLIENT, 'other'], azp: 'other' }); }],
    ['expired', () => { idp.tamper.claims = (c) => ({ ...c, exp: Math.floor(Date.now() / 1000) - 3600 }); }],
    ['carrying another nonce', () => { idp.tamper.claims = (c) => ({ ...c, nonce: 'someone-elses' }); }],
    ['without a subject', () => { idp.tamper.claims = (c) => ({ ...c, sub: '' }); }],
  ];
  for (const [what, bend] of refused) {
    it(`refuses an ID token that is ${what}`, async () => {
      bend();
      expect((await signIn()).location).toBe('/?sso_error=token');
      expect(jar.samplestead_session).toBeUndefined();
      expect(JSON.parse(audits('sign_in_failed').at(-1)!.after).why).toMatch(/ID token was refused/);
    });
  }

  it('refuses a callback that did not start in this browser, and uses a state only once', async () => {
    const start = await req('GET', '/auth/oidc/login');
    const { code, state } = authorize(idp, start.location!);
    // another browser, without the cookie
    const other: Record<string, string> = {};
    expect((await req('GET', `/auth/oidc/callback?code=${code}&state=${state}`, undefined, other)).location).toBe('/?sso_error=state');
    expect(other.samplestead_session).toBeUndefined();
    // the first try used the state up, so the right browser is refused too
    expect((await req('GET', `/auth/oidc/callback?code=${code}&state=${state}`)).location).toBe('/?sso_error=state');
    expect((await signIn(jar, () => ({ state: 'made-up' }))).location).toBe('/?sso_error=state');
    expect(jar.samplestead_session).toBeUndefined();
  });

  it('reports a refusal or an outage of the provider without a session', async () => {
    expect((await signIn(jar, () => ({ extra: '&error=access_denied&error_description=nope' }))).location).toBe('/?sso_error=provider');
    expect((await signIn(jar, () => ({ code: 'not-a-code' }))).location).toBe('/?sso_error=token');
    resetOidcState();
    idp.down = true;
    expect((await req('GET', '/auth/oidc/login')).location).toBe('/?sso_error=provider');
    expect(jar.samplestead_session).toBeUndefined();
  });
});

describe('accounts made by single sign-on', () => {
  it('creates a member without a password only when that is switched on, and only inside the allowed domains', async () => {
    await configure({ auto_create: true, allowed_domains: 'example.org, uni.example' });
    idp.person = { sub: 'sub-out', preferred_username: 'outsider', email: 'outsider@elsewhere.net', email_verified: true };
    expect((await signIn()).location).toBe('/?sso_error=denied');
    idp.person = { sub: 'sub-unv', preferred_username: 'unverified', email: 'u@example.org', email_verified: false };
    expect((await signIn()).location).toBe('/?sso_error=denied');
    idp.person = { sub: 'sub-noor', email: 'Noor.Khan@uni.example', email_verified: true, name: 'Noor Khan' };
    expect((await signIn()).location).toBe('/');
    const me = (await req('GET', '/state')).data.user;
    expect(me).toMatchObject({ username: 'noor.khan', display_name: 'Noor Khan', role: 'member', has_password: false });
    expect((db.prepare('SELECT pw_hash FROM auth_user WHERE id = ?').get(me.id) as any).pw_hash).toBe('!');
    // no password opens this account
    expect((await req('POST', '/login', { username: 'noor.khan', password: '!' }, {})).status).toBe(401);
    expect((await req('POST', '/login', { username: 'noor.khan', password: '' }, {})).status).toBe(401);
    // a second person with the same name gets their own account
    idp.person = { sub: 'sub-noor-2', email: 'noor.khan@example.org', email_verified: true };
    const second: Record<string, string> = {};
    expect((await signIn(second)).location).toBe('/');
    expect((await req('GET', '/state', undefined, second)).data.user.username).toBe('noor.khan-2');
  });

  it('asks for a password before a record can be signed, and takes the first one right after a sign-in', async () => {
    idp.person = { sub: 'sub-noor', email: 'noor.khan@uni.example', email_verified: true };
    await signIn();
    const me = (await req('GET', '/state')).data.user;
    const entry = (await req('POST', '/entries', { title: 'Signed by an SSO person', body_md: 'x' })).data;
    const early = await req('POST', `/entries/${entry.id}/lock`, { password: 'whatever it is' });
    expect(early.status).toBe(409);
    expect(early.data.error).toMatch(/no password yet/);
    // an old session cannot set the first password
    db.prepare('UPDATE auth_session SET created_at = ? WHERE user_id = ?').run(new Date(Date.now() - 3600_000).toISOString(), me.id);
    expect((await req('PATCH', `/users/${me.id}`, { password: 'a signing password' })).status).toBe(403);
    jar = {};
    await signIn();
    expect((await req('PATCH', `/users/${me.id}`, { password: 'a signing password' })).status).toBe(200);
    expect((await req('GET', '/state')).data.user.has_password).toBe(true);
    expect((await req('POST', `/entries/${entry.id}/lock`, { password: 'a signing password' })).data.status).toBe('locked');
    // from now on a change needs the current password, like for anyone else
    expect((await req('PATCH', `/users/${me.id}`, { password: 'another password' })).status).toBe(400);
  });
});

describe('settings from the environment', () => {
  const keys = ['SAMPLESTEAD_OIDC_ISSUER', 'SAMPLESTEAD_OIDC_CLIENT_ID', 'SAMPLESTEAD_OIDC_CLIENT_SECRET', 'SAMPLESTEAD_OIDC_AUTO_CREATE', 'SAMPLESTEAD_OIDC_ALLOWED_DOMAINS', 'SAMPLESTEAD_PUBLIC_URL', 'SAMPLESTEAD_OIDC_LABEL'];
  afterEach(() => { for (const k of keys) delete process.env[k]; });
  it('switches single sign-on on when nothing is saved, and is then changed there', async () => {
    const d2 = fs.mkdtempSync(path.join(os.tmpdir(), 'samplestead-sso-env-'));
    const db2 = openDb(path.join(d2, 'lab.db'));
    try {
      expect(loadOidc(db2).enabled).toBe(false);
      Object.assign(process.env, { SAMPLESTEAD_OIDC_ISSUER: 'https://id.example.org/', SAMPLESTEAD_OIDC_CLIENT_ID: 'lab', SAMPLESTEAD_OIDC_AUTO_CREATE: 'true', SAMPLESTEAD_OIDC_ALLOWED_DOMAINS: 'Example.org,@uni.example', SAMPLESTEAD_PUBLIC_URL: 'https://lab.example.org/', SAMPLESTEAD_OIDC_LABEL: 'Uni' });
      expect(loadOidc(db2)).toMatchObject({ enabled: true, from_environment: true, issuer: 'https://id.example.org', client_id: 'lab', client_secret: '', auto_create: true, allowed_domains: ['example.org', 'uni.example'], public_url: 'https://lab.example.org', label: 'Uni' });
    } finally { db2.close(); fs.rmSync(d2, { recursive: true, force: true }); }
    // this lab has saved settings, so they win
    expect(loadOidc(db)).toMatchObject({ from_environment: false, issuer: idp.issuer });
  });
});
