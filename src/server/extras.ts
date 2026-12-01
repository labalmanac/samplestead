import fs from 'node:fs';
import path from 'node:path';
import { Ctx, audit } from './audit.js';
import { AppError, DB, all, bad, get, notFound, now, run, tx } from './db.js';
import { authorizeSignature, writeSignature } from './signatures.js';
import { checkTrainingForEntry } from './training.js';
import { Sample, createSample, freeSlots, getLocation, getSampleRow, moveSamples, updateSample } from './samples.js';

/* ───────────────────────── use and thaw log ───────────────────────── */

export interface SampleEvent { id: number; sample_id: number; kind: 'use' | 'thaw' | 'note'; amount: number | null; unit: string | null; note: string; actor_name: string; at: string }

/** Record that a sample was used, thawed or commented on. A use takes its amount out of the quantity. */
export function recordEvent(ctx: Ctx, sampleId: number, input: { kind: string; amount?: number | null; note?: string }): { event: SampleEvent; sample: Sample } {
  if (!['use', 'thaw', 'note'].includes(input.kind)) throw bad('Kind must be use, thaw or note');
  const note = String(input.note ?? '').trim().slice(0, 1000);
  if (input.kind === 'note' && !note) throw bad('Write a note first');
  return tx(ctx.db, () => {
    const s = getSampleRow(ctx.db, sampleId);
    let amount: number | null = null;
    if (input.kind === 'use') {
      amount = Number(input.amount);
      if (!Number.isFinite(amount) || amount <= 0) throw bad('The amount used must be a positive number');
      if (s.quantity == null) throw bad(`${s.code} has no quantity recorded, so nothing can be taken from it`);
      if (amount > s.quantity + 1e-9) throw bad(`Only ${s.quantity} ${s.unit ?? ''} of ${s.code} is left`.replace(/\s+/g, ' '));
      const left = Math.round((s.quantity - amount) * 1e6) / 1e6;
      updateSample(ctx, s.id, { quantity: left, ...(left === 0 ? { status: 'depleted' } : {}) });
    }
    const { id } = run(ctx.db, 'INSERT INTO sample_event (sample_id, kind, amount, unit, note, actor_id, actor_name, at) VALUES (?,?,?,?,?,?,?,?)',
      s.id, input.kind, amount, amount != null ? s.unit : null, note, ctx.actor.id, ctx.actor.name, now());
    const event = get<SampleEvent>(ctx.db, 'SELECT * FROM sample_event WHERE id = ?', id)!;
    audit(ctx, input.kind, 'sample', s.id, null, { event: input.kind, amount, note: note || undefined });
    return { event, sample: getSampleRow(ctx.db, s.id) };
  });
}
export function listEvents(db: DB, sampleId: number): { events: SampleEvent[]; thaw_count: number } {
  const events = all<SampleEvent>(db, 'SELECT * FROM sample_event WHERE sample_id = ? ORDER BY id DESC LIMIT 200', sampleId);
  return { events, thaw_count: get<{ n: number }>(db, `SELECT count(*) n FROM sample_event WHERE sample_id = ? AND kind = 'thaw'`, sampleId)!.n };
}

/** Put a list of samples into a location. In a box they take the free slots in order. All or nothing. */
export function placeSamples(ctx: Ctx, ids: number[], locationId: number | null): Sample[] {
  if (!ids.length || ids.length > 400) throw bad('Choose between 1 and 400 samples');
  if (locationId == null) return moveSamples(ctx, ids.map((id) => ({ id, location_id: null, position: null })));
  const loc = getLocation(ctx.db, locationId);
  if (!loc.grid_rows) return moveSamples(ctx, ids.map((id) => ({ id, location_id: loc.id, position: null })));
  return tx(ctx.db, () => {
    // samples already in this box keep their slot
    const staying = new Set(all<{ id: number }>(ctx.db, `SELECT id FROM sample WHERE location_id = ? AND position IS NOT NULL AND id IN (${ids.map(() => '?').join(',')})`, loc.id, ...ids).map((r) => r.id));
    const moving = ids.filter((id) => !staying.has(id));
    const free = freeSlots(ctx.db, loc.id);
    if (free.length < moving.length) throw bad(`"${loc.name}" has ${free.length} free ${free.length === 1 ? 'slot' : 'slots'}, ${moving.length} needed`);
    return moveSamples(ctx, moving.map((id, i) => ({ id, location_id: loc.id, position: free[i] })));
  });
}

/* ───────────────────────── reagent orders ───────────────────────── */

