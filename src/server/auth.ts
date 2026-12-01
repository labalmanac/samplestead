import crypto from 'node:crypto';
import { Ctx, audit } from './audit.js';
import { DB, AppError, all, bad, get, notFound, now, run, tx } from './db.js';

export interface User { id: number; username: string; display_name: string; role: 'admin' | 'member'; active: number; created_at: string }

const USER_COLS = 'id, username, display_name, role, active, created_at';
const SESSION_DAYS = 30;

function hashPassword(pw: string): string {
  const salt = crypto.randomBytes(16);
  const key = crypto.scryptSync(pw, salt, 64, { N: 16384, r: 8, p: 1 });
  return `scrypt$${salt.toString('hex')}$${key.toString('hex')}`;
}
function checkPassword(pw: string, stored: string): boolean {
  const [scheme, saltHex, keyHex] = stored.split('$');
  if (scheme !== 'scrypt' || !saltHex || !keyHex) return false;
  const key = crypto.scryptSync(pw, Buffer.from(saltHex, 'hex'), 64, { N: 16384, r: 8, p: 1 });
  const want = Buffer.from(keyHex, 'hex');
  return key.length === want.length && crypto.timingSafeEqual(key, want);
}
const tokenHash = (t: string) => crypto.createHash('sha256').update(t).digest('hex');

function validate(username: string, password: string | undefined, displayName: string): void {
  if (!/^[a-zA-Z0-9._-]{2,40}$/.test(username)) throw bad('Username must be 2 to 40 letters, digits, dots, dashes or underscores');
  if (!displayName.trim()) throw bad('Display name is required');
  if (password !== undefined && password.length < 8) throw bad('Password must be at least 8 characters');
}

export const userCount = (db: DB): number => get<{ n: number }>(db, 'SELECT count(*) n FROM auth_user')!.n;
export const listUsers = (db: DB): User[] => all<User>(db, `SELECT ${USER_COLS} FROM auth_user ORDER BY username`);
export function getUser(db: DB, id: number): User {
  const u = get<User>(db, `SELECT ${USER_COLS} FROM auth_user WHERE id = ?`, id);
  if (!u) throw notFound('User');
  return u;
}

/** Stored in place of a password hash for an account that has no password, such as one that only signs in through single sign-on. */
const NO_PASSWORD = '!';
export const hasPassword = (db: DB, userId: number): boolean => (get<{ pw_hash: string }>(db, 'SELECT pw_hash FROM auth_user WHERE id = ?', userId)?.pw_hash ?? NO_PASSWORD).startsWith('scrypt$');

/** `password: null` makes an account without a password. It can only be entered through single sign-on until a password is set. */
export function createUser(ctx: Ctx, input: { username: string; display_name: string; password: string | null; role: 'admin' | 'member' }): User {
  const username = String(input.username ?? '').trim();
  validate(username, input.password === null ? undefined : input.password ?? '', input.display_name ?? '');
  if (input.role !== 'admin' && input.role !== 'member') throw bad('Role must be admin or member');
  return tx(ctx.db, () => {
    if (get(ctx.db, 'SELECT 1 FROM auth_user WHERE username = ?', username)) throw bad(`Username "${username}" is taken`);
    const { id } = run(ctx.db, 'INSERT INTO auth_user (username, display_name, role, pw_hash, created_at) VALUES (?,?,?,?,?)',
      username, input.display_name.trim(), input.role, input.password === null ? NO_PASSWORD : hashPassword(input.password), now());
    const u = getUser(ctx.db, id);
    audit(ctx, 'create', 'user', id, null, u);
    return u;
  });
}

export function updateUser(ctx: Ctx, id: number, patch: { display_name?: string; role?: 'admin' | 'member'; active?: boolean; password?: string }): User {
  return tx(ctx.db, () => {
    const before = getUser(ctx.db, id);
    const role = patch.role ?? before.role;
    const active = patch.active === undefined ? before.active : patch.active ? 1 : 0;
    if (patch.password !== undefined && patch.password.length < 8) throw bad('Password must be at least 8 characters');
    if (before.role === 'admin' && before.active && (role !== 'admin' || !active)) {
      const admins = get<{ n: number }>(ctx.db, `SELECT count(*) n FROM auth_user WHERE role = 'admin' AND active = 1`)!.n;
      if (admins <= 1) throw bad('The last active admin cannot be demoted or deactivated');
    }
    run(ctx.db, 'UPDATE auth_user SET display_name = ?, role = ?, active = ? WHERE id = ?', patch.display_name?.trim() || before.display_name, role, active, id);
    if (patch.password !== undefined) {
      run(ctx.db, 'UPDATE auth_user SET pw_hash = ? WHERE id = ?', hashPassword(patch.password), id);
      run(ctx.db, 'DELETE FROM auth_session WHERE user_id = ?', id);
    }
    if (!active) run(ctx.db, 'DELETE FROM auth_session WHERE user_id = ?', id);
    const after = getUser(ctx.db, id);
    audit(ctx, patch.password !== undefined ? 'update_with_password' : 'update', 'user', id, before, after);
    return after;
  });
}

