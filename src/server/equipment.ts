import { Ctx, audit } from './audit.js';
import { loadSecurity } from './auth.js';
import { AppError, DB, all, bad, get, notFound, now, run, tx } from './db.js';

/**
 * Equipment records.
 *
 * An instrument has a code, a status and any number of schedules: calibration, verification or maintenance,
 * each with an interval and the date it is next due. Work done on the instrument goes into its log, which
 * can only grow. Logging work against a schedule moves the due date on by the interval, and a failed
 * calibration or verification takes the instrument out of service until someone puts it back.
 *
 * A notebook entry names the equipment it used. An instrument that is out of service cannot be named,
 * and a lab can also refuse instruments whose calibration is overdue.
 */

export type EquipmentStatus = 'in_service' | 'out_of_service' | 'retired';
export type ScheduleKind = 'calibration' | 'verification' | 'maintenance';
export type EventKind = ScheduleKind | 'repair' | 'note';
export interface Equipment {
  id: number; code: string; name: string; kind: string; manufacturer: string; model: string; serial: string; location_id: number | null;
  status: EquipmentStatus; notes: string; created_by: number | null; created_at: string; updated_at: string;
}
export interface Schedule { id: number; equipment_id: number; kind: ScheduleKind; name: string; interval_days: number; next_due: string; active: number; created_at: string }
export interface EquipmentEvent {
  id: number; equipment_id: number; schedule_id: number | null; kind: EventKind; performed_on: string; result: 'pass' | 'adjusted' | 'fail' | null;
  performed_by: string; certificate: string; entry_id: number | null; note: string; actor_id: number | null; actor_name: string; at: string;
}
export interface EquipmentInput { code?: string; name?: string; kind?: string; manufacturer?: string; model?: string; serial?: string; location_id?: number | null; notes?: string; status?: string }

const DATE = /^\d{4}-\d{2}-\d{2}$/;
const STATUSES: EquipmentStatus[] = ['in_service', 'out_of_service', 'retired'];
const SCHEDULE_KINDS: ScheduleKind[] = ['calibration', 'verification', 'maintenance'];
const EVENT_KINDS: EventKind[] = [...SCHEDULE_KINDS, 'repair', 'note'];
const text = (v: unknown, max: number) => String(v ?? '').trim().slice(0, max);
const today = () => now().slice(0, 10);
export function addDays(date: string, days: number): string {
  const d = new Date(`${date}T00:00:00Z`);
  d.setUTCDate(d.getUTCDate() + days);
  return d.toISOString().slice(0, 10);
}
function isDate(v: unknown): v is string {
  return typeof v === 'string' && DATE.test(v) && !Number.isNaN(Date.parse(`${v}T00:00:00Z`));
}

const getRow = (db: DB, id: number): Equipment => {
  const e = get<Equipment>(db, 'SELECT * FROM equipment WHERE id = ?', id);
  if (!e) throw notFound('Equipment');
  return e;
};
const DUE = `(SELECT min(s.next_due) FROM equipment_schedule s WHERE s.equipment_id = e.id AND s.active = 1)`;
const CAL_DUE = `(SELECT min(s.next_due) FROM equipment_schedule s WHERE s.equipment_id = e.id AND s.active = 1 AND s.kind = 'calibration')`;

