import type { DatabaseSync as DatabaseSyncType } from 'node:sqlite';
import { createRequire } from 'node:module';
import fs from 'node:fs';
import path from 'node:path';

// loaded through require so bundlers and test runners that do not know node:sqlite leave it alone
// Node prints a one-line "experimental" notice the first time its SQLite module loads. It is expected here, so it is muted.
const emitWarning = process.emitWarning;
process.emitWarning = ((w: string | Error, ...rest: unknown[]) => {
  if (String(typeof w === 'string' ? w : w.message).includes('SQLite is an experimental feature')) return;
  return (emitWarning as (...a: unknown[]) => void).call(process, w, ...rest);
}) as typeof process.emitWarning;
const { DatabaseSync } = createRequire(import.meta.url)('node:sqlite') as typeof import('node:sqlite');
process.emitWarning = emitWarning;

export type DB = DatabaseSyncType;

/**
 * Schema notes
 * - Tables that must never be visible to the agent are prefixed `auth_` or `app_`.
 *   The SQL guard rejects any agent query that mentions those prefixes.
 * - `audit` is append-only: triggers abort UPDATE and DELETE, and each row
 *   carries the hash of the previous row (tamper-evident, not tamper-proof).
 * - Finished records are held by triggers as well as by the application code:
 *   a locked entry, its sample links and files, protocol versions, reviews,
 *   signatures, attachments and result values cannot be changed in place.
 */
