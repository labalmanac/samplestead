import { Ctx, audit } from './audit.js';
import { AppError, DB, all, bad, get, notFound, now, run, tx } from './db.js';
import { addProtocolVersion } from './notebook.js';
import { Signature, authorizeSignature, signaturesOf, writeSignature } from './signatures.js';

/**
 * Deviations with their corrective and preventive actions, and change control for protocols.
 *
 * A deviation is something that did not go as the procedure says. Anyone can raise one and point it at the
 * entry, instrument, protocol or sample it concerns. Actions are added to it, each with an owner and a due
 * date. An admin closes it by signing, once a root cause is written and no action is left open. A closed
 * deviation and its actions are held by the database and cannot be changed.
 *
 * A change request proposes the next text of a protocol, with the reason and the impact. An admin other than
 * the person who asked approves it by signing. Approval writes the proposed text as the new version, approved,
 * in the same step, so what was approved is exactly what the lab then follows.
 */

/* ───────────────────────── deviations and actions ───────────────────────── */

export interface Deviation {
  id: number; code: string; title: string; description: string; occurred_on: string; severity: 'minor' | 'major' | 'critical'; status: 'open' | 'closed'; root_cause: string;
  entry_id: number | null; equipment_id: number | null; protocol_id: number | null; sample_id: number | null; raised_by: number | null; raised_at: string; updated_at: string; closed_at: string | null;
}
export interface CapaAction {
  id: number; deviation_id: number; kind: 'correction' | 'corrective' | 'preventive'; description: string; owner_id: number | null; due_on: string | null;
  status: 'open' | 'done' | 'cancelled'; outcome: string; done_at: string | null; done_by: string | null; created_by: number | null; created_at: string;
}
export interface DeviationInput {
  title?: string; description?: string; occurred_on?: string; severity?: string; root_cause?: string;
  entry_id?: number | null; equipment_id?: number | null; protocol_id?: number | null; sample_id?: number | null;
}
const DATE = /^\d{4}-\d{2}-\d{2}$/;
const SEVERITIES = ['minor', 'major', 'critical'];
const ACTION_KINDS = ['correction', 'corrective', 'preventive'];
const LINKS = [['entry_id', 'entry', 'Entry'], ['equipment_id', 'equipment', 'Equipment'], ['protocol_id', 'protocol', 'Protocol'], ['sample_id', 'sample', 'Sample']] as const;
const text = (v: unknown, max: number) => String(v ?? '').trim().slice(0, max);
const nextCode = (db: DB, table: 'deviation' | 'change_request', prefix: string) => `${prefix}-${String(get<{ n: number }>(db, `SELECT coalesce(max(id), 0) + 1 n FROM ${table}`)!.n).padStart(4, '0')}`;

const getRow = (db: DB, id: number): Deviation => {
  const d = get<Deviation>(db, 'SELECT * FROM deviation WHERE id = ?', id);
  if (!d) throw notFound('Deviation');
  return d;
};
const actionsOf = (db: DB, id: number) => all<CapaAction & { owner: string | null }>(db, 'SELECT a.*, u.display_name owner FROM capa_action a LEFT JOIN person u ON u.id = a.owner_id WHERE a.deviation_id = ? ORDER BY a.id', id);