export function listEquipment(db: DB, opts: { retired?: boolean } = {}) {
  return all<Equipment & { location: string | null; next_due: string | null; calibration_due: string | null }>(db, `
    SELECT e.*, l.name location, ${DUE} next_due, ${CAL_DUE} calibration_due
    FROM equipment e LEFT JOIN location l ON l.id = e.location_id ${opts.retired ? '' : `WHERE e.status != 'retired'`} ORDER BY e.code`);
}
export function getEquipment(db: DB, id: number) {
  const e = getRow(db, id);
  return {
    ...e,
    location: e.location_id ? get<{ name: string }>(db, 'SELECT name FROM location WHERE id = ?', e.location_id)?.name ?? null : null,
    schedules: all<Schedule>(db, 'SELECT * FROM equipment_schedule WHERE equipment_id = ? ORDER BY active DESC, next_due', id),
    events: all<EquipmentEvent & { schedule: string | null }>(db, `
      SELECT ev.*, s.name schedule FROM equipment_event ev LEFT JOIN equipment_schedule s ON s.id = ev.schedule_id WHERE ev.equipment_id = ? ORDER BY ev.performed_on DESC, ev.id DESC LIMIT 500`, id),
    entries: all<{ id: number; title: string; entry_date: string; status: string }>(db, `
      SELECT n.id, n.title, n.entry_date, n.status FROM entry_equipment ee JOIN entry n ON n.id = ee.entry_id WHERE ee.equipment_id = ? ORDER BY n.entry_date DESC, n.id DESC LIMIT 50`, id),
    result_sets: all<{ id: number; name: string; run_date: string | null }>(db, 'SELECT id, name, run_date FROM result_set WHERE equipment_id = ? ORDER BY id DESC LIMIT 50', id),
  };
}

function nextCode(db: DB): string {
  const n = get<{ n: number }>(db, 'SELECT coalesce(max(id), 0) + 1 n FROM equipment')!.n;
  return `EQ-${String(n).padStart(4, '0')}`;
}
export function createEquipment(ctx: Ctx, input: EquipmentInput) {
  const name = text(input.name, 200);
  if (!name) throw bad('Give the equipment a name');
  return tx(ctx.db, () => {
    const code = text(input.code, 40) || nextCode(ctx.db);
    if (get(ctx.db, 'SELECT 1 FROM equipment WHERE code = ?', code)) throw bad(`Equipment ${code} already exists`);
    if (input.location_id != null && !get(ctx.db, 'SELECT 1 FROM location WHERE id = ?', input.location_id)) throw notFound('Location');
    const t = now();
    const { id } = run(ctx.db, 'INSERT INTO equipment (code, name, kind, manufacturer, model, serial, location_id, notes, created_by, created_at, updated_at) VALUES (?,?,?,?,?,?,?,?,?,?,?)',
      code, name, text(input.kind, 80), text(input.manufacturer, 120), text(input.model, 120), text(input.serial, 120), input.location_id ?? null, text(input.notes, 4000), ctx.actor.id, t, t);
    audit(ctx, 'create', 'equipment', id, null, getRow(ctx.db, id));
    return getEquipment(ctx.db, id);
  });
}
export function updateEquipment(ctx: Ctx, id: number, patch: EquipmentInput) {
  return tx(ctx.db, () => {
    const before = getRow(ctx.db, id);
    const name = patch.name !== undefined ? text(patch.name, 200) : before.name;
    if (!name) throw bad('Give the equipment a name');
    const status = (patch.status ?? before.status) as EquipmentStatus;
    if (!STATUSES.includes(status)) throw bad('Status must be in service, out of service or retired');
    // taking an instrument out of service, or putting it back, is a decision someone should be able to explain later
    if (status !== before.status && !ctx.reason) throw bad('Give a reason for changing the status. It is kept in the history');
    if (patch.location_id != null && !get(ctx.db, 'SELECT 1 FROM location WHERE id = ?', patch.location_id)) throw notFound('Location');
    const pick = (k: 'kind' | 'manufacturer' | 'model' | 'serial', max: number) => (patch[k] !== undefined ? text(patch[k], max) : before[k]);
    run(ctx.db, 'UPDATE equipment SET name = ?, kind = ?, manufacturer = ?, model = ?, serial = ?, location_id = ?, status = ?, notes = ?, updated_at = ? WHERE id = ?',
      name, pick('kind', 80), pick('manufacturer', 120), pick('model', 120), pick('serial', 120), patch.location_id === undefined ? before.location_id : patch.location_id,
      status, patch.notes !== undefined ? text(patch.notes, 4000) : before.notes, now(), id);
    audit(ctx, 'update', 'equipment', id, before, getRow(ctx.db, id));
    return getEquipment(ctx.db, id);
  });
}

