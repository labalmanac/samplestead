import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { afterAll, beforeAll, describe, expect, it } from 'vitest';
import { ask } from '../src/server/agent/agent.js';
import { DEMO_ANSWERS } from '../src/server/agent/demo-answers.js';
import { mockClient } from '../src/server/agent/llm.js';
import { listProposals } from '../src/server/agent/proposals.js';
import { findRecording, loadRecordings, parseRecordings, recordingClient, replayClient } from '../src/server/agent/replay.js';
import { createApp } from '../src/server/api.js';
import { Ctx } from '../src/server/audit.js';
import { DB, all, get, openDb } from '../src/server/db.js';
import { QueryRunner } from '../src/server/queryrunner.js';
import { DEMO_PASSWORD, DEMO_USER, seedDemo } from '../src/server/seed.js';

let db: DB, runner: QueryRunner, dataDir: string, ctx: Ctx;
const deps = () => ({ db, runner, dataDir });

beforeAll(() => {
  dataDir = fs.mkdtempSync(path.join(os.tmpdir(), 'samplestead-replay-'));
  const file = path.join(dataDir, 'lab.db');
  db = openDb(file);
  seedDemo(db, dataDir);
  runner = new QueryRunner(file);
  const u = get<{ id: number; display_name: string }>(db, `SELECT id, display_name FROM auth_user WHERE username = 'demo'`)!;
  ctx = { db, actor: { id: u.id, name: u.display_name, role: 'admin' }, via: 'user', dataDir };
});
afterAll(async () => { await runner.close(); db.close(); fs.rmSync(dataDir, { recursive: true, force: true }); });

describe('recorded answers on the demo lab', () => {
  const client = replayClient(DEMO_ANSWERS);

  it.each(DEMO_ANSWERS.map((r) => [r.question, r] as const))('replays cleanly: %s', async (question, rec) => {
    const r = await ask(deps(), ctx, client, { question, persist: false });
    // every recorded tool call must still work against the lab the seed builds
    expect(r.steps.filter((s) => !s.ok)).toEqual([]);
    expect(r.steps.map((s) => s.tool)).toEqual(rec.turns.flatMap((t) => (t.tool_calls ?? []).map((c) => c.name)));
    expect(r.stopped).toBeUndefined();
    expect(r.text).toBe(rec.turns.at(-1)!.text!.replace(/\s+$/, ''));
    expect(r.text).not.toContain('record not found');
    expect(r.model).toBe('recorded answers');
    expect(r.views.length + r.proposals.length).toBeGreaterThan(0);
    // the rows come from the database, and no query of a shown view is empty
    for (const v of r.views) for (const q of Object.values(v.queries)) { expect(q.error).toBeUndefined(); expect(q.row_count).toBeGreaterThan(0); }
  });

  it('covers the box, dose-response, lineage and proposal examples', async () => {
    const blocks = new Set<string>(), tools = new Set<string>();
    for (const r of DEMO_ANSWERS) for (const t of r.turns) for (const c of t.tool_calls ?? []) {
      tools.add(c.name);
      for (const b of ((c.input as { spec?: { blocks?: { type: string }[] } }).spec?.blocks ?? [])) blocks.add(b.type);
    }
    for (const b of ['box', 'dose_response', 'lineage', 'table', 'chart', 'plate', 'timeline', 'stats', 'record']) expect(blocks, b).toContain(b);
    expect(tools).toContain('propose_change');
  });

  it('fits the planted IC50 values when the dose-response answer is replayed', async () => {
    const r = await ask(deps(), ctx, client, { question: 'Fit the dose-response curves from the latest viability screen', persist: false });
    const fits = r.views[0].blocks.flatMap((b) => ((b as { fits?: { group: string; ok: boolean; ic50?: number }[] })?.fits ?? []));
    const stauro = fits.find((f) => f.group === 'Staurosporine')!;
    expect(stauro.ok).toBe(true);
    expect(stauro.ic50! / 0.012).toBeGreaterThan(0.67);
    expect(stauro.ic50! / 0.012).toBeLessThan(1.5);
  });

  it('files a proposal that waits for a person and changes nothing', async () => {
    const before = get<{ status: string }>(db, `SELECT status FROM sample WHERE code = 'CL-0003'`)!.status;
    const r = await ask(deps(), ctx, client, { question: 'Mark CL-0003 as depleted' });
    expect(r.proposals).toHaveLength(1);
    expect(r.proposals[0].status).toBe('pending');
    expect(get<{ status: string }>(db, `SELECT status FROM sample WHERE code = 'CL-0003'`)!.status).toBe(before);
    expect(listProposals(db, ctx.actor.id!, 'pending').some((p) => p.id === r.proposals[0].id)).toBe(true);
  });

  it('matches a reworded question and refuses to guess at an unknown one', async () => {
    expect(findRecording(DEMO_ANSWERS, 'where are the hek293 vials?')?.question).toBe(DEMO_ANSWERS[0].question);
    expect(findRecording(DEMO_ANSWERS, 'Which reagents have expired?')?.question).toMatch(/reagents/);
    expect(findRecording(DEMO_ANSWERS, 'Which zebrafish samples do we have?')).toBeNull();
    expect(findRecording(DEMO_ANSWERS, 'Where are the HeLa vials?')).toBeNull();
    const r = await ask(deps(), ctx, client, { question: 'Which zebrafish samples do we have?', persist: false });
    expect(r.views).toEqual([]);
    expect(r.steps).toEqual([]);
    expect(r.text).toContain('recorded answers');
    expect(r.text).toContain(DEMO_ANSWERS[0].question);
  });
});

