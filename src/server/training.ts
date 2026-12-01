import { Ctx, audit } from './audit.js';
import { loadSecurity } from './auth.js';
import { AppError, DB, all, bad, get, notFound, now, run, tx } from './db.js';
import { Signature, authorizeSignature, signaturesOf, writeSignature } from './signatures.js';

/**
 * Training records.
 *
 * A record says that one person was trained on one protocol, at the version that was current then, and by whom.
 * An admin writes it and signs it with their password. A record is never edited: it can be withdrawn, with a
 * reason, and it can run out on an expiry date.
 *
 * Training carries over to later versions of the protocol until a version is marked as needing retraining
 * (a change request decides that). From that version on, only training on it or on a later version counts.
 *
 * With the rule switched on in Settings, an entry that follows a protocol can only be written, locked or
 * reviewed by a person whose training on that protocol is current.
 */

export interface TrainingRecord {
  id: number; user_id: number; protocol_id: number; protocol_version_id: number; trained_on: string; expires_on: string | null;
  trainer_id: number | null; trainer_name: string; note: string; created_at: string; withdrawn_at: string | null; withdrawn_by: string | null; withdrawn_reason: string | null;
}
const DATE = /^\d{4}-\d{2}-\d{2}$/;
const SELECT = `SELECT t.*, u.display_name person, p.name protocol, v.version trained_version FROM training_record t
  JOIN person u ON u.id = t.user_id JOIN protocol p ON p.id = t.protocol_id JOIN protocol_version v ON v.id = t.protocol_version_id`;
type Row = TrainingRecord & { person: string; protocol: string; trained_version: number };
const withSignatures = (db: DB, r: Row) => ({ ...r, signatures: signaturesOf(db, 'training_record', r.id) as Signature[] });

export function listTraining(db: DB, opts: { user_id?: number; protocol_id?: number } = {}) {
  const where: string[] = [], params: unknown[] = [];
  if (opts.user_id) { where.push('t.user_id = ?'); params.push(opts.user_id); }
  if (opts.protocol_id) { where.push('t.protocol_id = ?'); params.push(opts.protocol_id); }
  return all<Row>(db, `${SELECT} ${where.length ? `WHERE ${where.join(' AND ')}` : ''} ORDER BY t.id DESC LIMIT 2000`, ...params).map((r) => withSignatures(db, r));
}

/** The version from which training counts for `version` of a protocol: the newest one at or before it that asks for retraining. */
function countsFrom(db: DB, protocolId: number, version: number): number {
  return get<{ v: number | null }>(db, 'SELECT max(version) v FROM protocol_version WHERE protocol_id = ? AND version <= ? AND retrain = 1', protocolId, version)!.v ?? 1;
}
/** Whether a person's training covers a version of a protocol on a given day. */
export function isTrained(db: DB, userId: number, protocolVersionId: number, on = now().slice(0, 10)): boolean {
  const v = get<{ protocol_id: number; version: number }>(db, 'SELECT protocol_id, version FROM protocol_version WHERE id = ?', protocolVersionId);
  if (!v) throw notFound('Protocol version');
  return !!get(db, `
    SELECT 1 FROM training_record t JOIN protocol_version tv ON tv.id = t.protocol_version_id
    WHERE t.user_id = ? AND t.protocol_id = ? AND t.withdrawn_at IS NULL AND t.trained_on <= ? AND (t.expires_on IS NULL OR t.expires_on >= ?) AND tv.version >= ?`,
    userId, v.protocol_id, on, on, countsFrom(db, v.protocol_id, v.version));
}
/** Where the lab asks for it, refuse a person who is not trained on the protocol an entry follows. */
export function checkTrainingForEntry(ctx: Ctx, protocolVersionId: number | null | undefined, doing: string): void {
  if (protocolVersionId == null || ctx.actor.id == null) return;
  if (!loadSecurity(ctx.db).require_training) return;
  if (isTrained(ctx.db, ctx.actor.id, protocolVersionId)) return;
  const v = get<{ name: string; version: number }>(ctx.db, 'SELECT p.name, v.version FROM protocol_version v JOIN protocol p ON p.id = v.protocol_id WHERE v.id = ?', protocolVersionId)!;
  throw new AppError(403, `${ctx.actor.name} has no current training on "${v.name}" (version ${v.version}), which is needed to ${doing}. Ask an admin to record the training`);
}

