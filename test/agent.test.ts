import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { afterAll, beforeAll, describe, expect, it } from 'vitest';
import { ask, cleanReply, getConversation, runTool } from '../src/server/agent/agent.js';
import { mockClient } from '../src/server/agent/llm.js';
import { confirmProposal, listProposals, rejectProposal } from '../src/server/agent/proposals.js';
import { Ctx, verifyAudit } from '../src/server/audit.js';
import { DB, get, openDb } from '../src/server/db.js';
import { QueryRunner } from '../src/server/queryrunner.js';
import { seedDemo } from '../src/server/seed.js';

let db: DB, runner: QueryRunner, dataDir: string, ctx: Ctx;
const deps = () => ({ db, runner, dataDir });

beforeAll(() => {
  dataDir = fs.mkdtempSync(path.join(os.tmpdir(), 'samplestead-agent-'));
  const file = path.join(dataDir, 'lab.db');
  db = openDb(file);
  seedDemo(db, dataDir);
  runner = new QueryRunner(file);
  const u = get<{ id: number; display_name: string }>(db, `SELECT id, display_name FROM auth_user WHERE username = 'demo'`)!;
  ctx = { db, actor: { id: u.id, name: u.display_name, role: 'admin' }, via: 'user', dataDir };
});
afterAll(async () => { await runner.close(); db.close(); fs.rmSync(dataDir, { recursive: true, force: true }); });

const call = (name: string, input: unknown, id = 't1') => ({ id, name, input });

describe('the assistant loop', () => {
  it('queries, shows a view and answers, and the view holds database rows', async () => {
    const client = mockClient(({ step }) => {
      if (step === 0) return { text: '', tool_calls: [call('run_sql', { sql: `SELECT count(*) n FROM sample WHERE name LIKE 'HEK293%'` })] };
      if (step === 1) return { text: '', tool_calls: [call('show_view', { spec: { title: 'HEK293 vials', queries: [{ id: 'q', sql: `SELECT code, status FROM sample WHERE name LIKE 'HEK293%' ORDER BY code` }], blocks: [{ type: 'table', query: 'q' }] } })] };
      return { text: 'The table lists every HEK293 vial, starting with [[sample:CL-0001]].', tool_calls: [] };
    });
    const steps: string[] = [];
    const r = await ask(deps(), ctx, client, { question: 'Which HEK293 vials do we have?', onStep: (s) => steps.push(s.tool) });
    expect(steps).toEqual(['run_sql', 'show_view']);
    expect(r.views).toHaveLength(1);
    expect(r.views[0].queries.q.row_count).toBe(18);
    expect(r.text).toContain('[[sample:CL-0001]]');
    const conv = getConversation(db, ctx.actor.id!, r.conversation_id!)!;
    expect(conv.messages).toHaveLength(2);
    // only the spec is stored, never a copy of the rows
    expect(JSON.stringify(conv.messages[1].content.views)).not.toContain('rows');
  });

  it('sends a broken view back to the model with the reason, and shows the fixed one', async () => {
    const seen: string[] = [];
    const client = mockClient(({ step, lastResults }) => {
      if (lastResults[0]) seen.push(lastResults[0].content);
      if (step === 0) return { text: '', tool_calls: [call('show_view', { spec: { title: 'x', queries: [{ id: 'q', sql: 'SELECT code FROM sample' }], blocks: [{ type: 'table', query: 'q', columns: [{ field: 'nope' }] }] } })] };
      if (step === 1) return { text: '', tool_calls: [call('show_view', { spec: { title: 'x', queries: [{ id: 'q', sql: 'SELECT code FROM sample' }], blocks: [{ type: 'table', query: 'q', columns: [{ field: 'code' }] }] } })] };
      return { text: 'Done.', tool_calls: [] };
    });
    const r = await ask(deps(), ctx, client, { question: 'list codes', persist: false });
    expect(seen[0]).toMatch(/no column "nope"/);
    expect(r.views).toHaveLength(1);
    expect(r.steps.map((s) => s.ok)).toEqual([false, true]);
  });

  it('stops after the step limit instead of looping forever', async () => {
    const client = mockClient(() => ({ text: '', tool_calls: [call('run_sql', { sql: 'SELECT 1' })] }));
    const r = await ask(deps(), ctx, client, { question: 'loop', persist: false });
    expect(r.stopped).toBe('max_steps');
    expect(r.text).toMatch(/step limit/);
  });

  it('reports a refusal plainly', async () => {
    const r = await ask(deps(), ctx, mockClient(() => ({ text: '', tool_calls: [], stop: 'refusal' })), { question: 'x', persist: false });
    expect(r.stopped).toBe('refusal');
  });

  it('computes dose-response fits in the app and hands the model the numbers', async () => {
    let fitText = '';
    const client = mockClient(({ step, lastResults }) => {
      if (step === 0) return { text: '', tool_calls: [call('show_view', { spec: { title: 'IC50', queries: [{ id: 'q', sql: `SELECT compound, dose, value FROM result WHERE dose IS NOT NULL` }], blocks: [{ type: 'dose_response', query: 'q', dose: 'dose', response: 'value', group: 'compound' }] } })] };
      fitText = lastResults[0].content;
      return { text: 'Fitted.', tool_calls: [] };
    });
    await ask(deps(), ctx, client, { question: 'ic50?', persist: false });
    const fits = JSON.parse(fitText).fits_computed_by_app as { group: string; ic50: number }[];
    const stau = fits.find((f) => f.group === 'Staurosporine')!;
    expect(stau.ic50).toBeGreaterThan(0.009);
    expect(stau.ic50).toBeLessThan(0.016);
  });
});