export interface OrderItem {
  id: number; name: string; sample_id: number | null; supplier: string; catalog_number: string; quantity: number | null; unit: string | null; note: string;
  status: 'requested' | 'ordered' | 'received' | 'cancelled'; requested_by: number | null; requested_at: string; ordered_at: string | null; received_at: string | null; received_sample_id: number | null;
}
const ORDER_SELECT = `SELECT o.*, p.display_name requested_by_name, s.code sample_code, r.code received_code
  FROM order_item o LEFT JOIN person p ON p.id = o.requested_by LEFT JOIN sample s ON s.id = o.sample_id LEFT JOIN sample r ON r.id = o.received_sample_id`;
export function listOrders(db: DB, status?: string) {
  return status ? all(db, `${ORDER_SELECT} WHERE o.status = ? ORDER BY o.id DESC LIMIT 500`, status) : all(db, `${ORDER_SELECT} ORDER BY o.status = 'received', o.status = 'cancelled', o.id DESC LIMIT 500`);
}
const getOrder = (db: DB, id: number): OrderItem => { const o = get<OrderItem>(db, 'SELECT * FROM order_item WHERE id = ?', id); if (!o) throw notFound('Order'); return o; };

export function requestOrder(ctx: Ctx, input: { name?: string; sample_id?: number | null; supplier?: string; catalog_number?: string; quantity?: number | null; unit?: string | null; note?: string }): OrderItem {
  return tx(ctx.db, () => {
    let name = String(input.name ?? '').trim();
    let supplier = String(input.supplier ?? '').trim(), cat = String(input.catalog_number ?? '').trim(), unit = input.unit ?? null;
    if (input.sample_id != null) {
      const s = getSampleRow(ctx.db, input.sample_id);
      name ||= s.name;
      supplier ||= String(s.fields.supplier ?? '');
      cat ||= String(s.fields.catalog_number ?? '');
      unit ??= s.unit;
      if (get(ctx.db, `SELECT 1 FROM order_item WHERE sample_id = ? AND status IN ('requested','ordered')`, s.id)) throw bad(`${s.name} is already on the order list`);
    }
    if (!name) throw bad('Say what to order');
    const q = input.quantity == null || (input.quantity as unknown) === '' ? null : Number(input.quantity);
    if (q != null && (!Number.isFinite(q) || q <= 0)) throw bad('Quantity must be a positive number');
    const { id } = run(ctx.db, 'INSERT INTO order_item (name, sample_id, supplier, catalog_number, quantity, unit, note, requested_by, requested_at) VALUES (?,?,?,?,?,?,?,?,?)',
      name.slice(0, 200), input.sample_id ?? null, supplier.slice(0, 120), cat.slice(0, 120), q, unit, String(input.note ?? '').slice(0, 1000), ctx.actor.id, now());
    const o = getOrder(ctx.db, id);
    audit(ctx, 'create', 'order', id, null, o);
    return o;
  });
}

export function setOrderStatus(ctx: Ctx, id: number, status: 'ordered' | 'cancelled' | 'requested'): OrderItem {
  return tx(ctx.db, () => {
    const before = getOrder(ctx.db, id);
    if (before.status === 'received') throw bad('This order has already been received');
    if (!['ordered', 'cancelled', 'requested'].includes(status)) throw bad('Unknown status');
    run(ctx.db, 'UPDATE order_item SET status = ?, ordered_at = ? WHERE id = ?', status, status === 'ordered' ? now() : before.ordered_at, id);
    const after = getOrder(ctx.db, id);
    audit(ctx, 'update', 'order', id, { status: before.status }, { status: after.status });
    return after;
  });
}

/** Receiving an order books the delivery in as a new lot, copied from the item it restocks. */
export function receiveOrder(ctx: Ctx, id: number, input: { quantity?: number | null; lot?: string | null; expires_on?: string | null; location_id?: number | null; type_id?: number | null }): { order: OrderItem; sample: Sample | null } {
  return tx(ctx.db, () => {
    const o = getOrder(ctx.db, id);
    if (o.status === 'received') throw bad('This order has already been received');
    if (o.status === 'cancelled') throw bad('This order was cancelled');
    let sample: Sample | null = null;
    const src = o.sample_id != null ? getSampleRow(ctx.db, o.sample_id) : null;
    const typeId = src?.type_id ?? input.type_id ?? null;
    if (typeId != null) {
      const fields = src ? src.fields : { ...(o.supplier ? { supplier: o.supplier } : {}), ...(o.catalog_number ? { catalog_number: o.catalog_number } : {}) };
      const loc = input.location_id === undefined ? src?.location_id ?? null : input.location_id;
      const boxed = loc != null && !!getLocation(ctx.db, loc).grid_rows;
      sample = createSample(ctx, {
        type_id: typeId, name: src?.name ?? o.name, fields, location_id: loc, position: boxed ? freeSlots(ctx.db, loc!)[0] ?? null : null,
        quantity: input.quantity ?? o.quantity, unit: o.unit ?? src?.unit ?? null, lot: input.lot || null, expires_on: input.expires_on || null, low_stock_at: src?.low_stock_at ?? null,
        notes: `Received from order ${o.id}.`,
      });
    }
    run(ctx.db, `UPDATE order_item SET status = 'received', received_at = ?, received_sample_id = ? WHERE id = ?`, now(), sample?.id ?? null, id);
    const after = getOrder(ctx.db, id);
    audit(ctx, 'receive', 'order', id, { status: o.status }, { status: 'received', received_sample: sample?.code ?? null });
    return { order: after, sample };
  });
}