export function listDeviations(db: DB, opts: { status?: string } = {}) {
  return all<Deviation & { raised_by_name: string | null; open_actions: number; actions: number }>(db, `
    SELECT d.*, u.display_name raised_by_name, (SELECT count(*) FROM capa_action a WHERE a.deviation_id = d.id AND a.status = 'open') open_actions, (SELECT count(*) FROM capa_action a WHERE a.deviation_id = d.id) actions
    FROM deviation d LEFT JOIN person u ON u.id = d.raised_by ${opts.status ? 'WHERE d.status = ?' : ''} ORDER BY d.status = 'closed', d.id DESC LIMIT 1000`, ...(opts.status ? [opts.status] : []));
}
export function getDeviation(db: DB, id: number) {
  const d = getRow(db, id);
  const one = <T>(sql: string, ref: number | null) => (ref == null ? null : get<T>(db, sql, ref) ?? null);
  return {
    ...d,
    raised_by_name: one<{ display_name: string }>('SELECT display_name FROM person WHERE id = ?', d.raised_by)?.display_name ?? null,
    entry: one<{ id: number; title: string }>('SELECT id, title FROM entry WHERE id = ?', d.entry_id),
    equipment: one<{ id: number; code: string; name: string }>('SELECT id, code, name FROM equipment WHERE id = ?', d.equipment_id),
    protocol: one<{ id: number; name: string }>('SELECT id, name FROM protocol WHERE id = ?', d.protocol_id),
    sample: one<{ id: number; code: string; name: string }>('SELECT id, code, name FROM sample WHERE id = ?', d.sample_id),
    actions: actionsOf(db, id),
    signatures: signaturesOf(db, 'deviation', id) as Signature[],
  };
}
function checkLinks(db: DB, input: DeviationInput): void {
  for (const [key, table, label] of LINKS) if (input[key] != null && !get(db, `SELECT 1 FROM ${table} WHERE id = ?`, input[key])) throw notFound(label);
}
export function raiseDeviation(ctx: Ctx, input: DeviationInput) {
  const title = text(input.title, 200);
  if (!title) throw bad('Say in a few words what happened');
  const on = input.occurred_on ?? now().slice(0, 10);
  if (!DATE.test(on)) throw bad('The date must be YYYY-MM-DD');
  const severity = String(input.severity ?? 'minor');
  if (!SEVERITIES.includes(severity)) throw bad('Severity must be minor, major or critical');
  return tx(ctx.db, () => {
    checkLinks(ctx.db, input);
    const t = now();
    const { id } = run(ctx.db, 'INSERT INTO deviation (code, title, description, occurred_on, severity, root_cause, entry_id, equipment_id, protocol_id, sample_id, raised_by, raised_at, updated_at) VALUES (?,?,?,?,?,?,?,?,?,?,?,?,?)',
      nextCode(ctx.db, 'deviation', 'DEV'), title, text(input.description, 20_000), on, severity, text(input.root_cause, 20_000),
      input.entry_id ?? null, input.equipment_id ?? null, input.protocol_id ?? null, input.sample_id ?? null, ctx.actor.id, t, t);
    audit(ctx, 'create', 'deviation', id, null, getRow(ctx.db, id));
    return getDeviation(ctx.db, id);
  });
}
const mustBeOpen = (d: Deviation) => { if (d.status === 'closed') throw bad(`${d.code} is closed and can no longer be changed`); };
export function updateDeviation(ctx: Ctx, id: number, patch: DeviationInput) {
  return tx(ctx.db, () => {
    const before = getRow(ctx.db, id);
    mustBeOpen(before);
    const title = patch.title !== undefined ? text(patch.title, 200) : before.title;
    if (!title) throw bad('Say in a few words what happened');
    const on = patch.occurred_on ?? before.occurred_on;
    if (!DATE.test(on)) throw bad('The date must be YYYY-MM-DD');
    const severity = String(patch.severity ?? before.severity);
    if (!SEVERITIES.includes(severity)) throw bad('Severity must be minor, major or critical');
    checkLinks(ctx.db, patch);
    const link = (k: (typeof LINKS)[number][0]) => (patch[k] === undefined ? before[k] : patch[k]);
    run(ctx.db, 'UPDATE deviation SET title = ?, description = ?, occurred_on = ?, severity = ?, root_cause = ?, entry_id = ?, equipment_id = ?, protocol_id = ?, sample_id = ?, updated_at = ? WHERE id = ?',
      title, patch.description !== undefined ? text(patch.description, 20_000) : before.description, on, severity, patch.root_cause !== undefined ? text(patch.root_cause, 20_000) : before.root_cause,
      link('entry_id'), link('equipment_id'), link('protocol_id'), link('sample_id'), now(), id);
    audit(ctx, 'update', 'deviation', id, before, getRow(ctx.db, id));
    return getDeviation(ctx.db, id);
  });
}

