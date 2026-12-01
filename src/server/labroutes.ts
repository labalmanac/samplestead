import { Context, Hono } from 'hono';
import { Ctx, history } from './audit.js';
import { User } from './auth.js';
import { AppError, DB, bad, get } from './db.js';
import { addSchedule, createEquipment, dueSchedules, getEquipment, listEquipment, logEquipmentEvent, updateEquipment, updateSchedule } from './equipment.js';
import { importInstrumentFile, previewInstrumentFile } from './instrument.js';
import { addAction, closeDeviation, decideChange, getChange, getDeviation, listChanges, listDeviations, openActions, raiseDeviation, requestChange, resolveAction, updateDeviation, withdrawChange } from './quality.js';
import { expiringTraining, listTraining, recordTraining, trainingMatrix, withdrawTraining } from './training.js';

type Env = { Variables: { user: User; ctx: Ctx } };
export interface LabRouteHelpers {
  db: DB;
  num: (v: string | undefined, label?: string) => number;
  body: <T = Record<string, unknown>>(c: Context) => Promise<T>;
}
type Obj = Record<string, unknown>;

/** What the lab workflow records add to the Today page. */
export function labToday(db: DB, user: { id: number; role: string }) {
  return {
    equipment_due: dueSchedules(db, 30),
    training_expiring: expiringTraining(db, 30, user.role === 'admin' ? undefined : user.id),
    my_actions: openActions(db, user.id),
    open_deviations: get<{ n: number }>(db, `SELECT count(*) n FROM deviation WHERE status = 'open'`)!.n,
    changes_to_decide: user.role === 'admin' ? listChanges(db, { status: 'open' }).filter((c) => c.requested_by !== user.id).map((c) => ({ id: c.id, code: c.code, title: c.title, protocol: c.protocol, requested_by_name: c.requested_by_name })) : [],
  };
}

/** Routes for equipment, training, deviations, change control and instrument files. All of them need a signed-in person. */
export function registerLabRoutes(api: Hono<Env>, h: LabRouteHelpers): void {
  const { db, num, body } = h;
  const id = (c: Context, name = 'id') => num(c.req.param(name));
  const optional = (v: unknown, label: string) => (v == null || v === '' ? null : num(String(v), label));

  /* equipment */
  api.get('/equipment', (c) => c.json(listEquipment(db, { retired: c.req.query('retired') === '1' })));
  api.get('/equipment/due', (c) => c.json(dueSchedules(db, Number(c.req.query('days')) || 30)));
  api.post('/equipment', async (c) => c.json(createEquipment(c.get('ctx'), await body(c))));
  api.get('/equipment/:id', (c) => c.json({ ...getEquipment(db, id(c)), history: history(db, 'equipment', id(c)).slice(0, 100) }));
  api.patch('/equipment/:id', async (c) => c.json(updateEquipment(c.get('ctx'), id(c), await body(c))));
  api.post('/equipment/:id/schedules', async (c) => c.json(addSchedule(c.get('ctx'), id(c), await body(c))));
  api.patch('/equipment/schedules/:id', async (c) => c.json(updateSchedule(c.get('ctx'), id(c), await body(c))));
  api.post('/equipment/:id/events', async (c) => c.json(logEquipmentEvent(c.get('ctx'), id(c), await body(c))));

  /* training */
  api.get('/training', (c) => c.json(listTraining(db, { user_id: optional(c.req.query('user_id'), 'person') ?? undefined, protocol_id: optional(c.req.query('protocol_id'), 'protocol') ?? undefined })));
  api.get('/training/matrix', (c) => c.json(trainingMatrix(db)));
  api.post('/training', async (c) => {
    const b = await body<Obj & { password?: string; comment?: string }>(c);
    return c.json(recordTraining(c.get('ctx'), b as never, { password: b.password, comment: b.comment }));
  });
  api.post('/training/:id/withdraw', async (c) => c.json(withdrawTraining(c.get('ctx'), id(c), (await body(c)).reason)));

  /* deviations and their actions */
  api.get('/deviations', (c) => c.json(listDeviations(db, { status: c.req.query('status') || undefined })));
  api.post('/deviations', async (c) => c.json(raiseDeviation(c.get('ctx'), await body(c))));
  api.get('/deviations/:id', (c) => c.json(getDeviation(db, id(c))));
  api.patch('/deviations/:id', async (c) => c.json(updateDeviation(c.get('ctx'), id(c), await body(c))));
  api.post('/deviations/:id/actions', async (c) => c.json(addAction(c.get('ctx'), id(c), await body(c))));
  api.post('/deviations/actions/:id/resolve', async (c) => c.json(resolveAction(c.get('ctx'), id(c), await body(c))));
  api.post('/deviations/:id/close', async (c) => {
    const b = await body<{ password?: string; comment?: string }>(c);
    return c.json(closeDeviation(c.get('ctx'), id(c), { password: b.password, comment: b.comment }));
  });
  api.get('/actions', (c) => c.json(openActions(db, c.req.query('mine') === '1' ? c.get('user').id : undefined)));

  /* change control */
  api.get('/changes', (c) => c.json(listChanges(db, { status: c.req.query('status') || undefined, protocol_id: optional(c.req.query('protocol_id'), 'protocol') ?? undefined })));
  api.post('/changes', async (c) => c.json(requestChange(c.get('ctx'), await body(c))));
  api.get('/changes/:id', (c) => c.json(getChange(db, id(c))));
  api.post('/changes/:id/approve', async (c) => {
    const b = await body<{ password?: string; note?: string }>(c);
    return c.json(decideChange(c.get('ctx'), id(c), { approve: true, password: b.password, note: b.note }));
  });
  api.post('/changes/:id/reject', async (c) => c.json(decideChange(c.get('ctx'), id(c), { approve: false, note: String((await body(c)).note ?? '') })));
  api.post('/changes/:id/withdraw', (c) => c.json(withdrawChange(c.get('ctx'), id(c))));

  /* an instrument file, attached to an entry and read into a result set */
  api.post('/entries/:id/instrument-file', async (c) => {
    const form = await c.req.parseBody();
    const file = form.file, layout = form.layout;
    if (!(file instanceof File)) throw bad('No file was sent');
    const limit = 50 * 1024 * 1024;
    if (file.size > limit || (layout instanceof File && layout.size > limit)) throw new AppError(413, 'Files are limited to 50 MB');
    const field = (k: string) => (typeof form[k] === 'string' ? (form[k] as string) : c.req.query(k) ?? '');
    const input = {
      filename: file.name || 'file', mime: file.type || 'application/octet-stream', bytes: Buffer.from(await file.arrayBuffer()),
      equipment_id: optional(field('equipment_id'), 'equipment'), name: field('name'), assay: field('assay'), analyte: field('analyte'), unit: field('unit'), run_date: field('run_date') || null,
      layout: layout instanceof File ? { filename: layout.name || 'layout', bytes: Buffer.from(await layout.arrayBuffer()) } : null,
    };
    if (field('dry_run') === '1') return c.json(previewInstrumentFile(input));
    return c.json(importInstrumentFile(c.get('ctx'), id(c), input));
  });
}