/* ───────────────────────── entry templates and reviews ───────────────────────── */

export interface EntryTemplate { id: number; name: string; body_md: string; created_at: string }
export const listTemplates = (db: DB) => all<EntryTemplate>(db, 'SELECT id, name, body_md, created_at FROM entry_template ORDER BY name');
export function saveTemplate(ctx: Ctx, input: { name?: string; body_md?: string }): EntryTemplate {
  const name = String(input.name ?? '').trim().slice(0, 120);
  if (!name) throw bad('Give the template a name');
  const body = String(input.body_md ?? '').slice(0, 100_000);
  return tx(ctx.db, () => {
    const old = get<EntryTemplate>(ctx.db, 'SELECT id, name, body_md, created_at FROM entry_template WHERE name = ?', name);
    if (old) run(ctx.db, 'UPDATE entry_template SET body_md = ? WHERE id = ?', body, old.id);
    const id = old?.id ?? run(ctx.db, 'INSERT INTO entry_template (name, body_md, created_by, created_at) VALUES (?,?,?,?)', name, body, ctx.actor.id, now()).id;
    audit(ctx, old ? 'update' : 'create', 'entry_template', id, old ? { name } : null, { name });
    return get<EntryTemplate>(ctx.db, 'SELECT id, name, body_md, created_at FROM entry_template WHERE id = ?', id)!;
  });
}
export function deleteTemplate(ctx: Ctx, id: number): void {
  const t = get<EntryTemplate>(ctx.db, 'SELECT id, name, body_md, created_at FROM entry_template WHERE id = ?', id);
  if (!t) throw notFound('Template');
  tx(ctx.db, () => { run(ctx.db, 'DELETE FROM entry_template WHERE id = ?', id); audit(ctx, 'delete', 'entry_template', id, { name: t.name }, null); });
}

export interface EntryReview { id: number; entry_id: number; reviewer_id: number; reviewer_name: string; comment: string; created_at: string }
export const listReviews = (db: DB, entryId: number) => all<EntryReview>(db, 'SELECT * FROM entry_review WHERE entry_id = ? ORDER BY id', entryId);
/** A second person signs that they have read a finished entry. The author cannot review their own work. */
export function reviewEntry(ctx: Ctx, entryId: number, sign: { password: unknown; comment?: string }): EntryReview {
  if (ctx.actor.id == null) throw new AppError(403, 'Only a signed-in person can review an entry');
  const comment = sign?.comment;
  const check = () => {
    const e = get<{ status: string; created_by: number | null; protocol_version_id: number | null }>(ctx.db, 'SELECT status, created_by, protocol_version_id FROM entry WHERE id = ?', entryId);
    if (!e) throw notFound('Entry');
    checkTrainingForEntry(ctx, e.protocol_version_id, 'review an entry that follows it');
    if (e.status !== 'locked') throw bad('Only a locked entry can be reviewed. Ask the author to lock it first');
    if (e.created_by === ctx.actor.id) throw bad('You wrote this entry, so someone else has to review it');
    if (get(ctx.db, 'SELECT 1 FROM entry_review WHERE entry_id = ? AND reviewer_id = ?', entryId, ctx.actor.id)) throw bad('You have already reviewed this entry');
  };
  // whether a review is possible at all is settled first, so the password is only asked of someone who may sign
  check();
  authorizeSignature(ctx, sign?.password);
  return tx(ctx.db, () => {
    check();
    const { id } = run(ctx.db, 'INSERT INTO entry_review (entry_id, reviewer_id, reviewer_name, comment, created_at) VALUES (?,?,?,?,?)', entryId, ctx.actor.id, ctx.actor.name, String(comment ?? '').trim().slice(0, 2000), now());
    audit(ctx, 'review', 'entry', entryId, null, { reviewer: ctx.actor.name, comment: String(comment ?? '').trim().slice(0, 200) || undefined });
    writeSignature(ctx, 'entry', entryId, 'review', comment);
    return get<EntryReview>(ctx.db, 'SELECT * FROM entry_review WHERE id = ?', id)!;
  });
}

/* ───────────────────────── today ───────────────────────── */

