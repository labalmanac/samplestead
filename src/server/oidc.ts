import crypto from 'node:crypto';
import { Ctx, audit } from './audit.js';
import { User, auditSession, createUser, getSetting, getUser, openSession, setSetting } from './auth.js';
import { AppError, DB, bad, get, now, run, tx } from './db.js';

/**
 * Single sign-on with OpenID Connect: the authorization code flow with PKCE, a state value bound to the browser,
 * a nonce bound to the ID token, and the ID token's signature checked against the provider's published keys.
 * It is off until an admin gives an issuer and a client id, in Settings or through the environment.
 *
 * Who a signed-in identity is in the lab:
 *   1. the account this identity (issuer and subject) was tied to at an earlier sign-in, or
 *   2. an existing account whose username equals the identity's `preferred_username`, or the part of a verified
 *      email address before the @ when the address is in one of the allowed domains, or
 *   3. a new member account, only when "create accounts on first sign-in" is switched on.
 * Anyone else is turned away, and the refusal is written to the audit log.
 */
export interface OidcSettings {
  enabled: boolean;
  issuer: string;
  client_id: string;
  client_secret: string;
  /** the words on the sign-in button */
  label: string;
  scopes: string;
  /** make a member account at the first sign-in of someone the lab does not know yet */
  auto_create: boolean;
  /** email domains whose verified addresses may be matched to usernames, and may get new accounts */
  allowed_domains: string[];
  /** the address people use to reach samplestead, for example https://lab.example.org. Empty: taken from the request */
  public_url: string;
}
export const DEFAULT_OIDC: OidcSettings = { enabled: false, issuer: '', client_id: '', client_secret: '', label: 'single sign-on', scopes: 'openid profile email', auto_create: false, allowed_domains: [], public_url: '' };
export const CALLBACK_PATH = '/api/auth/oidc/callback';

export type HttpFetch = (url: string, init?: { method?: string; headers?: Record<string, string>; body?: string; signal?: AbortSignal }) => Promise<{ ok: boolean; status: number; text(): Promise<string> }>;

const trimSlash = (s: string) => s.replace(/\/+$/, '');
const domains = (v: unknown): string[] => (Array.isArray(v) ? v : String(v ?? '').split(/[\s,]+/)).map((d) => String(d).trim().toLowerCase().replace(/^@/, '')).filter(Boolean);

/** Saved settings win. With nothing saved, SAMPLESTEAD_OIDC_* in the environment switches single sign-on on. */
export function loadOidc(db: DB): OidcSettings & { from_environment: boolean } {
  const saved = getSetting<Partial<OidcSettings>>(db, 'oidc', {});
  const env = process.env;
  if (!saved.issuer && env.SAMPLESTEAD_OIDC_ISSUER && env.SAMPLESTEAD_OIDC_CLIENT_ID) {
    return {
      ...DEFAULT_OIDC, enabled: true, issuer: trimSlash(env.SAMPLESTEAD_OIDC_ISSUER.trim()), client_id: env.SAMPLESTEAD_OIDC_CLIENT_ID.trim(),
      client_secret: env.SAMPLESTEAD_OIDC_CLIENT_SECRET ?? '', label: env.SAMPLESTEAD_OIDC_LABEL?.trim() || DEFAULT_OIDC.label,
      scopes: env.SAMPLESTEAD_OIDC_SCOPES?.trim() || DEFAULT_OIDC.scopes, auto_create: /^(1|true|yes|on)$/i.test(env.SAMPLESTEAD_OIDC_AUTO_CREATE ?? ''),
      allowed_domains: domains(env.SAMPLESTEAD_OIDC_ALLOWED_DOMAINS), public_url: trimSlash(env.SAMPLESTEAD_PUBLIC_URL?.trim() ?? ''), from_environment: true,
    };
  }
  const cfg = { ...DEFAULT_OIDC, ...saved, allowed_domains: domains(saved.allowed_domains) };
  return { ...cfg, public_url: cfg.public_url || trimSlash(env.SAMPLESTEAD_PUBLIC_URL?.trim() ?? ''), enabled: !!(cfg.enabled && cfg.issuer && cfg.client_id), from_environment: false };
}