export function addAction(ctx: Ctx, deviationId: number, input: { kind?: string; description?: string; owner_id?: number | null; due_on?: string | null }) {
  const kind = String(input.kind ?? 'corrective');
  if (!ACTION_KINDS.includes(kind)) throw bad('An action is a correction, a corrective action or a preventive action');
  const description = text(input.description, 4000);
  if (!description) throw bad('Say what has to be done');
  const due = input.due_on || null;
  if (due != null && !DATE.test(due)) throw bad('The due date must be YYYY-MM-DD');
  return tx(ctx.db, () => {
    mustBeOpen(getRow(ctx.db, deviationId));
    if (input.owner_id != null && !get(ctx.db, 'SELECT 1 FROM person WHERE id = ? AND active = 1', input.owner_id)) throw notFound('Person');
    const { id } = run(ctx.db, 'INSERT INTO capa_action (deviation_id, kind, description, owner_id, due_on, created_by, created_at) VALUES (?,?,?,?,?,?,?)', deviationId, kind, description, input.owner_id ?? null, due, ctx.actor.id, now());
    audit(ctx, 'add_action', 'deviation', deviationId, null, { action_id: id, kind, description, owner_id: input.owner_id ?? null, due_on: due });
    return getDeviation(ctx.db, deviationId);
  });
}
/** Finish or cancel an action. Both need a line on what was done, or why it is no longer needed. */
export function resolveAction(ctx: Ctx, actionId: number, input: { status?: string; outcome?: string }) {
  const status = String(input.status ?? 'done');
  if (status !== 'done' && status !== 'cancelled') throw bad('An action is finished as done or cancelled');
  const outcome = text(input.outcome, 4000);
  if (!outcome) throw bad(status === 'done' ? 'Say what was done and how you know it worked' : 'Say why the action is no longer needed');
  return tx(ctx.db, () => {
    const a = get<CapaAction>(ctx.db, 'SELECT * FROM capa_action WHERE id = ?', actionId);
    if (!a) throw notFound('Action');
    mustBeOpen(getRow(ctx.db, a.deviation_id));
    if (a.status !== 'open') throw bad('This action is already finished');
    run(ctx.db, 'UPDATE capa_action SET status = ?, outcome = ?, done_at = ?, done_by = ? WHERE id = ?', status, outcome, now(), ctx.actor.name, actionId);
    audit(ctx, status === 'done' ? 'complete_action' : 'cancel_action', 'deviation', a.deviation_id, { action_id: actionId, status: 'open' }, { action_id: actionId, status, outcome });
    return getDeviation(ctx.db, a.deviation_id);
  });
}
/** Close a deviation. An admin signs for it, and from then on nothing about it changes. */
export function closeDeviation(ctx: Ctx, id: number, sign: { password: unknown; comment?: string }) {
  if (ctx.actor.role !== 'admin') throw new AppError(403, 'Only an admin can close a deviation');
  const check = () => {
    const d = getRow(ctx.db, id);
    mustBeOpen(d);
    if (!d.root_cause.trim()) throw bad('Write down the root cause before closing');
    const open = actionsOf(ctx.db, id).filter((a) => a.status === 'open').length;
    if (open) throw bad(`${open} ${open === 1 ? 'action is' : 'actions are'} still open. Finish or cancel ${open === 1 ? 'it' : 'them'} first`);
    return d;
  };
  check();
  authorizeSignature(ctx, sign?.password);
  return tx(ctx.db, () => {
    check();
    run(ctx.db, `UPDATE deviation SET status = 'closed', closed_at = ?, updated_at = ? WHERE id = ?`, now(), now(), id);
    audit(ctx, 'close', 'deviation', id, { status: 'open' }, { status: 'closed' });
    writeSignature(ctx, 'deviation', id, 'approval', sign.comment);
    return getDeviation(ctx.db, id);
  });
}
/** Open actions with their deviation, for the person who owns them or for everyone. */
export function openActions(db: DB, ownerId?: number) {
  return all<{ id: number; deviation_id: number; code: string; title: string; kind: string; description: string; due_on: string | null; owner: string | null; overdue: number }>(db, `
    SELECT a.id, a.deviation_id, d.code, d.title, a.kind, a.description, a.due_on, u.display_name owner, coalesce(a.due_on < date('now'), 0) overdue
    FROM capa_action a JOIN deviation d ON d.id = a.deviation_id LEFT JOIN person u ON u.id = a.owner_id
    WHERE a.status = 'open' AND d.status = 'open' ${ownerId ? 'AND a.owner_id = ?' : ''} ORDER BY a.due_on IS NULL, a.due_on, a.id LIMIT 100`, ...(ownerId ? [ownerId] : []));
}