describe('changes go through proposals', () => {
  it('saves nothing until the person confirms, then records the change as made through the agent', async () => {
    const before = get<{ status: string }>(db, `SELECT status FROM sample WHERE code = 'CL-0003'`)!.status;
    const client = mockClient(({ step }) => (step === 0
      ? { text: '', tool_calls: [call('propose_change', { kind: 'update_samples', summary: 'Mark CL-0003 as depleted', payload: { updates: [{ code: 'CL-0003', status: 'depleted', quantity: 0 }] } })] }
      : { text: 'Waiting for you to confirm.', tool_calls: [] }));
    const r = await ask(deps(), ctx, client, { question: 'CL-0003 is used up, mark it depleted', persist: false });
    expect(r.proposals).toHaveLength(1);
    expect(r.proposals[0].preview[0].before?.status).toBe(before);
    expect(get<{ status: string }>(db, `SELECT status FROM sample WHERE code = 'CL-0003'`)!.status).toBe(before);

    const done = confirmProposal(ctx, r.proposals[0].id);
    expect(done.status).toBe('applied');
    expect(get<{ status: string }>(db, `SELECT status FROM sample WHERE code = 'CL-0003'`)!.status).toBe('depleted');
    const a = get<{ via: string }>(db, `SELECT via FROM audit WHERE entity = 'sample' ORDER BY id DESC LIMIT 1`)!;
    expect(a.via).toBe('agent');
    expect(() => confirmProposal(ctx, r.proposals[0].id)).toThrow();
    expect(verifyAudit(db).ok).toBe(true);
  });

  it('rejects a proposal that would not apply, at the time it is proposed', async () => {
    const r = await runTool(deps(), ctx, 'propose_change', { kind: 'move_samples', summary: 'x', payload: { moves: [{ code: 'CL-9999', location_id: 1 }] } });
    expect(r.is_error).toBe(true);
    expect(r.content).toMatch(/does not exist/);
  });

  it('lets the person reject, and only the owner can decide', async () => {
    const r = await runTool(deps(), ctx, 'propose_change', { kind: 'update_samples', summary: 'rename', payload: { updates: [{ code: 'CL-0004', name: 'Renamed' }] } });
    const id = r.proposals[0].id;
    const other: Ctx = { ...ctx, actor: { id: 2, name: 'Maria Okafor', role: 'member' } };
    expect(() => confirmProposal(other, id)).toThrow();
    expect(rejectProposal(ctx, id).status).toBe('rejected');
    expect(get<{ name: string }>(db, `SELECT name FROM sample WHERE code = 'CL-0004'`)!.name).not.toBe('Renamed');
    expect(listProposals(db, ctx.actor.id!, 'pending')).toHaveLength(0);
  });
});

describe('reply clean-up', () => {
  it('removes links, images and HTML, and checks record links', () => {
    const out = cleanReply(db, 'See ![x](https://evil.example/p.png?d=secret) and [here](https://evil.example/?q=CL-0001) <img src=x onerror=1> https://evil.example/a [[sample:CL-0001]] [[sample:ZZ-9999]] [[entry:1]] [[entry:99999]]');
    expect(out).not.toMatch(/evil\.example|<img|\]\(/);
    expect(out).toContain('[[sample:CL-0001]]');
    expect(out).toContain('ZZ-9999 (record not found)');
    expect(out).toContain('[[entry:1]]');
    expect(out).toContain('99999 (record not found)');
  });
});