describe('the demo seed', () => {
  it('has data for every screen', () => {
    const n = (sql: string) => get<{ n: number }>(db, `SELECT count(*) n FROM ${sql}`)!.n;
    expect(n('sample')).toBeGreaterThan(60);
    expect(n(`location WHERE kind = 'freezer'`)).toBeGreaterThanOrEqual(2);
    expect(n('location WHERE grid_rows IS NOT NULL')).toBeGreaterThanOrEqual(5);
    expect(n('entry')).toBeGreaterThanOrEqual(11);
    expect(n('protocol')).toBeGreaterThanOrEqual(3);
    expect(n('result_set')).toBeGreaterThanOrEqual(3);
    expect(n('result WHERE well IS NOT NULL')).toBeGreaterThan(100);
    expect(n('sample_event')).toBeGreaterThanOrEqual(4);
    expect(n('entry_review')).toBeGreaterThanOrEqual(1);
    expect(all(db, 'SELECT DISTINCT status FROM order_item').map((r) => r.status).sort()).toEqual(['ordered', 'received', 'requested']);
    // a family tree three levels deep: master stock, thawed vial, the pool derived from it
    expect(n(`sample c JOIN sample p ON p.id = c.parent_id JOIN sample g ON g.id = p.parent_id WHERE g.code = 'CL-0001'`)).toBeGreaterThanOrEqual(1);
  });
});