const MIGRATIONS: string[] = [
  `
  CREATE TABLE auth_user (
    id INTEGER PRIMARY KEY,
    username TEXT NOT NULL UNIQUE COLLATE NOCASE,
    display_name TEXT NOT NULL,
    role TEXT NOT NULL CHECK (role IN ('admin','member')),
    pw_hash TEXT NOT NULL,
    active INTEGER NOT NULL DEFAULT 1,
    created_at TEXT NOT NULL
  );
  CREATE TABLE auth_session (
    token_hash TEXT PRIMARY KEY,
    user_id INTEGER NOT NULL REFERENCES auth_user(id),
    created_at TEXT NOT NULL,
    expires_at TEXT NOT NULL
  );
  CREATE TABLE app_setting (key TEXT PRIMARY KEY, value TEXT NOT NULL);
  CREATE VIEW person AS SELECT id, display_name, role, active FROM auth_user;

  CREATE TABLE sample_type (
    id INTEGER PRIMARY KEY,
    name TEXT NOT NULL UNIQUE COLLATE NOCASE,
    prefix TEXT NOT NULL UNIQUE COLLATE NOCASE,
    description TEXT NOT NULL DEFAULT '',
    schema TEXT NOT NULL DEFAULT '{"type":"object","properties":{},"required":[]}',
    is_inventory INTEGER NOT NULL DEFAULT 0,
    next_number INTEGER NOT NULL DEFAULT 1,
    archived INTEGER NOT NULL DEFAULT 0,
    created_at TEXT NOT NULL
  );

  CREATE TABLE location (
    id INTEGER PRIMARY KEY,
    parent_id INTEGER REFERENCES location(id),
    name TEXT NOT NULL,
    kind TEXT NOT NULL CHECK (kind IN ('room','freezer','fridge','shelf','rack','box','cabinet','other')),
    grid_rows INTEGER,
    grid_cols INTEGER,
    notes TEXT NOT NULL DEFAULT '',
    archived INTEGER NOT NULL DEFAULT 0,
    created_at TEXT NOT NULL
  );
  CREATE INDEX location_parent ON location(parent_id);

  CREATE TABLE sample (
    id INTEGER PRIMARY KEY,
    code TEXT NOT NULL UNIQUE COLLATE NOCASE,
    name TEXT NOT NULL,
    type_id INTEGER NOT NULL REFERENCES sample_type(id),
    fields TEXT NOT NULL DEFAULT '{}',
    parent_id INTEGER REFERENCES sample(id),
    location_id INTEGER REFERENCES location(id),
    position TEXT,
    status TEXT NOT NULL DEFAULT 'available' CHECK (status IN ('available','in_use','depleted','discarded')),
    quantity REAL,
    unit TEXT,
    lot TEXT,
    expires_on TEXT,
    low_stock_at REAL,
    notes TEXT NOT NULL DEFAULT '',
    created_by INTEGER REFERENCES auth_user(id),
    created_at TEXT NOT NULL,
    updated_at TEXT NOT NULL
  );
  CREATE INDEX sample_type_idx ON sample(type_id);
  CREATE INDEX sample_parent_idx ON sample(parent_id);
  CREATE INDEX sample_location_idx ON sample(location_id);
  CREATE UNIQUE INDEX sample_slot ON sample(location_id, position) WHERE position IS NOT NULL AND location_id IS NOT NULL;

  CREATE TABLE protocol (
    id INTEGER PRIMARY KEY,
    name TEXT NOT NULL UNIQUE COLLATE NOCASE,
    archived INTEGER NOT NULL DEFAULT 0,
    created_at TEXT NOT NULL
  );
  CREATE TABLE protocol_version (
    id INTEGER PRIMARY KEY,
    protocol_id INTEGER NOT NULL REFERENCES protocol(id),
    version INTEGER NOT NULL,
    body_md TEXT NOT NULL,
    change_note TEXT NOT NULL DEFAULT '',
    created_by INTEGER REFERENCES auth_user(id),
    created_at TEXT NOT NULL,
    UNIQUE (protocol_id, version)
  );

  CREATE TABLE entry (
    id INTEGER PRIMARY KEY,
    title TEXT NOT NULL,
    entry_date TEXT NOT NULL,
    body_md TEXT NOT NULL DEFAULT '',
    protocol_version_id INTEGER REFERENCES protocol_version(id),
    status TEXT NOT NULL DEFAULT 'draft' CHECK (status IN ('draft','locked')),
    locked_at TEXT,
    created_by INTEGER REFERENCES auth_user(id),
    created_at TEXT NOT NULL,
    updated_at TEXT NOT NULL
  );
  CREATE TABLE entry_sample (
    entry_id INTEGER NOT NULL REFERENCES entry(id),
    sample_id INTEGER NOT NULL REFERENCES sample(id),
    PRIMARY KEY (entry_id, sample_id)
  );

  CREATE TABLE attachment (
    id INTEGER PRIMARY KEY,
    filename TEXT NOT NULL,
    mime TEXT NOT NULL,
    size INTEGER NOT NULL,
    sha256 TEXT NOT NULL,
    owner_kind TEXT NOT NULL CHECK (owner_kind IN ('entry','sample','result_set')),
    owner_id INTEGER NOT NULL,
    created_by INTEGER REFERENCES auth_user(id),
    created_at TEXT NOT NULL
  );
  CREATE INDEX attachment_owner ON attachment(owner_kind, owner_id);

  CREATE TABLE result_set (
    id INTEGER PRIMARY KEY,
    name TEXT NOT NULL,
    assay TEXT NOT NULL DEFAULT '',
    run_date TEXT,
    entry_id INTEGER REFERENCES entry(id),
    source_attachment_id INTEGER REFERENCES attachment(id),
    notes TEXT NOT NULL DEFAULT '',
    created_by INTEGER REFERENCES auth_user(id),
    created_at TEXT NOT NULL
  );
  CREATE TABLE result (
    id INTEGER PRIMARY KEY,
    result_set_id INTEGER NOT NULL REFERENCES result_set(id),
    sample_id INTEGER REFERENCES sample(id),
    well TEXT,
    analyte TEXT NOT NULL,
    value REAL,
    text_value TEXT,
    unit TEXT,
    compound TEXT,
    dose REAL,
    dose_unit TEXT,
    replicate INTEGER,
    extra TEXT NOT NULL DEFAULT '{}'
  );
  CREATE INDEX result_set_idx ON result(result_set_id);
  CREATE INDEX result_sample_idx ON result(sample_id);

  CREATE TABLE audit (
    id INTEGER PRIMARY KEY,
    at TEXT NOT NULL,
    actor_id INTEGER,
    actor_name TEXT NOT NULL,
    via TEXT NOT NULL CHECK (via IN ('user','agent','import','system','mcp')),
    action TEXT NOT NULL,
    entity TEXT NOT NULL,
    entity_id INTEGER,
    before TEXT,
    after TEXT,
    prev_hash TEXT NOT NULL,
    hash TEXT NOT NULL
  );
  CREATE INDEX audit_entity ON audit(entity, entity_id);
  CREATE TRIGGER audit_no_update BEFORE UPDATE ON audit BEGIN SELECT RAISE(ABORT, 'audit log is append-only'); END;
  CREATE TRIGGER audit_no_delete BEFORE DELETE ON audit BEGIN SELECT RAISE(ABORT, 'audit log is append-only'); END;

  CREATE TABLE dashboard (
    id INTEGER PRIMARY KEY,
    name TEXT NOT NULL,
    created_by INTEGER REFERENCES auth_user(id),
    created_at TEXT NOT NULL
  );
  CREATE TABLE pinned_view (
    id INTEGER PRIMARY KEY,
    dashboard_id INTEGER NOT NULL REFERENCES dashboard(id),
    title TEXT NOT NULL,
    spec TEXT NOT NULL,
    sort INTEGER NOT NULL DEFAULT 0,
    created_by INTEGER REFERENCES auth_user(id),
    created_at TEXT NOT NULL
  );

  CREATE TABLE app_conversation (
    id INTEGER PRIMARY KEY,
    user_id INTEGER NOT NULL REFERENCES auth_user(id),
    title TEXT NOT NULL,
    created_at TEXT NOT NULL,
    updated_at TEXT NOT NULL
  );
  CREATE TABLE app_message (
    id INTEGER PRIMARY KEY,
    conversation_id INTEGER NOT NULL REFERENCES app_conversation(id),
    role TEXT NOT NULL,
    content TEXT NOT NULL,
    created_at TEXT NOT NULL
  );
  CREATE TABLE app_proposal (
    id INTEGER PRIMARY KEY,
    user_id INTEGER NOT NULL REFERENCES auth_user(id),
    conversation_id INTEGER REFERENCES app_conversation(id),
    kind TEXT NOT NULL,
    summary TEXT NOT NULL,
    payload TEXT NOT NULL,
    status TEXT NOT NULL DEFAULT 'pending' CHECK (status IN ('pending','applied','rejected','failed')),
    result TEXT,
    created_at TEXT NOT NULL,
    resolved_at TEXT
  );

  CREATE VIRTUAL TABLE search_index USING fts5(kind UNINDEXED, ref_id UNINDEXED, title, body, tokenize = 'porter unicode61');
  `,
  /* 2: use log, reagent orders, entry templates and reviews */
  `
  CREATE TABLE sample_event (
    id INTEGER PRIMARY KEY,
    sample_id INTEGER NOT NULL REFERENCES sample(id),
    kind TEXT NOT NULL CHECK (kind IN ('use','thaw','note')),
    amount REAL,
    unit TEXT,
    note TEXT NOT NULL DEFAULT '',
    actor_id INTEGER REFERENCES auth_user(id),
    actor_name TEXT NOT NULL,
    at TEXT NOT NULL
  );
  CREATE INDEX sample_event_sample ON sample_event(sample_id);

  CREATE TABLE order_item (
    id INTEGER PRIMARY KEY,
    name TEXT NOT NULL,
    sample_id INTEGER REFERENCES sample(id),
    supplier TEXT NOT NULL DEFAULT '',
    catalog_number TEXT NOT NULL DEFAULT '',
    quantity REAL,
    unit TEXT,
    note TEXT NOT NULL DEFAULT '',
    status TEXT NOT NULL DEFAULT 'requested' CHECK (status IN ('requested','ordered','received','cancelled')),
    requested_by INTEGER REFERENCES auth_user(id),
    requested_at TEXT NOT NULL,
    ordered_at TEXT,
    received_at TEXT,
    received_sample_id INTEGER REFERENCES sample(id)
  );

  CREATE TABLE entry_template (
    id INTEGER PRIMARY KEY,
    name TEXT NOT NULL UNIQUE,
    body_md TEXT NOT NULL DEFAULT '',
    created_by INTEGER REFERENCES auth_user(id),
    created_at TEXT NOT NULL
  );

  CREATE TABLE entry_review (
    id INTEGER PRIMARY KEY,
    entry_id INTEGER NOT NULL REFERENCES entry(id),
    reviewer_id INTEGER NOT NULL REFERENCES auth_user(id),
    reviewer_name TEXT NOT NULL,
    comment TEXT NOT NULL DEFAULT '',
    created_at TEXT NOT NULL,
    UNIQUE (entry_id, reviewer_id)
  );
  `,
  /* 3: electronic signatures, reasons for change, session idle time, and write protection of finished records */
  `
  ALTER TABLE audit ADD COLUMN reason TEXT;
  ALTER TABLE auth_session ADD COLUMN last_seen_at TEXT;

  CREATE TABLE signature (
    id INTEGER PRIMARY KEY,
    entity TEXT NOT NULL CHECK (entity IN ('entry')),
    entity_id INTEGER NOT NULL,
    signer_id INTEGER NOT NULL REFERENCES auth_user(id),
    signer_name TEXT NOT NULL,
    meaning TEXT NOT NULL CHECK (meaning IN ('authorship','responsibility','review','approval')),
    comment TEXT NOT NULL DEFAULT '',
    record_hash TEXT NOT NULL,
    signed_at TEXT NOT NULL,
    UNIQUE (entity, entity_id, signer_id, meaning)
  );
  CREATE INDEX signature_entity ON signature(entity, entity_id);
  CREATE TRIGGER signature_no_update BEFORE UPDATE ON signature BEGIN SELECT RAISE(ABORT, 'a signature cannot be changed'); END;
  CREATE TRIGGER signature_no_delete BEFORE DELETE ON signature BEGIN SELECT RAISE(ABORT, 'a signature cannot be removed'); END;

  CREATE TRIGGER entry_locked_no_update BEFORE UPDATE ON entry WHEN OLD.status = 'locked' BEGIN SELECT RAISE(ABORT, 'a locked entry cannot be changed'); END;
  CREATE TRIGGER entry_locked_no_delete BEFORE DELETE ON entry WHEN OLD.status = 'locked' BEGIN SELECT RAISE(ABORT, 'a locked entry cannot be removed'); END;
  CREATE TRIGGER entry_sample_locked_no_insert BEFORE INSERT ON entry_sample WHEN (SELECT status FROM entry WHERE id = NEW.entry_id) = 'locked' BEGIN SELECT RAISE(ABORT, 'a locked entry cannot be changed'); END;
  CREATE TRIGGER entry_sample_locked_no_update BEFORE UPDATE ON entry_sample WHEN (SELECT status FROM entry WHERE id = OLD.entry_id) = 'locked' BEGIN SELECT RAISE(ABORT, 'a locked entry cannot be changed'); END;
  CREATE TRIGGER entry_sample_locked_no_delete BEFORE DELETE ON entry_sample WHEN (SELECT status FROM entry WHERE id = OLD.entry_id) = 'locked' BEGIN SELECT RAISE(ABORT, 'a locked entry cannot be changed'); END;

  CREATE TRIGGER attachment_no_update BEFORE UPDATE ON attachment BEGIN SELECT RAISE(ABORT, 'an attachment cannot be changed'); END;
  CREATE TRIGGER attachment_no_delete BEFORE DELETE ON attachment BEGIN SELECT RAISE(ABORT, 'an attachment cannot be removed'); END;
  CREATE TRIGGER attachment_locked_no_insert BEFORE INSERT ON attachment WHEN NEW.owner_kind = 'entry' AND (SELECT status FROM entry WHERE id = NEW.owner_id) = 'locked' BEGIN SELECT RAISE(ABORT, 'a locked entry cannot be changed'); END;

  CREATE TRIGGER protocol_version_no_update BEFORE UPDATE ON protocol_version BEGIN SELECT RAISE(ABORT, 'a protocol version cannot be changed'); END;
  CREATE TRIGGER protocol_version_no_delete BEFORE DELETE ON protocol_version BEGIN SELECT RAISE(ABORT, 'a protocol version cannot be removed'); END;
  CREATE TRIGGER entry_review_no_update BEFORE UPDATE ON entry_review BEGIN SELECT RAISE(ABORT, 'a review cannot be changed'); END;
  CREATE TRIGGER entry_review_no_delete BEFORE DELETE ON entry_review BEGIN SELECT RAISE(ABORT, 'a review cannot be removed'); END;
  CREATE TRIGGER result_no_update BEFORE UPDATE ON result BEGIN SELECT RAISE(ABORT, 'a result value cannot be changed'); END;
  `,
  /* 4: signatures on protocol versions and on attached files */
  `
  CREATE TABLE signature_next (
    id INTEGER PRIMARY KEY,
    entity TEXT NOT NULL CHECK (entity IN ('entry','protocol_version','attachment')),
    entity_id INTEGER NOT NULL,
    signer_id INTEGER NOT NULL REFERENCES auth_user(id),
    signer_name TEXT NOT NULL,
    meaning TEXT NOT NULL CHECK (meaning IN ('authorship','responsibility','review','approval')),
    comment TEXT NOT NULL DEFAULT '',
    record_hash TEXT NOT NULL,
    signed_at TEXT NOT NULL,
    UNIQUE (entity, entity_id, signer_id, meaning)
  );
  INSERT INTO signature_next SELECT id, entity, entity_id, signer_id, signer_name, meaning, comment, record_hash, signed_at FROM signature;
  DROP TABLE signature;
  ALTER TABLE signature_next RENAME TO signature;
  CREATE INDEX signature_entity ON signature(entity, entity_id);
  CREATE TRIGGER signature_no_update BEFORE UPDATE ON signature BEGIN SELECT RAISE(ABORT, 'a signature cannot be changed'); END;
  CREATE TRIGGER signature_no_delete BEFORE DELETE ON signature BEGIN SELECT RAISE(ABORT, 'a signature cannot be removed'); END;
  `,
  /* 5: anchors, proofs from outside services that the audit trail existed in a given state */
  `
  CREATE TABLE anchor (
    id INTEGER PRIMARY KEY,
    created_at TEXT NOT NULL,
    audit_id INTEGER NOT NULL,
    audit_hash TEXT NOT NULL,
    kind TEXT NOT NULL CHECK (kind IN ('opentimestamps','rfc3161')),
    source TEXT NOT NULL,
    status TEXT NOT NULL CHECK (status IN ('pending','complete')),
    proof BLOB NOT NULL,
    attested_at TEXT,
    detail TEXT NOT NULL DEFAULT '{}'
  );
  CREATE INDEX anchor_audit ON anchor(audit_id);
  CREATE TRIGGER anchor_no_delete BEFORE DELETE ON anchor BEGIN SELECT RAISE(ABORT, 'an anchor cannot be removed'); END;
  CREATE TRIGGER anchor_fixed BEFORE UPDATE ON anchor
    WHEN OLD.status = 'complete' OR NEW.id IS NOT OLD.id OR NEW.created_at IS NOT OLD.created_at OR NEW.audit_id IS NOT OLD.audit_id
      OR NEW.audit_hash IS NOT OLD.audit_hash OR NEW.kind IS NOT OLD.kind OR NEW.source IS NOT OLD.source OR NEW.attested_at IS NOT OLD.attested_at
    BEGIN SELECT RAISE(ABORT, 'an anchor cannot be changed'); END;
  `,
  /* 6: identities from an outside sign-in service (single sign-on), each tied to one account */
  `
  CREATE TABLE auth_identity (
    id INTEGER PRIMARY KEY,
    user_id INTEGER NOT NULL REFERENCES auth_user(id),
    issuer TEXT NOT NULL,
    subject TEXT NOT NULL,
    email TEXT,
    created_at TEXT NOT NULL,
    last_sign_in_at TEXT,
    UNIQUE (issuer, subject)
  );
  CREATE INDEX auth_identity_user ON auth_identity(user_id);
  `,
];