const isLocalHost = (h: string) => h === 'localhost' || h === '127.0.0.1' || h === '[::1]' || h.endsWith('.localhost');
function checkUrl(value: string, what: string): string {
  let u: URL;
  try { u = new URL(value); } catch { throw bad(`${what} must be a full address that starts with https://`); }
  if (u.protocol !== 'https:' && !(u.protocol === 'http:' && isLocalHost(u.hostname))) throw bad(`${what} must start with https://. Plain http is only accepted for localhost`);
  if (u.username || u.password || u.hash) throw bad(`${what} must not hold a user name or a fragment`);
  return trimSlash(value);
}

export function saveOidc(ctx: Ctx, input: Partial<OidcSettings> & { clear_client_secret?: boolean }): OidcSettings {
  return tx(ctx.db, () => {
    const before = { ...DEFAULT_OIDC, ...getSetting<Partial<OidcSettings>>(ctx.db, 'oidc', {}) };
    const str = (v: unknown, fallback: string) => (v === undefined ? fallback : String(v).trim());
    const next: OidcSettings = {
      enabled: input.enabled === undefined ? before.enabled : input.enabled === true,
      issuer: str(input.issuer, before.issuer), client_id: str(input.client_id, before.client_id),
      client_secret: input.clear_client_secret ? '' : input.client_secret ? String(input.client_secret).trim() : before.client_secret,
      label: str(input.label, before.label).slice(0, 40) || DEFAULT_OIDC.label, scopes: str(input.scopes, before.scopes) || DEFAULT_OIDC.scopes,
      auto_create: input.auto_create === undefined ? before.auto_create : input.auto_create === true,
      allowed_domains: input.allowed_domains === undefined ? domains(before.allowed_domains) : domains(input.allowed_domains),
      public_url: str(input.public_url, before.public_url),
    };
    if (next.issuer) next.issuer = checkUrl(next.issuer, 'The issuer');
    if (next.public_url) next.public_url = checkUrl(next.public_url, 'The public address');
    if (!next.scopes.split(/\s+/).includes('openid')) throw bad('The scopes must include "openid"');
    if (next.allowed_domains.some((d) => !/^[a-z0-9.-]+\.[a-z]{2,}$/.test(d))) throw bad('Give email domains like example.org, separated by commas');
    if (next.enabled && (!next.issuer || !next.client_id)) throw bad('Single sign-on needs an issuer and a client id before it can be switched on');
    setSetting(ctx.db, 'oidc', next);
    // the client secret itself never goes into the audit log
    const shown = (s: OidcSettings) => ({ enabled: s.enabled, issuer: s.issuer, client_id: s.client_id, label: s.label, scopes: s.scopes, auto_create: s.auto_create, allowed_domains: s.allowed_domains, public_url: s.public_url, client_secret_set: !!s.client_secret });
    audit(ctx, 'update', 'settings', null, { sso: shown(before) }, { sso: shown(next) });
    discoveryCache.clear();
    jwksCache.clear();
    return next;
  });
}

/* ───────── the provider's published configuration and keys ───────── */
interface Discovery { issuer: string; authorization_endpoint: string; token_endpoint: string; jwks_uri: string; token_endpoint_auth_methods_supported?: string[] }
interface Jwk { kty: string; kid?: string; use?: string; alg?: string; [k: string]: unknown }
const TIMEOUT_MS = 15_000;
const discoveryCache = new Map<string, { at: number; doc: Discovery }>();
const jwksCache = new Map<string, { at: number; keys: Jwk[] }>();

export class SsoError extends Error {
  /** `code` is shown to the person as a short reason; `message` goes to the audit log and the server log */
  constructor(public code: 'not_enabled' | 'provider' | 'state' | 'token' | 'no_account' | 'inactive' | 'denied', message: string) { super(message); }
}

