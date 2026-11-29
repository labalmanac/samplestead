import { Worker } from 'node:worker_threads';
import { QueryResult } from '../shared/viewspec.js';
import { SqlGuardError, guardSql, withRowLimit } from './sqlguard.js';

/**
 * Runs read-only queries on a separate thread with its own read-only connection.
 * A query that runs past the time limit is stopped by ending the thread, so stored text
 * that tricks the agent into an endless query cannot freeze the server.
 */
const WORKER_SRC = `
const { parentPort, workerData } = require('node:worker_threads');
const { DatabaseSync } = require('node:sqlite');
const db = new DatabaseSync(workerData.file, { readOnly: true });
db.exec('PRAGMA query_only = ON; PRAGMA busy_timeout = 2000;');
parentPort.on('message', (m) => {
  try {
    const stmt = db.prepare(m.sql);
    const objs = stmt.all();
    let columns = [];
    try { columns = stmt.columns().map((c) => c.name); } catch { columns = objs.length ? Object.keys(objs[0]) : []; }
    if (!columns.length && objs.length) columns = Object.keys(objs[0]);
    const rows = objs.map((o) => columns.map((c) => {
      const v = o[c];
      if (typeof v === 'bigint') return Number(v);
      if (v instanceof Uint8Array) return '[binary]';
      return v;
    }));
    parentPort.postMessage({ id: m.id, columns, rows });
  } catch (e) {
    parentPort.postMessage({ id: m.id, error: String(e && e.message || e) });
  }
});
`;

export interface RunOptions { maxRows?: number; timeoutMs?: number }

export class QueryRunner {
  private worker: Worker | null = null;
  private seq = 0;
  private queue: Promise<unknown> = Promise.resolve();

  constructor(private file: string, private defaults: Required<RunOptions> = { maxRows: 2000, timeoutMs: 5000 }) {}

  private ensure(): Worker {
    if (!this.worker) {
      this.worker = new Worker(WORKER_SRC, { eval: true, workerData: { file: this.file } });
      this.worker.on('error', () => { this.worker = null; });
      this.worker.unref();
    }
    return this.worker;
  }

  /** Guard, limit and run one query. Never throws: failures come back in `error` so the agent can correct itself. */
  run(sql: string, opts: RunOptions = {}): Promise<QueryResult> {
    const next = this.queue.then(() => this.runNow(sql, opts));
    this.queue = next.catch(() => undefined);
    return next;
  }

  private async runNow(sql: string, opts: RunOptions): Promise<QueryResult> {
    const maxRows = opts.maxRows ?? this.defaults.maxRows;
    const timeoutMs = opts.timeoutMs ?? this.defaults.timeoutMs;
    const started = Date.now();
    const base: QueryResult = { sql, columns: [], rows: [], row_count: 0, truncated: false, ms: 0 };
    let safe: string;
    try {
      safe = guardSql(sql);
    } catch (e) {
      return { ...base, error: e instanceof SqlGuardError ? e.message : 'The query could not be checked' };
    }
    base.sql = safe;
    const worker = this.ensure();
    const id = ++this.seq;
    return new Promise<QueryResult>((resolve) => {
      const done = (r: QueryResult) => { clearTimeout(timer); worker.off('message', onMessage); worker.off('exit', onExit); resolve({ ...r, ms: Date.now() - started }); };
      const onMessage = (m: { id: number; columns?: string[]; rows?: unknown[][]; error?: string }) => {
        if (m.id !== id) return;
        if (m.error) return done({ ...base, error: m.error });
        const rows = m.rows ?? [];
        const truncated = rows.length > maxRows;
        done({ ...base, columns: m.columns ?? [], rows: truncated ? rows.slice(0, maxRows) : rows, row_count: Math.min(rows.length, maxRows), truncated });
      };
      const onExit = () => done({ ...base, error: 'The query was stopped' });
      const timer = setTimeout(() => {
        this.worker = null;
        void worker.terminate();
        done({ ...base, error: `The query took longer than ${Math.round(timeoutMs / 1000)} seconds and was stopped. Make it simpler or add filters` });
      }, timeoutMs);
      worker.on('message', onMessage);
      worker.once('exit', onExit);
      worker.postMessage({ id, sql: withRowLimit(safe, maxRows + 1) });
    });
  }

  async close(): Promise<void> {
    const w = this.worker;
    this.worker = null;
    if (w) await w.terminate();
  }
}