/** What needs someone's attention, in one read. */
export function today(db: DB, userId: number) {
  const inv = `FROM sample s JOIN sample_type t ON t.id = s.type_id WHERE t.is_inventory = 1 AND s.status NOT IN ('discarded','depleted')`;
  const cols = 's.id, s.code, s.name, s.expires_on, s.quantity, s.unit, s.low_stock_at';
  return {
    counts: get(db, `SELECT
      (SELECT count(*) FROM sample WHERE status != 'discarded') samples,
      (SELECT count(*) FROM entry) entries,
      (SELECT count(*) FROM result_set) result_sets,
      (SELECT count(*) FROM sample WHERE status = 'in_use') in_use`),
    expired: all(db, `SELECT ${cols} ${inv} AND s.expires_on < date('now') ORDER BY s.expires_on LIMIT 50`),
    expiring: all(db, `SELECT ${cols} ${inv} AND s.expires_on >= date('now') AND s.expires_on <= date('now', '+30 days') ORDER BY s.expires_on LIMIT 50`),
    low_stock: all(db, `SELECT ${cols}, (SELECT o.status FROM order_item o WHERE o.sample_id = s.id AND o.status IN ('requested','ordered') LIMIT 1) order_status ${inv} AND s.low_stock_at IS NOT NULL AND s.quantity <= s.low_stock_at ORDER BY s.name LIMIT 50`),
    my_drafts: all(db, `SELECT id, title, entry_date FROM entry WHERE status = 'draft' AND created_by = ? ORDER BY entry_date DESC LIMIT 20`, userId),
    to_review: all(db, `SELECT e.id, e.title, e.entry_date, p.display_name author FROM entry e LEFT JOIN person p ON p.id = e.created_by
      WHERE e.status = 'locked' AND e.created_by != ? AND e.locked_at >= date('now', '-30 days') AND NOT EXISTS (SELECT 1 FROM entry_review r WHERE r.entry_id = e.id) ORDER BY e.locked_at DESC LIMIT 20`, userId),
    proposals: get<{ n: number }>(db, `SELECT count(*) n FROM app_proposal WHERE user_id = ? AND status = 'pending'`, userId)!.n,
    open_orders: all(db, `SELECT id, name, status, quantity, unit FROM order_item WHERE status IN ('requested','ordered') ORDER BY id DESC LIMIT 20`),
    recent: all(db, `SELECT id, at, actor_name, action, entity, entity_id, via FROM audit WHERE entity IN ('sample','entry','protocol','result_set','order','equipment','deviation','change_request') ORDER BY id DESC LIMIT 15`),
  };
}

/* ───────────────────────── backups ───────────────────────── */

export interface BackupInfo { file: string; size: number; at: string }
const backupDir = (dataDir: string) => path.join(dataDir, 'backups');
export function listBackups(dataDir: string): BackupInfo[] {
  const dir = backupDir(dataDir);
  if (!fs.existsSync(dir)) return [];
  return fs.readdirSync(dir).filter((f) => /^lab-\d{4}-\d{2}-\d{2}(-\d{6})?\.db$/.test(f)).map((f) => { const st = fs.statSync(path.join(dir, f)); return { file: f, size: st.size, at: st.mtime.toISOString() }; }).sort((a, b) => b.file.localeCompare(a.file));
}
/** Write a consistent copy of the database into <data>/backups and keep the newest `keep` copies. */
export function makeBackup(db: DB, dataDir: string, opts: { keep?: number; stamp?: boolean } = {}): BackupInfo {
  const dir = backupDir(dataDir);
  fs.mkdirSync(dir, { recursive: true });
  const d = new Date();
  const day = d.toISOString().slice(0, 10);
  const name = opts.stamp ? `lab-${day}-${d.toISOString().slice(11, 19).replace(/:/g, '')}.db` : `lab-${day}.db`;
  const file = path.join(dir, name);
  const tmp = `${file}.tmp`;
  fs.rmSync(tmp, { force: true });
  db.prepare('VACUUM INTO ?').run(tmp);
  fs.renameSync(tmp, file);
  const all_ = listBackups(dataDir);
  for (const old of all_.slice(opts.keep ?? 14)) fs.rmSync(path.join(dir, old.file), { force: true });
  return listBackups(dataDir).find((b) => b.file === name)!;
}
/** Take today's backup if there is none yet. The server calls this at start and then every hour. */
export function backupIfDue(db: DB, dataDir: string): BackupInfo | null {
  const day = new Date().toISOString().slice(0, 10);
  if (listBackups(dataDir).some((b) => b.file.startsWith(`lab-${day}`))) return null;
  if (get<{ n: number }>(db, 'SELECT count(*) n FROM auth_user')!.n === 0) return null;
  return makeBackup(db, dataDir);
}