const defaultFetch: HttpFetch = (url, init) => fetch(url, { ...init, redirect: 'error' });
async function getJson<T>(f: HttpFetch, url: string, init?: Parameters<HttpFetch>[1]): Promise<T> {
  let res: Awaited<ReturnType<HttpFetch>>;
  try { res = await f(url, { ...init, headers: { accept: 'application/json', ...(init?.headers ?? {}) }, signal: AbortSignal.timeout(TIMEOUT_MS) }); } catch (e) { throw new SsoError('provider', `The sign-in service could not be reached at ${new URL(url).origin}: ${e instanceof Error ? e.message : e}`); }
  const text = await res.text();
  let data: unknown;
  try { data = JSON.parse(text); } catch { throw new SsoError('provider', `The sign-in service answered ${res.status} with something that is not JSON`); }
  if (!res.ok) {
    const err = data as { error?: string; error_description?: string };
    throw new SsoError(init?.method === 'POST' ? 'token' : 'provider', `The sign-in service answered ${res.status}${err?.error ? `: ${err.error}${err.error_description ? ` (${err.error_description})` : ''}` : ''}`);
  }
  return data as T;
}

export async function discover(issuer: string, f: HttpFetch = defaultFetch): Promise<Discovery> {
  const hit = discoveryCache.get(issuer);
  if (hit && Date.now() - hit.at < 3600_000) return hit.doc;
  const doc = await getJson<Discovery>(f, `${trimSlash(issuer)}/.well-known/openid-configuration`);
  // a provider that names another issuer in its own document is not the one that was configured
  if (trimSlash(String(doc.issuer ?? '')) !== trimSlash(issuer)) throw new SsoError('provider', `The sign-in service at ${issuer} says its issuer is ${doc.issuer}. The two must be the same`);
  for (const k of ['authorization_endpoint', 'token_endpoint', 'jwks_uri'] as const) {
    try { checkUrl(String(doc[k] ?? ''), k); } catch { throw new SsoError('provider', `The sign-in service does not give a usable ${k}`); }
  }
  discoveryCache.set(issuer, { at: Date.now(), doc });
  return doc;
}
async function signingKeys(d: Discovery, f: HttpFetch, fresh = false): Promise<Jwk[]> {
  const hit = jwksCache.get(d.jwks_uri);
  if (!fresh && hit && Date.now() - hit.at < 3600_000) return hit.keys;
  const { keys } = await getJson<{ keys?: Jwk[] }>(f, d.jwks_uri);
  if (!Array.isArray(keys)) throw new SsoError('provider', 'The sign-in service did not publish its signing keys');
  jwksCache.set(d.jwks_uri, { at: Date.now(), keys });
  return keys;
}

/* ───────── the ID token ───────── */
const ALGS: Record<string, { kty: string; hash?: string; pss?: boolean; ec?: boolean }> = {
  RS256: { kty: 'RSA', hash: 'sha256' }, RS384: { kty: 'RSA', hash: 'sha384' }, RS512: { kty: 'RSA', hash: 'sha512' },
  PS256: { kty: 'RSA', hash: 'sha256', pss: true }, PS384: { kty: 'RSA', hash: 'sha384', pss: true }, PS512: { kty: 'RSA', hash: 'sha512', pss: true },
  ES256: { kty: 'EC', hash: 'sha256', ec: true }, ES384: { kty: 'EC', hash: 'sha384', ec: true }, ES512: { kty: 'EC', hash: 'sha512', ec: true },
  EdDSA: { kty: 'OKP' },
};
export interface IdClaims { iss: string; sub: string; aud: string | string[]; exp: number; iat?: number; nonce?: string; azp?: string; email?: string; email_verified?: boolean; preferred_username?: string; name?: string; [k: string]: unknown }

const b64json = <T>(part: string): T => JSON.parse(Buffer.from(part, 'base64url').toString('utf8')) as T;

/**
 * Check an ID token: signed by one of the provider's keys with an asymmetric algorithm, issued by the configured issuer
 * for this client, not expired, and carrying the nonce this sign-in started with. Unsigned tokens and tokens signed
 * with a shared secret are refused.
 */
