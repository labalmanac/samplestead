import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { afterAll, beforeAll, describe, expect, it } from 'vitest';
import { createApp } from '../src/server/api.js';
import { verifyAudit } from '../src/server/audit.js';
import { DB, openDb } from '../src/server/db.js';
import { backupIfDue, listBackups, makeBackup } from '../src/server/extras.js';
import { QueryRunner } from '../src/server/queryrunner.js';

let db: DB, runner: QueryRunner, dataDir: string, app: ReturnType<typeof createApp>;
const jar: Record<string, string> = {};
let who = 'demo';

beforeAll(() => {
  dataDir = fs.mkdtempSync(path.join(os.tmpdir(), 'samplestead-extras-'));
  const file = path.join(dataDir, 'lab.db');
  db = openDb(file);
  runner = new QueryRunner(file);
  app = createApp({ db, dataDir, runner, llmOverride: null });
});
afterAll(async () => { await runner.close(); db.close(); fs.rmSync(dataDir, { recursive: true, force: true }); });

async function req(method: string, url: string, body?: unknown) {
  const headers: Record<string, string> = { host: 'localhost', ...(method !== 'GET' ? { 'x-samplestead': '1', origin: 'http://localhost' } : {}), ...(jar[who] ? { cookie: jar[who] } : {}) };
  if (body !== undefined) headers['content-type'] = 'application/json';
  const res = await app.request(`http://localhost/api${url}`, { method, headers, body: body === undefined ? undefined : JSON.stringify(body) });
  const set = res.headers.get('set-cookie');
  if (set && set.includes('samplestead_session=') && !/Max-Age=0/i.test(set)) jar[who] = set.split(';')[0];
  const text = await res.text();
  let data: any = text;
  try { data = JSON.parse(text); } catch { /* not JSON */ }
  return { status: res.status, data };
}
const sampleByName = async (name: string) => (await req('GET', `/samples?limit=5&q=${encodeURIComponent(name)}`)).data.rows.find((r: any) => r.name === name);