export function addSchedule(ctx: Ctx, equipmentId: number, input: { kind?: string; name?: string; interval_days?: number; next_due?: string }) {
  const kind = String(input.kind ?? '') as ScheduleKind;
  if (!SCHEDULE_KINDS.includes(kind)) throw bad('A schedule is for calibration, verification or maintenance');
  const interval = Number(input.interval_days);
  if (!Number.isInteger(interval) || interval < 1 || interval > 36500) throw bad('The interval must be a whole number of days');
  const due = input.next_due ?? addDays(today(), interval);
  if (!isDate(due)) throw bad('The due date must be YYYY-MM-DD');
  return tx(ctx.db, () => {
    getRow(ctx.db, equipmentId);
    const name = text(input.name, 120) || kind[0]!.toUpperCase() + kind.slice(1);
    const { id } = run(ctx.db, 'INSERT INTO equipment_schedule (equipment_id, kind, name, interval_days, next_due, created_at) VALUES (?,?,?,?,?,?)', equipmentId, kind, name, interval, due, now());
    audit(ctx, 'add_schedule', 'equipment', equipmentId, null, { schedule_id: id, kind, name, interval_days: interval, next_due: due });
    return getEquipment(ctx.db, equipmentId);
  });
}
export function updateSchedule(ctx: Ctx, scheduleId: number, patch: { interval_days?: number; next_due?: string; active?: boolean; name?: string }) {
  return tx(ctx.db, () => {
    const before = get<Schedule>(ctx.db, 'SELECT * FROM equipment_schedule WHERE id = ?', scheduleId);
    if (!before) throw notFound('Schedule');
    const interval = patch.interval_days === undefined ? before.interval_days : Number(patch.interval_days);
    if (!Number.isInteger(interval) || interval < 1 || interval > 36500) throw bad('The interval must be a whole number of days');
    const due = patch.next_due ?? before.next_due;
    if (!isDate(due)) throw bad('The due date must be YYYY-MM-DD');
    // a due date moves on by logging the work. Moving it by hand needs a reason
    if (due !== before.next_due && !ctx.reason) throw bad('Give a reason for moving the due date. It is kept in the history');
    const active = patch.active === undefined ? before.active : patch.active ? 1 : 0;
    run(ctx.db, 'UPDATE equipment_schedule SET name = ?, interval_days = ?, next_due = ?, active = ? WHERE id = ?', patch.name !== undefined ? text(patch.name, 120) || before.name : before.name, interval, due, active, scheduleId);
    const after = get<Schedule>(ctx.db, 'SELECT * FROM equipment_schedule WHERE id = ?', scheduleId)!;
    audit(ctx, 'update_schedule', 'equipment', before.equipment_id, before, after);
    return getEquipment(ctx.db, before.equipment_id);
  });
}