export async function verifyIdToken(token: string, opts: { issuer: string; clientId: string; nonce: string; discovery: Discovery; fetch?: HttpFetch; now?: number }): Promise<IdClaims> {
  const refuse = (why: string): never => { throw new SsoError('token', `The ID token was refused: ${why}`); };
  const parts = String(token ?? '').split('.');
  if (parts.length !== 3) refuse('it is not a signed token');
  let header: { alg?: string; kid?: string }, claims: IdClaims;
  try { header = b64json(parts[0]!); claims = b64json(parts[1]!); } catch { return refuse('it cannot be read'); }
  const alg = ALGS[header.alg ?? ''];
  if (!alg) return refuse(`it is signed with "${header.alg}", which is not accepted`);
  const f = opts.fetch ?? defaultFetch;
  const usable = (keys: Jwk[]) => keys.filter((k) => k.kty === alg.kty && (k.use === undefined || k.use === 'sig') && (k.alg === undefined || k.alg === header.alg) && (header.kid === undefined || k.kid === header.kid));
  let keys = usable(await signingKeys(opts.discovery, f));
  // providers rotate their keys, so an unknown key id is looked up once more before the token is refused
  if (!keys.length) keys = usable(await signingKeys(opts.discovery, f, true));
  if (!keys.length) return refuse('none of the published keys fits it');
  const data = Buffer.from(`${parts[0]}.${parts[1]}`);
  const sig = Buffer.from(parts[2]!, 'base64url');
  const good = keys.some((jwk) => {
    try {
      const key = crypto.createPublicKey({ key: jwk as crypto.JsonWebKey, format: 'jwk' });
      return crypto.verify(alg.hash ?? null, data, alg.pss ? { key, padding: crypto.constants.RSA_PKCS1_PSS_PADDING, saltLength: crypto.constants.RSA_PSS_SALTLEN_DIGEST } : alg.ec ? { key, dsaEncoding: 'ieee-p1363' } : key, sig);
    } catch { return false; }
  });
  if (!good) return refuse('its signature does not match the published keys');
  const t = Math.floor((opts.now ?? Date.now()) / 1000), skew = 120;
  if (trimSlash(String(claims.iss ?? '')) !== trimSlash(opts.issuer)) refuse('it comes from another issuer');
  const aud = Array.isArray(claims.aud) ? claims.aud : [claims.aud];
  if (!aud.includes(opts.clientId)) refuse('it was issued for another application');
  if (aud.length > 1 && claims.azp !== opts.clientId) refuse('it was issued for several applications and does not name this one as the party it is for');
  if (claims.azp !== undefined && claims.azp !== opts.clientId) refuse('it names another application as the party it is for');
  if (typeof claims.exp !== 'number' || claims.exp + skew < t) refuse('it has expired');
  if (typeof claims.iat === 'number' && claims.iat - skew > t) refuse('it is dated in the future');
  if (!claims.nonce || claims.nonce !== opts.nonce) refuse('it does not belong to this sign-in');
  if (typeof claims.sub !== 'string' || !claims.sub || claims.sub.length > 255) refuse('it names no subject');
  return claims;
}

/* ───────── the two steps of a sign-in ───────── */
interface Pending { nonce: string; verifier: string; redirectUri: string; at: number }
const pending = new Map<string, Pending>();
const PENDING_MS = 10 * 60_000;
const rand = (n = 32) => crypto.randomBytes(n).toString('base64url');

export const redirectUriFor = (cfg: OidcSettings, requestOrigin: string): string => `${trimSlash(cfg.public_url || requestOrigin)}${CALLBACK_PATH}`;