describe('daily lab features', () => {
  it('loads the demo lab and a second person', async () => {
    expect((await req('POST', '/setup', { demo: true })).status).toBe(200);
    expect((await req('POST', '/users', { username: 'rev', display_name: 'Rita Reviewer', password: 'long enough pw', role: 'member' })).status).toBe(200);
    who = 'rev';
    expect((await req('POST', '/login', { username: 'rev', password: 'long enough pw' })).status).toBe(200);
    who = 'demo';
  });

  it('shows what needs attention today', async () => {
    const t = (await req('GET', '/today')).data;
    expect(t.counts.samples).toBeGreaterThan(20);
    expect(t.expired.length).toBeGreaterThan(0);
    expect(t.low_stock.some((x: any) => x.name === 'Lipofectamine 3000' && x.order_status === 'requested')).toBe(true);
    expect(t.open_orders.length).toBe(3);
    expect(t.recent.length).toBeGreaterThan(0);
  });

  it('logs use, takes it out of the stock and depletes at zero', async () => {
    const lipo = await sampleByName('Lipofectamine 3000');
    expect((await req('POST', `/samples/${lipo.id}/events`, { kind: 'use', amount: 5 })).status).toBe(400);
    expect((await req('POST', `/samples/${lipo.id}/events`, { kind: 'use', amount: -1 })).status).toBe(400);
    const r = await req('POST', `/samples/${lipo.id}/events`, { kind: 'use', amount: 0.1, note: 'transfection' });
    expect(r.status).toBe(200);
    expect(r.data.sample.quantity).toBeCloseTo(0.2);
    const rest = await req('POST', `/samples/${lipo.id}/events`, { kind: 'use', amount: 0.2 });
    expect(rest.data.sample.quantity).toBe(0);
    expect(rest.data.sample.status).toBe('depleted');
    const log = (await req('GET', `/samples/${lipo.id}/events`)).data;
    expect(log.events.map((e: any) => e.kind)).toEqual(['use', 'use']);
    expect(log.events[1].note).toBe('transfection');
    expect((await req('POST', `/samples/${lipo.id}/events`, { kind: 'note', note: ' ' })).status).toBe(400);
  });

  it('counts freeze-thaw cycles, also for a scanned list', async () => {
    const vials = (await req('GET', '/samples?limit=3&q=HEK293')).data.rows.map((r: any) => r.id);
    const before = (await req('GET', `/samples/${vials[0]}/events`)).data.thaw_count;
    expect((await req('POST', '/samples/events', { ids: vials, kind: 'thaw', note: 'batch' })).data).toHaveLength(vials.length);
    expect((await req('GET', `/samples/${vials[0]}/events`)).data.thaw_count).toBe(before + 1);
    expect((await req('POST', '/samples/events', { ids: vials, kind: 'use' })).status).toBe(400);
  });

  it('places a scanned list into the free slots of a box, or moves nothing', async () => {
    const box = (await req('POST', '/locations', { name: 'Tiny box', kind: 'box', grid_rows: 1, grid_cols: 2 })).data;
    const ids = (await req('GET', '/samples?limit=3&q=HEK293')).data.rows.map((r: any) => r.id);
    const tooMany = await req('POST', '/samples/place', { ids, location_id: box.id });
    expect(tooMany.status).toBe(400);
    expect(tooMany.data.error).toMatch(/2 free slot/);
    expect((await req('GET', `/locations/${box.id}/free`)).data).toEqual(['A1', 'A2']);
    const ok = await req('POST', '/samples/place', { ids: ids.slice(0, 2), location_id: box.id });
    expect(ok.status).toBe(200);
    expect(ok.data.map((s: any) => s.position).sort()).toEqual(['A1', 'A2']);
    // placing the same samples again keeps their slots
    expect((await req('POST', '/samples/place', { ids: ids.slice(0, 2), location_id: box.id })).status).toBe(200);
    expect((await req('GET', `/locations/${box.id}/free`)).data).toEqual([]);
  });

  it('runs an order from request to a new lot in inventory', async () => {
    const opti = await sampleByName('Opti-MEM');
    expect((await req('POST', '/orders', { sample_id: opti.id })).status).toBe(400); // already on the list
    const open = (await req('GET', '/orders')).data.find((o: any) => o.sample_id === opti.id);
    expect(open.status).toBe('ordered');
    expect(open.supplier).toBe('Gibco');
    const got = await req('POST', `/orders/${open.id}/receive`, { quantity: 2, lot: 'LOT-NEW', expires_on: '2031-01-01' });
    expect(got.status).toBe(200);
    expect(got.data.sample.code).not.toBe(opti.code);
    expect(got.data.sample.lot).toBe('LOT-NEW');
    expect(got.data.sample.fields.catalog_number).toBe(opti.fields.catalog_number);
    expect(got.data.sample.location_id).toBe(opti.location_id);
    expect((await req('POST', `/orders/${open.id}/receive`, {})).status).toBe(400);
    expect((await req('PATCH', `/orders/${open.id}`, { status: 'cancelled' })).status).toBe(400);

    const free = await req('POST', '/orders', { name: 'Pipette tips 200 µL', quantity: 10, unit: 'box' });
    expect(free.status).toBe(200);
    expect((await req('PATCH', `/orders/${free.data.id}`, { status: 'ordered' })).data.status).toBe('ordered');
    const closed = await req('POST', `/orders/${free.data.id}/receive`, {});
    expect(closed.data.sample).toBeNull();
    expect(closed.data.order.status).toBe('received');
    expect((await req('POST', '/orders', { name: '' })).status).toBe(400);
  });

  it('keeps templates by name', async () => {
    const before = (await req('GET', '/templates')).data.length;
    const t = await req('POST', '/templates', { name: 'Western blot', body_md: '## Gel' });
    expect(t.status).toBe(200);
    await req('POST', '/templates', { name: 'Western blot', body_md: '## Gel v2' });
    const list = (await req('GET', '/templates')).data;
    expect(list.length).toBe(before + 1);
    expect(list.find((x: any) => x.name === 'Western blot').body_md).toBe('## Gel v2');
    expect((await req('DELETE', `/templates/${t.data.id}`)).status).toBe(200);
    expect((await req('POST', '/templates', { name: ' ' })).status).toBe(400);
  });

  it('lets a second person, and only a second person, review a locked entry', async () => {
    const e = (await req('POST', '/entries', { title: 'To be reviewed', body_md: 'done' })).data;
    who = 'rev';
    expect((await req('POST', `/entries/${e.id}/review`, {})).status).toBe(400); // not locked yet
    who = 'demo';
    expect((await req('POST', `/entries/${e.id}/lock`, {})).status).toBe(400); // locking is a signature and needs the password
    expect((await req('POST', `/entries/${e.id}/lock`, { password: 'samplestead-demo' })).status).toBe(200);
    expect((await req('POST', `/entries/${e.id}/review`, { password: 'samplestead-demo' })).data.error).toMatch(/someone else/);
    who = 'rev';
    expect((await req('GET', '/today')).data.to_review.some((x: any) => x.id === e.id)).toBe(true);
    expect((await req('POST', `/entries/${e.id}/review`, { comment: 'Looks right', password: 'not my password' })).status).toBe(403);
    expect((await req('POST', `/entries/${e.id}/review`, { comment: 'Looks right', password: 'long enough pw' })).status).toBe(200);
    expect((await req('POST', `/entries/${e.id}/review`, { password: 'long enough pw' })).status).toBe(400); // once per person
    const back = (await req('GET', `/entries/${e.id}`)).data;
    expect(back.reviews).toHaveLength(1);
    expect(back.reviews[0].reviewer_name).toBe('Rita Reviewer');
    expect((await req('GET', '/today')).data.to_review.some((x: any) => x.id === e.id)).toBe(false);
    who = 'demo';
  });

  it('edits a pinned view by hand and refuses a broken one', async () => {
    const board = (await req('GET', '/dashboards')).data[0];
    const pin = (await req('GET', `/dashboards/${board.id}`)).data.views[0];
    const spec = { title: 'Hand written', queries: [{ id: 'q', sql: 'SELECT count(*) n FROM order_item' }], blocks: [{ type: 'stats', query: 'q', tiles: [{ label: 'Orders', field: 'n' }] }] };
    const r = await req('PATCH', `/pins/${pin.id}`, { spec });
    expect(r.status).toBe(200);
    expect(r.data.title).toBe('Hand written');
    expect((await req('PATCH', `/pins/${pin.id}`, { spec: { title: 'x', queries: [{ id: 'q', sql: 'DELETE FROM sample' }], blocks: [] } })).status).toBe(400);
    const run = await req('POST', '/views/run', { spec });
    expect(run.status).toBe(200);
    expect(Number(Object.values(run.data.queries.q.rows[0])[0])).toBeGreaterThan(3);
  });

  it('writes backups, one a day, and prunes old ones', async () => {
    who = 'rev';
    expect((await req('GET', '/backups')).status).toBe(403);
    who = 'demo';
    expect(backupIfDue(db, dataDir)?.file).toMatch(/^lab-\d{4}-\d{2}-\d{2}\.db$/);
    expect(backupIfDue(db, dataDir)).toBeNull();
    const made = await req('POST', '/backups');
    expect(made.status).toBe(200);
    expect((await req('GET', '/backups')).data.backups.length).toBe(2);
    const copy = openDb(path.join(dataDir, 'backups', made.data.file));
    expect((copy.prepare('SELECT count(*) n FROM sample').get() as { n: number }).n).toBeGreaterThan(20);
    copy.close();
    for (let d = 1; d <= 20; d++) fs.writeFileSync(path.join(dataDir, 'backups', `lab-2020-01-${String(d).padStart(2, '0')}.db`), 'x');
    makeBackup(db, dataDir, { keep: 5 });
    expect(listBackups(dataDir)).toHaveLength(5);
    expect(listBackups(dataDir)[0].file).not.toMatch(/2020/); // the newest are the ones kept
  });

  it('keeps the audit chain intact through all of it', () => {
    expect(verifyAudit(db).ok).toBe(true);
    const kinds = (db.prepare(`SELECT DISTINCT action FROM audit WHERE action IN ('use','thaw','review','receive','backup')`).all() as { action: string }[]).map((r) => r.action).sort();
    expect(kinds).toEqual(['backup', 'receive', 'review', 'thaw', 'use']);
  });
});
