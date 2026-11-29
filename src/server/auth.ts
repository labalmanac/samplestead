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

export function createUser(ctx: Ctx, input: { username: string; display_name: string; password: string; role: 'admin' | 'member' }): User {
  const username = String(input.username ?? '').trim();
  validate(username, input.password ?? '', input.display_name ?? '');
  if (input.role !== 'admin' && input.role !== 'member') throw bad('Role must be admin or member');
  return tx(ctx.db, () => {
    if (get(ctx.db, 'SELECT 1 FROM auth_user WHERE username = ?', username)) throw bad(`Username "${username}" is taken`);
    const { id } = run(ctx.db, 'INSERT INTO auth_user (username, display_name, role, pw_hash, created_at) VALUES (?,?,?,?,?)',
      username, input.display_name.trim(), input.role, hashPassword(input.password), now());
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

// A small in-memory limiter: 8 failed sign-ins per username per 10 minutes.
const failures = new Map<string, number[]>();
function throttled(key: string): boolean {
  const cutoff = Date.now() - 10 * 60_000;
  const list = (failures.get(key) ?? []).filter((t) => t > cutoff);
  failures.set(key, list);
  return list.length >= 8;
}

export function login(db: DB, username: string, password: string): { token: string; user: User } {
  const key = String(username).toLowerCase();
  if (throttled(key)) throw new AppError(429, 'Too many failed sign-ins. Try again in a few minutes');
  const row = get<User & { pw_hash: string }>(db, 'SELECT * FROM auth_user WHERE username = ?', username);
  // run the hash even for unknown users so timing does not reveal which usernames exist
  const ok = checkPassword(password, row?.pw_hash ?? 'scrypt$00$00') && !!row && row.active === 1;
  if (!ok || !row) {
    failures.set(key, [...(failures.get(key) ?? []), Date.now()]);
    throw new AppError(401, 'Wrong username or password');
  }
  failures.delete(key);
  const token = crypto.randomBytes(32).toString('base64url');
  const expires = new Date(Date.now() + SESSION_DAYS * 86400_000).toISOString();
  run(db, 'DELETE FROM auth_session WHERE expires_at < ?', now());
  run(db, 'INSERT INTO auth_session (token_hash, user_id, created_at, expires_at) VALUES (?,?,?,?)', tokenHash(token), row.id, now(), expires);
  return { token, user: getUser(db, row.id) };
}
export function logout(db: DB, token: string): void {
  run(db, 'DELETE FROM auth_session WHERE token_hash = ?', tokenHash(token));
}
export function userFromToken(db: DB, token: string | undefined): User | null {
  if (!token) return null;
  const u = get<User>(db, `
    SELECT u.id, u.username, u.display_name, u.role, u.active, u.created_at FROM auth_session s JOIN auth_user u ON u.id = s.user_id
    WHERE s.token_hash = ? AND s.expires_at > ? AND u.active = 1`, tokenHash(token), now());
  return u ?? null;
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