export function openDb(file: string): DB {
  if (file !== ':memory:') fs.mkdirSync(path.dirname(file), { recursive: true });
  const db = new DatabaseSync(file);
  db.exec('PRAGMA journal_mode = WAL; PRAGMA foreign_keys = ON; PRAGMA busy_timeout = 5000;');
  migrate(db);
  return db;
}

/** Open a finished copy of a database for reading only: no migration and no change to the file. */
export function openReadOnly(file: string): DB {
  return new DatabaseSync(file, { readOnly: true });
}

export const SCHEMA_VERSION = MIGRATIONS.length;
/** Bring the schema up to date. Tests pass `upTo` to build a database as an earlier release left it. */
export function migrate(db: DB, upTo = MIGRATIONS.length): void {
  const cur = (db.prepare('PRAGMA user_version').get() as { user_version: number }).user_version;
  for (let v = cur; v < Math.min(upTo, MIGRATIONS.length); v++) {
    db.exec('BEGIN');
    try {
      db.exec(MIGRATIONS[v]);
      db.exec(`PRAGMA user_version = ${v + 1}`);
      db.exec('COMMIT');
    } catch (e) {
      db.exec('ROLLBACK');
      throw e;
    }
  }
}

let txDepth = 0;
/** Run fn inside a transaction. Nested calls join the outer transaction. */
export function tx<T>(db: DB, fn: () => T): T {
  if (txDepth > 0) return fn();
  db.exec('BEGIN IMMEDIATE');
  txDepth++;
  try {
    const out = fn();
    db.exec('COMMIT');
    return out;
  } catch (e) {
    db.exec('ROLLBACK');
    throw e;
  } finally {
    txDepth--;
  }
}