/* ───────────────────────── change control ───────────────────────── */

export interface ChangeRequest {
  id: number; code: string; protocol_id: number; base_version: number; title: string; reason: string; impact: string; proposed_body_md: string; retraining: number;
  status: 'open' | 'approved' | 'rejected' | 'withdrawn'; requested_by: number | null; requested_by_name: string; requested_at: string;
  decided_by_name: string | null; decided_at: string | null; decision_note: string; protocol_version_id: number | null;
}
const CHANGE_SELECT = `SELECT c.*, p.name protocol, v.version new_version FROM change_request c JOIN protocol p ON p.id = c.protocol_id LEFT JOIN protocol_version v ON v.id = c.protocol_version_id`;
type ChangeRow = ChangeRequest & { protocol: string; new_version: number | null };

export function listChanges(db: DB, opts: { status?: string; protocol_id?: number } = {}) {
  const where: string[] = [], params: unknown[] = [];
  if (opts.status) { where.push('c.status = ?'); params.push(opts.status); }
  if (opts.protocol_id) { where.push('c.protocol_id = ?'); params.push(opts.protocol_id); }
  // the list leaves the proposed text out: it can be long, and the detail has it
  return all<ChangeRow>(db, `${CHANGE_SELECT} ${where.length ? `WHERE ${where.join(' AND ')}` : ''} ORDER BY c.status != 'open', c.id DESC LIMIT 1000`, ...params).map(({ proposed_body_md: _text, ...c }) => c);
}
export function getChange(db: DB, id: number) {
  const c = get<ChangeRow>(db, `${CHANGE_SELECT} WHERE c.id = ?`, id);
  if (!c) throw notFound('Change request');
  const base = get<{ body_md: string }>(db, 'SELECT body_md FROM protocol_version WHERE protocol_id = ? AND version = ?', c.protocol_id, c.base_version);
  const latest = get<{ version: number }>(db, 'SELECT max(version) version FROM protocol_version WHERE protocol_id = ?', c.protocol_id)!.version;
  return { ...c, base_body_md: base?.body_md ?? '', latest_version: latest, signatures: signaturesOf(db, 'change_request', id) as Signature[] };
}
export function requestChange(ctx: Ctx, input: { protocol_id?: number; title?: string; reason?: string; impact?: string; proposed_body_md?: string; retraining?: boolean }) {
  if (ctx.actor.id == null) throw new AppError(403, 'Only a signed-in person can ask for a change');
  const title = text(input.title, 200), reason = text(input.reason, 4000);
  if (!title) throw bad('Give the change a short title');
  if (!reason) throw bad('Say why the change is needed');
  const body = String(input.proposed_body_md ?? '');
  if (!body.trim()) throw bad('Write the proposed text of the protocol');
  return tx(ctx.db, () => {
    const p = get<{ id: number; archived: number }>(ctx.db, 'SELECT id, archived FROM protocol WHERE id = ?', input.protocol_id ?? 0);
    if (!p) throw notFound('Protocol');
    if (p.archived) throw bad('This protocol is archived');
    const latest = get<{ version: number; body_md: string }>(ctx.db, 'SELECT version, body_md FROM protocol_version WHERE protocol_id = ? ORDER BY version DESC LIMIT 1', p.id)!;
    if (latest.body_md === body) throw bad('The proposed text is the same as the current version');
    const { id } = run(ctx.db, 'INSERT INTO change_request (code, protocol_id, base_version, title, reason, impact, proposed_body_md, retraining, requested_by, requested_by_name, requested_at) VALUES (?,?,?,?,?,?,?,?,?,?,?)',
      nextCode(ctx.db, 'change_request', 'CHG'), p.id, latest.version, title, reason, text(input.impact, 4000), body, input.retraining ? 1 : 0, ctx.actor.id, ctx.actor.name, now());
    const c = getChange(ctx.db, id);
    audit(ctx, 'create', 'change_request', id, null, { code: c.code, protocol_id: p.id, base_version: latest.version, title, reason, impact: c.impact, retraining: c.retraining, proposed_body_md: body });
    return c;
  });
}
/**
 * Decide a change request. Rejecting needs a note. Approving is a signature by an admin who did not ask for
 * the change, and it writes the proposed text as the next version of the protocol, approved, in one step.
 */