// A small in-memory limiter: 8 failed password checks per username per 10 minutes.
const MAX_FAILURES = 8;
const failures = new Map<string, number[]>();
function throttled(key: string): boolean {
  const cutoff = Date.now() - 10 * 60_000;
  const list = (failures.get(key) ?? []).filter((t) => t > cutoff);
  failures.set(key, list);
  return list.length >= MAX_FAILURES;
}
/** Count a failed check. True when this failure is the one that starts the pause. */
function recordFailure(key: string): boolean {
  const list = [...(failures.get(key) ?? []), Date.now()];
  failures.set(key, list);
  return list.length === MAX_FAILURES;
}
/** Sign-ins, sign-outs and refused passwords go into the audit log like any other event. */
export function auditSession(db: DB, actor: { id: number | null; name: string }, action: string, detail?: Record<string, unknown>): void {
  tx(db, () => audit({ db, actor, via: 'user', dataDir: '' }, action, 'session', actor.id, null, detail ?? null));
}

export function login(db: DB, username: string, password: string): { token: string; user: User } {
  const key = String(username).toLowerCase();
  if (throttled(key)) throw new AppError(429, 'Too many failed sign-ins. Try again in a few minutes');
  const row = get<User & { pw_hash: string }>(db, 'SELECT * FROM auth_user WHERE username = ?', username);
  // run the hash even for unknown users so timing does not reveal which usernames exist
  const ok = checkPassword(password, row?.pw_hash ?? 'scrypt$00$00') && !!row && row.active === 1;
  if (!ok || !row) {
    const paused = recordFailure(key);
    // what was typed for an unknown account is not kept: people sometimes type a password into the name field
    const who = row ? { id: row.id, name: row.display_name } : { id: null, name: 'unknown account' };
    auditSession(db, who, 'sign_in_failed', { why: !row ? 'unknown account' : row.active !== 1 ? 'inactive account' : 'wrong password', ...(paused ? { paused_minutes: 10 } : {}) });
    throw new AppError(401, 'Wrong username or password');
  }
  failures.delete(key);
  return { token: openSession(db, { id: row.id, name: row.display_name }), user: getUser(db, row.id) };
}
/**
 * Start a session for a person whose identity has just been established, by a password or by an identity provider.
 * Returns the session token. `detail` is stored with the sign-in in the audit log.
 */
export function openSession(db: DB, who: { id: number; name: string }, detail?: Record<string, unknown>): string {
  const token = crypto.randomBytes(32).toString('base64url');
  const expires = new Date(Date.now() + SESSION_DAYS * 86400_000).toISOString();
  run(db, 'DELETE FROM auth_session WHERE expires_at < ?', now());
  run(db, 'INSERT INTO auth_session (token_hash, user_id, created_at, expires_at, last_seen_at) VALUES (?,?,?,?,?)', tokenHash(token), who.id, now(), expires, now());
  auditSession(db, who, 'sign_in', detail);
  return token;
}
/** How long ago the session behind a token was started, or null when there is no such session. */
export function sessionAgeMs(db: DB, token: string | undefined): number | null {
  const r = token ? get<{ created_at: string }>(db, 'SELECT created_at FROM auth_session WHERE token_hash = ?', tokenHash(token)) : undefined;
  return r ? Date.now() - Date.parse(r.created_at) : null;
}
export function logout(db: DB, token: string): void {
  const u = get<{ id: number; display_name: string }>(db, 'SELECT u.id, u.display_name FROM auth_session s JOIN auth_user u ON u.id = s.user_id WHERE s.token_hash = ?', tokenHash(token));
  run(db, 'DELETE FROM auth_session WHERE token_hash = ?', tokenHash(token));
  if (u) auditSession(db, { id: u.id, name: u.display_name }, 'sign_out');
}

/**
 * Ask a signed-in person for their password again, without starting a session.
 * Used where the password is the second half of an act: signing a record, or changing the password itself.
 * Call it outside a transaction, so that a refusal stays in the audit log.
 */