/** Run fn, then undo everything it wrote. Used to check a proposed change without applying it. */
export function dryRun<T>(db: DB, fn: () => T): T {
  if (txDepth > 0) throw new Error('dryRun cannot run inside a transaction');
  db.exec('BEGIN IMMEDIATE');
  txDepth++;
  try {
    return fn();
  } finally {
    txDepth--;
    db.exec('ROLLBACK');
  }
}

export const now = (): string => new Date().toISOString();

export function all<T = Record<string, unknown>>(db: DB, sql: string, ...params: unknown[]): T[] {
  return db.prepare(sql).all(...(params as never[])) as T[];
}
export function get<T = Record<string, unknown>>(db: DB, sql: string, ...params: unknown[]): T | undefined {
  return db.prepare(sql).get(...(params as never[])) as T | undefined;
}
export function run(db: DB, sql: string, ...params: unknown[]): { id: number; changes: number } {
  const r = db.prepare(sql).run(...(params as never[]));
  return { id: Number(r.lastInsertRowid), changes: Number(r.changes) };
}

export class AppError extends Error {
  constructor(public status: number, message: string, public details?: unknown) {
    super(message);
  }
}
export const notFound = (what: string) => new AppError(404, `${what} not found`);
export const bad = (msg: string, details?: unknown) => new AppError(400, msg, details);
