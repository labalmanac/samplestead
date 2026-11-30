import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { afterAll, beforeAll, describe, expect, it } from 'vitest';
import { mockClient } from '../src/server/agent/llm.js';
import { createApp } from '../src/server/api.js';
import { DB, openDb } from '../src/server/db.js';
import { QueryRunner } from '../src/server/queryrunner.js';

let db: DB, runner: QueryRunner, dataDir: string, app: ReturnType<typeof createApp>, cookie = '';

beforeAll(() => {
  dataDir = fs.mkdtempSync(path.join(os.tmpdir(), 'samplestead-api-'));
  const file = path.join(dataDir, 'lab.db');
  db = openDb(file);
  runner = new QueryRunner(file);
  const llm = mockClient(({ step }) => (step === 0
    ? { text: '', tool_calls: [{ id: 'a', name: 'show_view', input: { spec: { title: 'Count', queries: [{ id: 'q', sql: 'SELECT count(*) n FROM sample' }], blocks: [{ type: 'stats', query: 'q', tiles: [{ label: 'Samples', field: 'n' }] }] } } }] }
    : { text: 'There it is.', tool_calls: [] }));
  app = createApp({ db, dataDir, runner, llmOverride: llm });
});
afterAll(async () => { await runner.close(); db.close(); fs.rmSync(dataDir, { recursive: true, force: true }); });

async function req(method: string, url: string, body?: unknown, opts: { headers?: Record<string, string>; raw?: boolean; form?: FormData } = {}) {
  const headers: Record<string, string> = { host: 'localhost', ...(method !== 'GET' ? { 'x-samplestead': '1', origin: 'http://localhost' } : {}), ...(cookie ? { cookie } : {}), ...(opts.headers ?? {}) };
  if (body !== undefined) headers['content-type'] = 'application/json';
  const res = await app.request(`http://localhost${url}`, { method, headers, body: opts.form ?? (body === undefined ? undefined : JSON.stringify(body)) });
  const set = res.headers.get('set-cookie');
  if (set && set.includes('samplestead_session=') && !/Max-Age=0/i.test(set)) cookie = set.split(';')[0];
  if (opts.raw) return { status: res.status, res, data: null as never };
  const text = await res.text();
  let data: any = text;
  try { data = JSON.parse(text); } catch { /* not JSON */ }
  return { status: res.status, res, data };
}