/** Step one: where to send the browser, and the state value to keep in a cookie until it comes back. */
export async function beginSignIn(db: DB, requestOrigin: string, f: HttpFetch = defaultFetch): Promise<{ url: string; state: string }> {
  const cfg = loadOidc(db);
  if (!cfg.enabled) throw new SsoError('not_enabled', 'Single sign-on is not switched on');
  const d = await discover(cfg.issuer, f);
  for (const [k, p] of pending) if (Date.now() - p.at > PENDING_MS) pending.delete(k);
  while (pending.size >= 1000) pending.delete(pending.keys().next().value as string);
  const state = rand(), p: Pending = { nonce: rand(), verifier: rand(48), redirectUri: redirectUriFor(cfg, requestOrigin), at: Date.now() };
  pending.set(state, p);
  const url = new URL(d.authorization_endpoint);
  for (const [k, v] of Object.entries({
    response_type: 'code', client_id: cfg.client_id, redirect_uri: p.redirectUri, scope: cfg.scopes, state, nonce: p.nonce,
    code_challenge: crypto.createHash('sha256').update(p.verifier).digest('base64url'), code_challenge_method: 'S256',
  })) url.searchParams.set(k, v);
  return { url: url.toString(), state };
}

const usernameFrom = (value: string): string => value.normalize('NFKD').replace(/[^a-zA-Z0-9._-]/g, '').slice(0, 40);

/** The lab account an identity belongs to, tying the two together when they meet for the first time. */
export function accountFor(db: DB, dataDir: string, cfg: OidcSettings, claims: IdClaims): User {
  const issuer = trimSlash(claims.iss);
  const email = typeof claims.email === 'string' && claims.email_verified !== false ? claims.email.trim().toLowerCase() : '';
  const [local, domain] = email.includes('@') ? [email.slice(0, email.lastIndexOf('@')), email.slice(email.lastIndexOf('@') + 1)] : ['', ''];
  const domainOk = !!domain && cfg.allowed_domains.includes(domain);
  const sys: Ctx = { db, actor: { id: null, name: 'single sign-on' }, via: 'system', dataDir };
  return tx(db, () => {
    const tied = get<{ id: number; user_id: number }>(db, 'SELECT id, user_id FROM auth_identity WHERE issuer = ? AND subject = ?', issuer, claims.sub);
    if (tied) {
      const u = getUser(db, tied.user_id);
      if (!u.active) throw new SsoError('inactive', `The account "${u.username}" is deactivated`);
      run(db, 'UPDATE auth_identity SET last_sign_in_at = ?, email = ? WHERE id = ?', now(), email || null, tied.id);
      return u;
    }
    // with a list of allowed domains, an identity from outside it gets no account, old or new
    if (cfg.allowed_domains.length && !domainOk) throw new SsoError('denied', `The identity "${claims.sub}" has no verified email address in an allowed domain`);
    const names = [typeof claims.preferred_username === 'string' ? claims.preferred_username.trim() : '', domainOk ? local : ''].filter(Boolean);
    let user: User | undefined;
    for (const n of names) {
      user = get<User>(db, 'SELECT id, username, display_name, role, active, created_at FROM auth_user WHERE username = ?', n);
      if (user) break;
    }
    // one account answers to one identity of a provider: a second person cannot take it over by having the same name there
    if (user && get(db, 'SELECT 1 FROM auth_identity WHERE issuer = ? AND user_id = ?', issuer, user.id)) {
      if (!cfg.auto_create) throw new SsoError('denied', `The account "${user.username}" is already tied to another identity of this sign-in service`);
      user = undefined; // with accounts made on first sign-in, the newcomer gets an account of their own
    }
    if (user) {
      if (!user.active) throw new SsoError('inactive', `The account "${user.username}" is deactivated`);
    } else {
      if (!cfg.auto_create) throw new SsoError('no_account', `No account matches the identity "${names[0] ?? claims.sub}". An admin adds the person under Settings, People, with the same username`);
      let base = names.map(usernameFrom).find((n) => n.length >= 2) ?? `user-${crypto.createHash('sha256').update(`${issuer}\n${claims.sub}`).digest('hex').slice(0, 8)}`;
      base = base.slice(0, 36);
      let username = base;
      for (let i = 2; get(db, 'SELECT 1 FROM auth_user WHERE username = ?', username); i++) username = `${base}-${i}`;
      user = createUser(sys, { username, display_name: (typeof claims.name === 'string' && claims.name.trim().slice(0, 80)) || username, password: null, role: 'member' });
    }
    const { id } = run(db, 'INSERT INTO auth_identity (user_id, issuer, subject, email, created_at, last_sign_in_at) VALUES (?,?,?,?,?,?)', user.id, issuer, claims.sub, email || null, now(), now());
    audit(sys, 'link_identity', 'user', user.id, null, { identity: id, issuer, subject: claims.sub, email: email || null });
    return user;
  });
}