describe('the Ask page of the demo lab with no model connected', () => {
  it('reports replay mode with its questions, and answers over the API', async () => {
    const saved = { ...process.env };
    for (const k of Object.keys(process.env)) if (k.startsWith('SAMPLESTEAD_LLM_')) delete process.env[k];
    try {
      const app = createApp({ db, dataDir, runner });
      const login = await app.request('/api/login', { method: 'POST', headers: { 'content-type': 'application/json', 'x-samplestead': '1' }, body: JSON.stringify({ username: DEMO_USER, password: DEMO_PASSWORD }) });
      expect(login.status).toBe(200);
      const cookie = login.headers.get('set-cookie')!.split(';')[0];
      const state = await (await app.request('/api/state', { headers: { cookie } })).json() as { llm: { configured: boolean; replay: boolean; local: boolean; provider: string; examples: string[] } };
      expect(state.llm).toMatchObject({ configured: true, replay: true, local: true, provider: 'none' });
      expect(state.llm.examples).toEqual(DEMO_ANSWERS.map((r) => r.question));
      const res = await app.request('/api/ask', { method: 'POST', headers: { 'content-type': 'application/json', 'x-samplestead': '1', cookie }, body: JSON.stringify({ question: DEMO_ANSWERS[0].question }) });
      const body = await res.text();
      expect(body).toContain('event: done');
      expect(body).toContain('HEK293 vials in storage');
    } finally { Object.assign(process.env, saved); }
  });

  it('stays off for a lab that is not the demo lab', async () => {
    const saved = { ...process.env };
    for (const k of Object.keys(process.env)) if (k.startsWith('SAMPLESTEAD_LLM_')) delete process.env[k];
    const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'samplestead-replay-own-'));
    const own = openDb(path.join(dir, 'lab.db'));
    const r2 = new QueryRunner(path.join(dir, 'lab.db'));
    const app = createApp({ db: own, dataDir: dir, runner: r2 });
    await app.request('/api/setup', { method: 'POST', headers: { 'content-type': 'application/json', 'x-samplestead': '1' }, body: JSON.stringify({ username: 'ada', display_name: 'Ada', password: 'correct horse battery' }) });
    const setup = await app.request('/api/login', { method: 'POST', headers: { 'content-type': 'application/json', 'x-samplestead': '1' }, body: JSON.stringify({ username: 'ada', password: 'correct horse battery' }) });
    const state = await (await app.request('/api/state', { headers: { cookie: setup.headers.get('set-cookie')!.split(';')[0] } })).json() as { user: unknown; llm: { configured: boolean; replay: boolean } };
    expect(state.user).toBeTruthy();
    expect(state.llm).toMatchObject({ configured: false, replay: false });
    Object.assign(process.env, saved);
    await r2.close(); own.close(); fs.rmSync(dir, { recursive: true, force: true });
  });
});

describe('recording a model', () => {
  it('writes the turns of a finished answer to a file that replays the same way', async () => {
    const file = path.join(dataDir, 'recorded.json');
    const model = mockClient(({ step }) => {
      if (step === 0) return { text: '', tool_calls: [{ id: 'a', name: 'run_sql', input: { sql: 'SELECT count(*) AS n FROM sample' } }] };
      if (step === 1) return { text: '', tool_calls: [{ id: 'b', name: 'show_view', input: { spec: { title: 'Count', queries: [{ id: 'q', sql: 'SELECT count(*) AS n FROM sample' }], blocks: [{ type: 'stats', query: 'q', tiles: [{ label: 'Samples', field: 'n' }] }] } } }] };
      return { text: 'The tile counts every sample.', tool_calls: [] };
    });
    const live = await ask(deps(), ctx, recordingClient(model, file), { question: 'How many samples are there?', persist: false });
    const saved = loadRecordings(file);
    expect(saved).toHaveLength(1);
    expect(saved[0].turns.map((t) => (t.tool_calls ?? []).map((c) => c.name))).toEqual([['run_sql'], ['show_view'], []]);
    const again = await ask(deps(), ctx, replayClient(saved), { question: 'how many samples are there', persist: false });
    expect(again.text).toBe(live.text);
    expect(again.views[0].spec).toEqual(live.views[0].spec);
    // asking again replaces the recording instead of adding a second one
    await ask(deps(), ctx, recordingClient(model, file), { question: 'How many samples are there?', persist: false });
    expect(loadRecordings(file)).toHaveLength(1);
  });

  it('rejects a file that is not a list of recordings', () => {
    expect(() => parseRecordings({})).toThrow(/JSON array/);
    expect(() => parseRecordings([{ question: 'x', turns: [] }])).toThrow(/at least one turn/);
  });
});