/** Record that a person was trained. Only an admin can, and it is a signature: the admin's password is asked for again. */
export function recordTraining(ctx: Ctx, input: { user_id?: number; protocol_id?: number; protocol_version_id?: number | null; trained_on?: string; expires_on?: string | null; note?: string }, sign: { password: unknown; comment?: string }) {
  if (ctx.actor.role !== 'admin') throw new AppError(403, 'Only an admin can record training');
  const user = get<{ id: number; display_name: string; active: number }>(ctx.db, 'SELECT id, display_name, active FROM person WHERE id = ?', input.user_id ?? 0);
  if (!user) throw notFound('Person');
  if (!user.active) throw bad(`${user.display_name} no longer has an account`);
  const version = input.protocol_version_id != null
    ? get<{ id: number; protocol_id: number; version: number }>(ctx.db, 'SELECT id, protocol_id, version FROM protocol_version WHERE id = ?', input.protocol_version_id)
    : get<{ id: number; protocol_id: number; version: number }>(ctx.db, 'SELECT id, protocol_id, version FROM protocol_version WHERE protocol_id = ? ORDER BY version DESC LIMIT 1', input.protocol_id ?? 0);
  if (!version || (input.protocol_id != null && version.protocol_id !== input.protocol_id)) throw notFound('Protocol');
  const on = input.trained_on ?? now().slice(0, 10);
  if (!DATE.test(on)) throw bad('The training date must be YYYY-MM-DD');
  if (on > now().slice(0, 10)) throw bad('Training cannot be recorded before it has taken place');
  const expires = input.expires_on || null;
  if (expires != null && (!DATE.test(expires) || expires < on)) throw bad('The expiry date must be YYYY-MM-DD and not before the training date');
  authorizeSignature(ctx, sign?.password);
  return tx(ctx.db, () => {
    const { id } = run(ctx.db, 'INSERT INTO training_record (user_id, protocol_id, protocol_version_id, trained_on, expires_on, trainer_id, trainer_name, note, created_at) VALUES (?,?,?,?,?,?,?,?,?)',
      user.id, version.protocol_id, version.id, on, expires, ctx.actor.id, ctx.actor.name, String(input.note ?? '').trim().slice(0, 2000), now());
    audit(ctx, 'create', 'training_record', id, null, { person: user.display_name, user_id: user.id, protocol_id: version.protocol_id, version: version.version, trained_on: on, expires_on: expires });
    writeSignature(ctx, 'training_record', id, 'approval', sign.comment);
    return withSignatures(ctx.db, get<Row>(ctx.db, `${SELECT} WHERE t.id = ?`, id)!);
  });
}

/** Withdraw a record, for example after a deviation. The record stays, marked, with the reason. */
export function withdrawTraining(ctx: Ctx, id: number, reason: unknown) {
  if (ctx.actor.role !== 'admin') throw new AppError(403, 'Only an admin can withdraw training');
  const why = String(reason ?? '').trim().slice(0, 500);
  if (!why) throw bad('Give a reason for withdrawing this training. It is kept with the record');
  return tx(ctx.db, () => {
    const t = get<TrainingRecord>(ctx.db, 'SELECT * FROM training_record WHERE id = ?', id);
    if (!t) throw notFound('Training record');
    if (t.withdrawn_at) throw bad('This training has already been withdrawn');
    run(ctx.db, 'UPDATE training_record SET withdrawn_at = ?, withdrawn_by = ?, withdrawn_reason = ? WHERE id = ?', now(), ctx.actor.name, why, id);
    audit({ ...ctx, reason: ctx.reason ?? why }, 'withdraw', 'training_record', id, { withdrawn: false }, { withdrawn: true, reason: why });
    return withSignatures(ctx.db, get<Row>(ctx.db, `${SELECT} WHERE t.id = ?`, id)!);
  });
}

/** For every protocol in use, who is trained on its latest version today, and whose training runs out soon. */
export function trainingMatrix(db: DB) {
  const people = all<{ id: number; display_name: string }>(db, 'SELECT id, display_name FROM person WHERE active = 1 ORDER BY display_name');
  const protocols = all<{ id: number; name: string; version_id: number; version: number }>(db, `
    SELECT p.id, p.name, v.id version_id, v.version FROM protocol p JOIN protocol_version v ON v.protocol_id = p.id
    WHERE p.archived = 0 AND v.version = (SELECT max(version) FROM protocol_version WHERE protocol_id = p.id) ORDER BY p.name`);
  const day = now().slice(0, 10);
  return {
    people, required: loadSecurity(db).require_training,
    protocols: protocols.map((p) => ({
      ...p, counts_from: countsFrom(db, p.id, p.version),
      trained: people.filter((u) => isTrained(db, u.id, p.version_id, day)).map((u) => u.id),
    })),
  };
}
/** Current training that runs out within `days`, soonest first. */
export function expiringTraining(db: DB, days = 30, userId?: number) {
  return all<{ id: number; user_id: number; person: string; protocol_id: number; protocol: string; expires_on: string }>(db, `
    SELECT t.id, t.user_id, u.display_name person, t.protocol_id, p.name protocol, t.expires_on FROM training_record t JOIN person u ON u.id = t.user_id JOIN protocol p ON p.id = t.protocol_id
    WHERE t.withdrawn_at IS NULL AND u.active = 1 AND p.archived = 0 AND t.expires_on IS NOT NULL AND t.expires_on <= date('now', ?) AND t.expires_on >= date('now', '-30 days')
      AND NOT EXISTS (SELECT 1 FROM training_record n WHERE n.user_id = t.user_id AND n.protocol_id = t.protocol_id AND n.withdrawn_at IS NULL AND n.id > t.id)
      ${userId ? 'AND t.user_id = ?' : ''} ORDER BY t.expires_on LIMIT 100`, ...[`+${Math.max(0, Math.floor(days))} days`, ...(userId ? [userId] : [])]);
}