export function decideChange(ctx: Ctx, id: number, decision: { approve: boolean; note?: string; password?: unknown }) {
  if (ctx.actor.role !== 'admin') throw new AppError(403, 'Only an admin can decide a change request');
  const note = text(decision.note, 2000);
  const check = () => {
    const c = getChange(ctx.db, id);
    if (c.status !== 'open') throw bad(`${c.code} has already been ${c.status}`);
    if (!decision.approve) { if (!note) throw bad('Say why the change is rejected'); return c; }
    if (c.requested_by === ctx.actor.id) throw bad('You asked for this change, so another admin has to approve it');
    if (c.latest_version !== c.base_version) throw bad(`The protocol has moved to version ${c.latest_version} since this change was written against version ${c.base_version}. Withdraw it and ask again from the current text`);
    return c;
  };
  check();
  if (decision.approve) authorizeSignature(ctx, decision.password);
  return tx(ctx.db, () => {
    const c = check();
    let versionId: number | null = null;
    if (decision.approve) {
      const p = addProtocolVersion(ctx, c.protocol_id, { body_md: c.proposed_body_md, change_note: `${c.code}: ${c.title}` }, { change: c.code, retrain: !!c.retraining });
      versionId = p.versions[0]!.id;
    }
    run(ctx.db, 'UPDATE change_request SET status = ?, decided_by_name = ?, decided_at = ?, decision_note = ?, protocol_version_id = ? WHERE id = ?', decision.approve ? 'approved' : 'rejected', ctx.actor.name, now(), note, versionId, id);
    audit(ctx, decision.approve ? 'approve' : 'reject', 'change_request', id, { status: 'open' }, { status: decision.approve ? 'approved' : 'rejected', note: note || undefined, protocol_version_id: versionId ?? undefined });
    if (decision.approve) {
      writeSignature(ctx, 'change_request', id, 'approval', note);
      writeSignature(ctx, 'protocol_version', versionId!, 'approval', `Approved through ${c.code}`);
    }
    return getChange(ctx.db, id);
  });
}
/** The person who asked can take the request back while nobody has decided it. */
export function withdrawChange(ctx: Ctx, id: number) {
  return tx(ctx.db, () => {
    const c = getChange(ctx.db, id);
    if (c.status !== 'open') throw bad(`${c.code} has already been ${c.status}`);
    if (c.requested_by !== ctx.actor.id && ctx.actor.role !== 'admin') throw new AppError(403, 'Only the person who asked, or an admin, can withdraw a change request');
    run(ctx.db, `UPDATE change_request SET status = 'withdrawn', decided_by_name = ?, decided_at = ? WHERE id = ?`, ctx.actor.name, now(), id);
    audit(ctx, 'withdraw', 'change_request', id, { status: 'open' }, { status: 'withdrawn' });
    return getChange(ctx.db, id);
  });
}