/** Write one line into the instrument's log. Work logged against a schedule moves its due date on. */
export function logEquipmentEvent(ctx: Ctx, equipmentId: number, input: { kind?: string; schedule_id?: number | null; performed_on?: string; result?: string | null; performed_by?: string; certificate?: string; entry_id?: number | null; note?: string }) {
  return tx(ctx.db, () => {
    const eq = getRow(ctx.db, equipmentId);
    const schedule = input.schedule_id == null ? null : get<Schedule>(ctx.db, 'SELECT * FROM equipment_schedule WHERE id = ? AND equipment_id = ?', input.schedule_id, equipmentId);
    if (input.schedule_id != null && !schedule) throw notFound('Schedule');
    const kind = (schedule?.kind ?? String(input.kind ?? '')) as EventKind;
    if (!EVENT_KINDS.includes(kind)) throw bad('Kind must be calibration, verification, maintenance, repair or note');
    const on = input.performed_on ?? today();
    if (!isDate(on)) throw bad('The date must be YYYY-MM-DD');
    if (on > today()) throw bad('Work cannot be logged before it is done');
    const checked = kind === 'calibration' || kind === 'verification';
    const result = input.result || null;
    if (checked && !['pass', 'adjusted', 'fail'].includes(String(result))) throw bad('Say how it went: pass, adjusted or fail');
    if (!checked && result != null) throw bad('Only a calibration or a verification has a result');
    const note = text(input.note, 2000);
    if (kind === 'note' && !note) throw bad('Write a note first');
    if (input.entry_id != null && !get(ctx.db, 'SELECT 1 FROM entry WHERE id = ?', input.entry_id)) throw notFound('Entry');
    const { id } = run(ctx.db, 'INSERT INTO equipment_event (equipment_id, schedule_id, kind, performed_on, result, performed_by, certificate, entry_id, note, actor_id, actor_name, at) VALUES (?,?,?,?,?,?,?,?,?,?,?,?)',
      equipmentId, schedule?.id ?? null, kind, on, result, text(input.performed_by, 200) || ctx.actor.name, text(input.certificate, 200), input.entry_id ?? null, note, ctx.actor.id, ctx.actor.name, now());
    const after: Record<string, unknown> = { event_id: id, kind, performed_on: on, result, certificate: text(input.certificate, 200) || undefined, note: note || undefined };
    if (schedule && result !== 'fail') {
      const next = addDays(on, schedule.interval_days);
      run(ctx.db, 'UPDATE equipment_schedule SET next_due = ? WHERE id = ?', next, schedule.id);
      after.schedule = schedule.name; after.due_before = schedule.next_due; after.next_due = next;
    }
    if (result === 'fail' && eq.status === 'in_service') {
      run(ctx.db, `UPDATE equipment SET status = 'out_of_service', updated_at = ? WHERE id = ?`, now(), equipmentId);
      after.status = 'out_of_service';
    }
    audit(ctx, kind === 'note' ? 'note' : 'log', 'equipment', equipmentId, null, after);
    return getEquipment(ctx.db, equipmentId);
  });
}

export interface DueItem { schedule_id: number; equipment_id: number; code: string; equipment: string; kind: ScheduleKind; name: string; next_due: string; overdue: number }
/** Schedules that are overdue or fall due within `days`, soonest first. */
export function dueSchedules(db: DB, days = 30): DueItem[] {
  return all<DueItem>(db, `
    SELECT s.id schedule_id, e.id equipment_id, e.code, e.name equipment, s.kind, s.name, s.next_due, s.next_due < date('now') overdue
    FROM equipment_schedule s JOIN equipment e ON e.id = s.equipment_id
    WHERE s.active = 1 AND e.status != 'retired' AND s.next_due <= date('now', ?) ORDER BY s.next_due, e.code LIMIT 100`, `+${Math.max(0, Math.floor(days))} days`);
}

/** Refuse equipment that an entry may not name: out of service, retired or, where the lab asks for it, overdue for calibration. */
export function checkEquipmentForEntry(db: DB, ids: number[], entryDate: string): void {
  const strict = loadSecurity(db).require_equipment_in_calibration;
  for (const id of ids) {
    const e = getRow(db, id);
    if (e.status !== 'in_service') throw bad(`${e.code} ${e.name} is ${e.status === 'retired' ? 'retired' : 'out of service'} and cannot be used for an entry`);
    if (!strict) continue;
    const cal = get<{ name: string; next_due: string }>(db, `SELECT name, next_due FROM equipment_schedule WHERE equipment_id = ? AND active = 1 AND kind = 'calibration' AND next_due < ? ORDER BY next_due LIMIT 1`, id, entryDate);
    if (cal) throw bad(`${e.code} ${e.name} was due for calibration on ${cal.next_due}. Log the calibration first, or choose another instrument`);
  }
}
export function entryEquipment(db: DB, entryId: number) {
  return all<{ id: number; code: string; name: string; status: EquipmentStatus; calibration_due: string | null }>(db, `
    SELECT e.id, e.code, e.name, e.status, ${CAL_DUE} calibration_due FROM entry_equipment ee JOIN equipment e ON e.id = ee.equipment_id WHERE ee.entry_id = ? ORDER BY e.code`, entryId);
}
export const adminOnly = (ctx: Ctx, what: string): void => { if (ctx.actor.role !== 'admin') throw new AppError(403, `Only an admin can ${what}`); };