/** Step two: the browser is back with a code. Returns a session for the person, or throws an SsoError. */
export async function finishSignIn(db: DB, dataDir: string, input: { state?: string; cookieState?: string; code?: string; error?: string; errorDescription?: string }, f: HttpFetch = defaultFetch): Promise<{ token: string; user: User }> {
  const cfg = loadOidc(db);
  try {
    if (!cfg.enabled) throw new SsoError('not_enabled', 'Single sign-on is not switched on');
    const p = input.state ? pending.get(input.state) : undefined;
    if (input.state) pending.delete(input.state);
    // the state must be the one this browser was sent away with, and it works once
    if (!p || !input.cookieState || input.state !== input.cookieState || Date.now() - p.at > PENDING_MS) throw new SsoError('state', 'The sign-in did not start in this browser, or took longer than ten minutes');
    if (input.error) throw new SsoError('provider', `The sign-in service refused: ${input.error}${input.errorDescription ? ` (${input.errorDescription.slice(0, 200)})` : ''}`);
    if (!input.code) throw new SsoError('provider', 'The sign-in service sent no code');
    const d = await discover(cfg.issuer, f);
    const form = new URLSearchParams({ grant_type: 'authorization_code', code: input.code, redirect_uri: p.redirectUri, code_verifier: p.verifier });
    const headers: Record<string, string> = { 'content-type': 'application/x-www-form-urlencoded' };
    const methods = d.token_endpoint_auth_methods_supported;
    if (cfg.client_secret && methods && !methods.includes('client_secret_basic') && methods.includes('client_secret_post')) { form.set('client_id', cfg.client_id); form.set('client_secret', cfg.client_secret); }
    else if (cfg.client_secret) headers.authorization = `Basic ${Buffer.from(`${encodeURIComponent(cfg.client_id)}:${encodeURIComponent(cfg.client_secret)}`).toString('base64')}`;
    else form.set('client_id', cfg.client_id);
    const tokens = await getJson<{ id_token?: string }>(f, d.token_endpoint, { method: 'POST', headers, body: form.toString() });
    if (!tokens.id_token) throw new SsoError('token', 'The sign-in service sent no ID token');
    const claims = await verifyIdToken(tokens.id_token, { issuer: cfg.issuer, clientId: cfg.client_id, nonce: p.nonce, discovery: d, fetch: f });
    const user = accountFor(db, dataDir, cfg, claims);
    return { token: openSession(db, { id: user.id, name: user.display_name }, { method: 'sso', issuer: cfg.issuer }), user };
  } catch (e) {
    if (e instanceof SsoError && e.code !== 'not_enabled') auditSession(db, { id: null, name: 'single sign-on' }, 'sign_in_failed', { method: 'sso', why: e.message.slice(0, 300) });
    if (e instanceof AppError) throw new SsoError('provider', e.message);
    throw e;
  }
}

/** What an admin sees: the settings without the secret, and the address to register with the provider. */
export function describeOidc(db: DB, requestOrigin: string) {
  const cfg = loadOidc(db);
  const { client_secret, ...rest } = cfg;
  return { ...rest, has_client_secret: !!client_secret, redirect_uri: redirectUriFor(cfg, requestOrigin) };
}

/** For tests: forget cached provider documents and sign-ins in flight. */
export function resetOidcState(): void { discoveryCache.clear(); jwksCache.clear(); pending.clear(); }