export function confirmPassword(db: DB, userId: number | null, password: unknown, purpose: string): void {
  const row = userId == null ? undefined : get<User & { pw_hash: string }>(db, 'SELECT * FROM auth_user WHERE id = ?', userId);
  if (!row || row.active !== 1) throw new AppError(403, 'Only a signed-in person can do this');
  const key = row.username.toLowerCase();
  if (throttled(key)) throw new AppError(429, 'Too many wrong passwords. Try again in a few minutes');
  if (!row.pw_hash.startsWith('scrypt$')) throw new AppError(409, 'This account has no password yet. Set one under Settings, Your account. It is asked for whenever you sign a record');
  if (typeof password !== 'string' || !password) throw bad('Enter your password');
  if (!checkPassword(password, row.pw_hash)) {
    const paused = recordFailure(key);
    auditSession(db, { id: row.id, name: row.display_name }, 'password_refused', { purpose, ...(paused ? { paused_minutes: 10 } : {}) });
    throw new AppError(403, 'The password is not correct');
  }
  failures.delete(key);
}

/* security settings an admin can change */
export interface SecuritySettings {
  session_idle_minutes: number; require_approved_protocols: boolean;
  /** a protocol changes only through an approved change request */
  require_change_control: boolean;
  /** an entry that follows a protocol is written, locked and reviewed only by people trained on it */
  require_training: boolean;
  /** an entry names only equipment that is in service and not overdue for calibration */
  require_equipment_in_calibration: boolean;
}
const RULES = ['require_approved_protocols', 'require_change_control', 'require_training', 'require_equipment_in_calibration'] as const;
export const MAX_IDLE_MINUTES = 30 * 24 * 60;
export function loadSecurity(db: DB): SecuritySettings {
  const s = getSetting<Partial<SecuritySettings>>(db, 'security', {});
  const idle = Number(s.session_idle_minutes);
  return {
    session_idle_minutes: Number.isInteger(idle) && idle > 0 ? Math.min(idle, MAX_IDLE_MINUTES) : 0,
    require_approved_protocols: s.require_approved_protocols === true, require_change_control: s.require_change_control === true,
    require_training: s.require_training === true, require_equipment_in_calibration: s.require_equipment_in_calibration === true,
  };
}
export function saveSecurity(ctx: Ctx, input: Partial<SecuritySettings>): SecuritySettings {
  return tx(ctx.db, () => {
    const before = loadSecurity(ctx.db);
    const idle = Number(input.session_idle_minutes ?? before.session_idle_minutes);
    if (!Number.isInteger(idle) || idle < 0 || idle > MAX_IDLE_MINUTES) throw bad(`The idle time must be a whole number of minutes between 0 and ${MAX_IDLE_MINUTES}`);
    const rules = Object.fromEntries(RULES.map((k) => [k, input[k] ?? before[k]]));
    if (typeof rules.require_approved_protocols !== 'boolean') throw bad('The protocol approval setting must be on or off');
    for (const k of RULES) if (typeof rules[k] !== 'boolean') throw bad('A rule must be on or off');
    setSetting(ctx.db, 'security', { session_idle_minutes: idle, ...rules });
    const after = loadSecurity(ctx.db);
    audit(ctx, 'update', 'settings', null, { security: before }, { security: after });
    return after;
  });
}

export function userFromToken(db: DB, token: string | undefined): User | null {
  if (!token) return null;
  const hash = tokenHash(token);
  const r = get<User & { last_seen_at: string | null; session_created_at: string }>(db, `
    SELECT u.id, u.username, u.display_name, u.role, u.active, u.created_at, s.last_seen_at, s.created_at session_created_at
    FROM auth_session s JOIN auth_user u ON u.id = s.user_id
    WHERE s.token_hash = ? AND s.expires_at > ? AND u.active = 1`, hash, now());
  if (!r) return null;
  const { last_seen_at, session_created_at, ...user } = r;
  const seen = Date.parse(last_seen_at ?? session_created_at);
  const idle = loadSecurity(db).session_idle_minutes;
  if (idle > 0 && Date.now() - seen > idle * 60_000) {
    run(db, 'DELETE FROM auth_session WHERE token_hash = ?', hash);
    auditSession(db, { id: user.id, name: user.display_name }, 'session_timed_out', { idle_minutes: idle });
    return null;
  }
  // one write a minute is enough to measure idle time
  if (Date.now() - seen > 60_000) run(db, 'UPDATE auth_session SET last_seen_at = ? WHERE token_hash = ?', now(), hash);
  return user;
}

/* settings live in app_setting, which the agent can never read */
export function getSetting<T>(db: DB, key: string, fallback: T): T {
  const r = get<{ value: string }>(db, 'SELECT value FROM app_setting WHERE key = ?', key);
  if (!r) return fallback;
  try { return JSON.parse(r.value) as T; } catch { return fallback; }
}
export function setSetting(db: DB, key: string, value: unknown): void {
  run(db, 'INSERT INTO app_setting (key, value) VALUES (?, ?) ON CONFLICT(key) DO UPDATE SET value = excluded.value', key, JSON.stringify(value));
}
