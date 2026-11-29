import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { Ctx } from '../src/server/audit.js';
import { createUser } from '../src/server/auth.js';
import { openDb } from '../src/server/db.js';
import { QueryRunner } from '../src/server/queryrunner.js';

export function makeLab() {
  const dataDir = fs.mkdtempSync(path.join(os.tmpdir(), 'samplestead-test-'));
  const file = path.join(dataDir, 'lab.db');
  const db = openDb(file);
  const sys: Ctx = { db, actor: { id: null, name: 'system' }, via: 'system', dataDir };
  const admin = createUser(sys, { username: 'ada', display_name: 'Ada Admin', password: 'correct horse', role: 'admin' });
  const ctx: Ctx = { db, actor: { id: admin.id, name: admin.display_name, role: 'admin' }, via: 'user', dataDir };
  const runner = new QueryRunner(file);
  return {
    db, ctx, dataDir, file, runner, admin,
    async close() { await runner.close(); db.close(); fs.rmSync(dataDir, { recursive: true, force: true }); },
  };
}