describe('the web API', () => {
  it('needs set-up first, then loads the demo lab and signs in', async () => {
    expect((await req('GET', '/api/state')).data.setup_needed).toBe(true);
    expect((await req('GET', '/api/samples')).status).toBe(401);
    const s = await req('POST', '/api/setup', { demo: true });
    expect(s.status).toBe(200);
    expect(cookie).toMatch(/samplestead_session=/);
    const st = (await req('GET', '/api/state')).data;
    expect(st.user.username).toBe('demo');
    expect(st.llm.configured).toBe(true);
    expect((await req('POST', '/api/setup', { demo: true })).status).toBe(409);
  });

  it('refuses changes without the custom header or from another site', async () => {
    expect((await req('POST', '/api/samples', { type_id: 1, name: 'x' }, { headers: { 'x-samplestead': '' } })).status).toBe(403);
    expect((await req('POST', '/api/samples', { type_id: 1, name: 'x' }, { headers: { origin: 'https://evil.example' } })).status).toBe(403);
  });

  it('sets security headers on every response', async () => {
    const r = await req('GET', '/api/state');
    expect(r.res.headers.get('content-security-policy')).toMatch(/script-src 'self'/);
    expect(r.res.headers.get('x-frame-options')).toBe('DENY');
  });

  it('creates, edits, moves and aliquots a sample, with history', async () => {
    const types = (await req('GET', '/api/types')).data as { id: number; name: string }[];
    const cl = types.find((t) => t.name === 'Cell line')!;
    const locs = (await req('GET', '/api/locations')).data as { id: number; name: string; grid_rows: number | null }[];
    const box = locs.find((l) => l.name.startsWith('Box 2'))!;
    const made = await req('POST', '/api/samples', { type_id: cl.id, name: 'U2OS', fields: { species: 'human', passage: 5 }, location_id: box.id, position: 'I9', quantity: 1, unit: 'vial' });
    expect(made.status).toBe(200);
    const id = made.data.id as number;
    expect((await req('POST', '/api/samples', { type_id: cl.id, name: 'clash', location_id: box.id, position: 'I9' })).status).toBe(400);
    expect((await req('PATCH', `/api/samples/${id}`, { fields: { passage: 6 } })).data.fields.passage).toBe(6);
    expect((await req('PATCH', `/api/samples/${id}`, { fields: { passage: 'six' } })).status).toBe(400);
    const kids = (await req('POST', `/api/samples/${id}/aliquot`, { count: 2, quantity_each: 1, unit: 'vial', location_id: box.id })).data;
    expect(kids).toHaveLength(2);
    expect((await req('POST', '/api/samples/move', { moves: [{ id, location_id: box.id, position: 'I8' }] })).status).toBe(200);
    const d = (await req('GET', `/api/samples/${id}`)).data;
    expect(d.position).toBe('I8');
    expect(d.children).toHaveLength(2);
    const h = (await req('GET', `/api/history/sample/${id}`)).data;
    expect(h.length).toBeGreaterThanOrEqual(3);
    expect((await req('GET', '/api/audit/verify')).data.ok).toBe(true);
  });

  it('runs the import wizard end to end', async () => {
    const csv = 'Name,Target,Host,Lot,Expiry\nanti-Tubulin,tubulin,mouse,T1,2027-03-01\nanti-HA,HA tag,rat,H7,2027-06-15\n';
    const form = new FormData();
    form.append('file', new File([csv], 'antibodies.csv', { type: 'text/csv' }));
    const up = await req('POST', '/api/import/upload', undefined, { form });
    expect(up.status).toBe(200);
    expect(up.data.row_count).toBe(2);
    const sug = (await req('POST', '/api/import/samples/suggest', { upload_id: up.data.upload_id })).data;
    expect(sug.type_id).toBeTruthy();
    const plan = (await req('POST', '/api/import/samples/plan', { upload_id: up.data.upload_id, type_id: sug.type_id, mapping: sug.mapping })).data;
    expect(plan.valid).toBe(2);
    const done = await req('POST', '/api/import/samples/apply', { upload_id: up.data.upload_id, type_id: sug.type_id, mapping: sug.mapping });
    expect(done.data.created).toBe(2);
    const found = (await req('GET', '/api/samples?q=anti-HA')).data;
    expect(found.total).toBe(1);
  });

  it('exports CSV, the full JSON and an .eln archive', async () => {
    const csv = await req('GET', '/api/export/samples.csv');
    expect(csv.status).toBe(200);
    expect(String(csv.data)).toContain('CL-0001');
    const eln = await req('GET', '/api/export/all.eln', undefined, { raw: true });
    const bytes = new Uint8Array(await eln.res.arrayBuffer());
    expect(bytes[0]).toBe(0x50);
    const backup = await req('GET', '/api/export/backup.db', undefined, { raw: true });
    expect(new TextDecoder().decode(new Uint8Array(await backup.res.arrayBuffer()).slice(0, 15))).toBe('SQLite format 3');
  });

  it('answers a question over server-sent events and keeps the conversation', async () => {
    const r = await req('POST', '/api/ask', { question: 'How many samples?' }, { raw: true });
    const text = await r.res.text();
    expect(text).toContain('event: step');
    const done = JSON.parse(text.split('event: done\ndata: ')[1].split('\n')[0]);
    expect(done.views[0].queries.q.rows[0][0]).toBeGreaterThan(50);
    const conv = (await req('GET', `/api/conversations/${done.conversation_id}`)).data;
    expect(conv.messages[1].views[0].spec.title).toBe('Count');
    const dash = (await req('GET', '/api/dashboards')).data[0];
    const pin = await req('POST', `/api/dashboards/${dash.id}/pins`, { spec: done.views[0].spec });
    expect(pin.status).toBe(200);
    expect((await req('POST', `/api/dashboards/${dash.id}/pins`, { spec: { title: 'bad', blocks: [] } })).status).toBe(400);
  });

  it('never returns the saved model key, and keeps members out of admin pages', async () => {
    const put = await req('PUT', '/api/settings/llm', { provider: 'anthropic', api_key: 'sk-test-secret-123' });
    expect(put.data.has_api_key).toBe(true);
    expect(JSON.stringify(put.data)).not.toContain('sk-test-secret-123');
    expect(JSON.stringify((await req('GET', '/api/audit?limit=5')).data)).not.toContain('sk-test-secret-123');
    const view = await req('POST', '/api/views/run', { spec: { title: 'x', queries: [{ id: 'q', sql: 'SELECT * FROM app_setting' }], blocks: [{ type: 'table', query: 'q' }] } });
    expect(view.data.queries.q.error).toBeTruthy();
    const admin = cookie;
    await req('POST', '/api/users', { username: 'sam', display_name: 'Sam', password: 'long enough pw', role: 'member' });
    cookie = '';
    await req('POST', '/api/login', { username: 'sam', password: 'long enough pw' });
    expect((await req('GET', '/api/settings/llm')).status).toBe(403);
    expect((await req('GET', '/api/export/backup.db')).status).toBe(403);
    expect((await req('POST', '/api/types', { name: 'X', prefix: 'XX' })).status).toBe(403);
    cookie = admin;
  });

  it('serves attachments so that a browser cannot run them', async () => {
    const entry = (await req('POST', '/api/entries', { title: 'With file', body_md: 'x' })).data;
    const form = new FormData();
    form.append('file', new File(['<script>alert(1)</script>'], 'page.html', { type: 'text/html' }));
    const a = (await req('POST', `/api/attachments?owner_kind=entry&owner_id=${entry.id}`, undefined, { form })).data;
    const got = await req('GET', `/api/attachments/${a.id}`, undefined, { raw: true });
    expect(got.res.headers.get('content-type')).toBe('application/octet-stream');
    expect(got.res.headers.get('content-disposition')).toMatch(/^attachment/);
    expect(got.res.headers.get('content-security-policy')).toMatch(/sandbox/);
  });

  it('locks an entry for good', async () => {
    const e = (await req('POST', '/api/entries', { title: 'Lock me', body_md: 'final' })).data;
    expect((await req('POST', `/api/entries/${e.id}/lock`, { password: 'samplestead-demo' })).status).toBe(200);
    expect((await req('PATCH', `/api/entries/${e.id}`, { body_md: 'changed' })).status).toBeGreaterThanOrEqual(400);
  });
});
