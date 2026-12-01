#!/usr/bin/env node
import { spawn } from 'node:child_process';
import fs from 'node:fs';
import path from 'node:path';
import { fileURLToPath } from 'node:url';
import { serve } from '@hono/node-server';
import { createApp } from './api.js';
import { LlmClient, loadLlmConfig, makeClient } from './agent/llm.js';
import { anchorDue, anchorNow, checkProofFile, loadAnchoring, verifyAnchors } from './anchor.js';
import { audit, systemCtx, verifyAudit } from './audit.js';
import { backupArchiveName, describeReport, fullBackupDue, pruneBackupArchives, restoreBackupArchive, verifyBackupArchive, writeBackupArchive } from './backup.js';
import { exportCrateZip, writeCrateFolder } from './crate.js';
import { listUsers, updateUser, userCount } from './auth.js';
import { DB, openDb, tx } from './db.js';
import { exportEln, exportJson } from './exporters.js';
import { backupIfDue, makeBackup } from './extras.js';
import { DEMO_ANSWERS } from './agent/demo-answers.js';
import { loadRecordings, recordingClient, replayClient } from './agent/replay.js';
import { verifyAttachments } from './notebook.js';
import { QueryRunner } from './queryrunner.js';
import { verifySignatures } from './signatures.js';
import { DEMO_PASSWORD, DEMO_USER, seedDemo } from './seed.js';
import { VERSION } from './version.js';

const HELP = `samplestead ${VERSION}: a small lab notebook and sample tracker with a data assistant

Usage: samplestead <command> [options]

Commands
  serve            Start the web app (the default command)
  demo             Start the web app on a throwaway demo lab with example data
  mcp              Start the MCP server on stdio, for desktop assistants, coding agents and other MCP clients
  export           Write a full export next to the data (--format json | eln | crate | folder)
                   crate is a zipped RO-Crate with CSV tables, Markdown and the attached files; folder is the same, unzipped
  backup           Write a copy of the database into <data>/backups now (the server also does this once a day)
                   --full writes everything into one archive and checks it: database, attached files, anchor proofs
                   --verify FILE checks a full backup without touching any lab
  restore FILE     Bring a full backup back as the lab in --data. The backup is checked first, and the audit trail after
  verify           Check that the audit log, the signed records and the attached files have not been altered
  anchor           Send the newest audit hash to the timestamping services set up in Settings and store the proofs
                   (--check FILE compares a proof file you kept elsewhere with the audit log as it is now)
  reset-password   Set a new password for a user (--user NAME --password NEW)

Options
  --data DIR       Where the lab's data lives (default ./samplestead-data, or SAMPLESTEAD_DATA)
  --port N         Port for the web app (default 4173, or PORT)
  --host HOST      Address to listen on (default 127.0.0.1; use 0.0.0.0 to share on your network)
  --https-only     Mark the session cookie Secure (use behind an HTTPS proxy; also SAMPLESTEAD_HTTPS_ONLY=1)
  --user NAME      For mcp: the lab member the MCP client acts for (default: the first admin)
  --out FILE       For export and backup --full: where to write the file (for export --format folder: the folder)
  --keep N         For backup --full: keep the newest N full backups in the folder written to, and remove older ones
  --force          For restore: replace the lab in --data. The lab that was there is moved aside, not deleted
  --no-backup      For serve: do not take the automatic daily backup
  --answers FILE   For demo: replay the recorded answers in FILE instead of the built-in ones
  --record FILE    For serve and demo: write each answer of the connected model to FILE as a recording

With SAMPLESTEAD_FULL_BACKUP_DIR set, the server writes one full, checked backup a day into that folder
and keeps the newest SAMPLESTEAD_FULL_BACKUP_KEEP (default 7).

The assistant needs a language model. Set one in Settings, or with environment variables:
  SAMPLESTEAD_LLM_PROVIDER=anthropic   SAMPLESTEAD_LLM_API_KEY=...   (or ANTHROPIC_API_KEY)
  SAMPLESTEAD_LLM_PROVIDER=ollama      SAMPLESTEAD_LLM_MODEL=qwen3   (runs fully on your machine)
The demo lab answers a fixed set of questions from recorded answers when no model is set, so it needs no key.
`;

/** options that never take a value, so the word after them is not swallowed */
const SWITCHES = new Set(['force', 'full', 'https-only', 'no-backup', 'help', 'version']);

function parseArgs(argv: string[]): { cmd: string; opts: Record<string, string | true>; rest: string[] } {
  const opts: Record<string, string | true> = {};
  const rest: string[] = [];
  let cmd = '';
  for (let i = 0; i < argv.length; i++) {
    const a = argv[i]!;
    if (a.startsWith('--')) {
      const [k, inline] = a.slice(2).split('=', 2) as [string, string | undefined];
      if (inline !== undefined) opts[k] = inline;
      else if (!SWITCHES.has(k) && argv[i + 1] !== undefined && !argv[i + 1]!.startsWith('--')) opts[k] = argv[++i]!;
      else opts[k] = true;
    } else if (a === '-h') opts.help = true;
    else if (a === '-v') opts.version = true;
    else if (!cmd) cmd = a;
    else rest.push(a);
  }
  return { cmd: cmd || 'serve', opts, rest };
}

const str = (v: string | true | undefined): string | undefined => (typeof v === 'string' ? v : undefined);

function openLab(dataDir: string): { db: DB; file: string } {
  fs.mkdirSync(dataDir, { recursive: true });
  const file = path.join(dataDir, 'lab.db');
  return { db: openDb(file), file };
}

async function main(): Promise<void> {
  const { cmd, opts, rest } = parseArgs(process.argv.slice(2));
  if (opts.help || cmd === 'help') { process.stdout.write(HELP); return; }
  if (opts.version || cmd === 'version') { process.stdout.write(`${VERSION}\n`); return; }

  const here = path.dirname(fileURLToPath(import.meta.url));
  let dataDir = path.resolve(str(opts.data) ?? process.env.SAMPLESTEAD_DATA ?? './samplestead-data');

  switch (cmd) {
    case 'serve':
    case 'demo': {
      if (cmd === 'demo') {
        dataDir = path.resolve(str(opts.data) ?? './samplestead-demo-data');
        const { db } = openLab(dataDir);
        if (userCount(db) === 0) seedDemo(db, dataDir);
        db.close();
      }
      const { db, file } = openLab(dataDir);
      const runner = new QueryRunner(file);
      const webDir = [path.resolve(here, '../web'), path.resolve(here, '../../dist/web')].find((d) => fs.existsSync(path.join(d, 'index.html')));
      // With no model set up, the demo lab plays recorded answers back, so the Ask page works without a key.
      const answersFile = str(opts.answers), recordFile = str(opts.record);
      if (answersFile && cmd !== 'demo') throw new Error('--answers only works with the demo command');
      const llmFallback = cmd === 'demo' ? replayClient(answersFile ? loadRecordings(path.resolve(answersFile)) : DEMO_ANSWERS, { delayMs: 350 }) : undefined;
      const llmWrap = recordFile ? (c: LlmClient) => recordingClient(c, path.resolve(recordFile)) : undefined;
      const app = createApp({ db, dataDir, runner, webDir, secureCookies: !!opts['https-only'] || /^(1|true|yes|on)$/i.test(process.env.SAMPLESTEAD_HTTPS_ONLY ?? ''), llmFallback, llmWrap, replayDelayMs: 350 });
      const port = Number(str(opts.port) ?? process.env.PORT ?? 4173);
      const hostname = str(opts.host) ?? process.env.HOST ?? '127.0.0.1';
      const server = serve({ fetch: app.fetch, port, hostname }, () => {
        const shown = hostname === '0.0.0.0' || hostname === '::' ? 'localhost' : hostname;
        console.log(`samplestead ${VERSION} is running at http://${shown}:${port}`);
        console.log(`Lab data: ${dataDir}`);
        if (!webDir) console.log('The web app has not been built yet. Run "npm run build", or "npm run dev:web" while developing.');
        if (cmd === 'demo') console.log(`Demo lab. Sign in as "${DEMO_USER}" with password "${DEMO_PASSWORD}".`);
        if (llmFallback && !makeClient(loadLlmConfig(db))) console.log(`No model is connected, so Ask replays ${llmFallback.examples?.length ?? 0} recorded answers.`);
        if (recordFile) console.log(`Answers from the connected model are recorded to ${path.resolve(recordFile)}`);
        else if (userCount(db) === 0) console.log('Open the address above to create the first account.');
        if (hostname !== '127.0.0.1' && hostname !== 'localhost') console.log('Listening beyond this computer. Put it behind HTTPS before using it across a network you do not control.');
      });
      // one backup a day into <data>/backups, the newest 14 are kept
      if (cmd === 'serve' && !opts['no-backup'] && process.env.SAMPLESTEAD_BACKUP !== 'off') {
        const tick = () => { try { const b = backupIfDue(db, dataDir); if (b) console.log(`Daily backup written: backups/${b.file}`); } catch (e) { console.error('The daily backup failed:', e instanceof Error ? e.message : e); } };
        setTimeout(tick, 5000).unref();
        setInterval(tick, 3600_000).unref();
      }
      // with SAMPLESTEAD_FULL_BACKUP_DIR set: one full, checked backup a day into that folder, the newest few kept.
      // It runs as a separate process, so a large lab does not hold up the people using the server.
      const fullDir = process.env.SAMPLESTEAD_FULL_BACKUP_DIR;
      if (cmd === 'serve' && fullDir && !opts['no-backup'] && process.env.SAMPLESTEAD_BACKUP !== 'off') {
        const keep = Math.max(1, Math.floor(Number(process.env.SAMPLESTEAD_FULL_BACKUP_KEEP)) || 7);
        let running = false;
        const tick = () => {
          if (running || userCount(db) === 0 || !fullBackupDue(path.resolve(fullDir))) return;
          running = true;
          const child = spawn(process.execPath, [...process.execArgv, process.argv[1]!, 'backup', '--full', '--data', dataDir, '--out', path.resolve(fullDir) + path.sep, '--keep', String(keep)], { stdio: ['ignore', 'pipe', 'pipe'] });
          let said = '';
          child.stdout.on('data', (d: Buffer) => { said += d; });
          child.stderr.on('data', (d: Buffer) => { said += d; });
          child.on('error', (e) => { running = false; console.error('The daily full backup could not start:', e.message); });
          child.on('close', (code) => {
            running = false;
            if (code === 0) console.log(`Daily full backup written and checked: ${said.split('\n')[0]?.replace(/^Wrote /, '') ?? ''}`);
            else console.error(`The daily full backup failed:\n${said.trim()}`);
          });
        };
        setTimeout(tick, 15_000).unref();
        setInterval(tick, 3600_000).unref();
      }
      // one anchor a day while a timestamping service is set up, and an hourly look for outstanding confirmations
      if (cmd === 'serve') {
        const tick = () => {
          if (!anchorDue(db)) return;
          anchorNow(systemCtx(db, dataDir)).then((r) => {
            for (const a of r.made) console.log(`Audit log anchored at entry ${a.audit_id} (${a.kind}).`);
            for (const e of r.errors) console.error(`Anchoring failed (${e.kind}): ${e.message}`);
          }).catch((e) => console.error('Anchoring failed:', e instanceof Error ? e.message : e));
        };
        setTimeout(tick, 8000).unref();
        setInterval(tick, 3600_000).unref();
      }
      const stop = () => { server.close(); void runner.close().then(() => { db.close(); process.exit(0); }); setTimeout(() => process.exit(0), 1500).unref(); };
      process.on('SIGINT', stop);
      process.on('SIGTERM', stop);
      return;
    }
    case 'mcp': {
      const { db, file } = openLab(dataDir);
      const { startMcp } = await import('./mcp/server.js');
      await startMcp({ db, dataDir, runner: new QueryRunner(file), username: str(opts.user), uiFile: [path.resolve(here, '../mcp-app/index.html'), path.resolve(here, '../../dist/mcp-app/index.html')].find((f) => fs.existsSync(f)) });
      return;
    }
    case 'export': {
      const { db } = openLab(dataDir);
      const format = str(opts.format) ?? 'json';
      if (!['json', 'eln', 'crate', 'folder'].includes(format)) throw new Error('--format must be json, eln, crate or folder');
      const base = `samplestead-export-${new Date().toISOString().slice(0, 10)}`;
      const out = path.resolve(str(opts.out) ?? path.join(dataDir, format === 'folder' ? base : `${base}.${format === 'crate' ? 'crate.zip' : format}`));
      try {
        if (format === 'folder') console.log(`Wrote ${writeCrateFolder(db, dataDir, out).files} files to ${out}`);
        else {
          fs.writeFileSync(out, format === 'json' ? JSON.stringify(exportJson(db), null, 2) : format === 'eln' ? exportEln(db, dataDir) : exportCrateZip(db, dataDir));
          console.log(`Wrote ${out}`);
        }
      } finally { db.close(); }
      return;
    }
    case 'backup': {
      const check = str(opts.verify);
      if (opts.verify === true) throw new Error('Give the backup to check: samplestead backup --verify FILE');
      if (check) {
        const r = verifyBackupArchive(path.resolve(check));
        for (const line of describeReport(r)) console.log(line);
        process.exitCode = r.ok ? 0 : 1;
        return;
      }
      if (opts.full) {
        if (!fs.existsSync(path.join(dataDir, 'lab.db'))) throw new Error(`There is no lab in ${dataDir}`);
        const { db } = openLab(dataDir);
        // --out names the file, or a folder (existing, or written with a slash at its end) that gets a dated file
        const given = str(opts.out);
        const intoFolder = !!given && (/[\\/]$/.test(given) || (fs.existsSync(given) && fs.statSync(given).isDirectory()));
        const out = intoFolder ? path.join(path.resolve(given), backupArchiveName()) : path.resolve(given ?? path.join(dataDir, 'backups', backupArchiveName()));
        try {
          // the note goes into the history first, so the backup holds it
          tx(db, () => audit({ db, actor: { id: null, name: 'command line' }, via: 'system', dataDir }, 'backup', 'settings', null, null, { kind: 'full', file: path.basename(out) }));
          writeBackupArchive(db, dataDir, out);
        } finally { db.close(); }
        console.log(`Wrote ${out} (${Math.max(1, Math.round(fs.statSync(out).size / 1024))} KB)`);
        // a backup that was never read back is a hope, so it is read back now
        const r = verifyBackupArchive(out);
        for (const line of describeReport(r)) console.log(line);
        const keep = Number(str(opts.keep));
        if (r.ok && Number.isInteger(keep) && keep > 0) for (const f of pruneBackupArchives(path.dirname(out), keep)) console.log(`Removed the older backup ${f}`);
        process.exitCode = r.ok ? 0 : 1;
        return;
      }
      const { db } = openLab(dataDir);
      const b = makeBackup(db, dataDir, { stamp: true });
      console.log(`Wrote ${path.join(dataDir, 'backups', b.file)} (${Math.round(b.size / 1024)} KB)`);
      db.close();
      return;
    }
    case 'restore': {
      const file = rest[0];
      if (!file) throw new Error('Give the backup to restore: samplestead restore FILE --data DIR');
      const r = restoreBackupArchive(path.resolve(file), dataDir, { force: !!opts.force });
      for (const line of describeReport(r.report)) console.log(line);
      if (r.setAside) console.log(`The lab that was in ${dataDir} was moved to ${r.setAside}.`);
      console.log(`Restored into ${dataDir}. The audit trail is intact (${r.audit.count} entries, the newest records this restore). Everyone has to sign in again.`);
      return;
    }
    case 'verify': {
      const { db } = openLab(dataDir);
      const r = verifyAudit(db);
      console.log(r.ok ? `The audit log is intact (${r.count} entries).` : `The audit log has been altered at entry ${r.brokenAt}.`);
      const sig = verifySignatures(db);
      console.log(sig.ok ? `Every signed record matches its signature (${sig.count} signatures).` : `Signed records have changed since they were signed. Signatures: ${sig.mismatched.join(', ')}.`);
      const files = verifyAttachments(db, dataDir);
      console.log(files.ok ? `Every attached file matches its fingerprint (${files.count} attachments).` : `Attached files are missing or have changed. Missing: ${files.missing.join(', ') || 'none'}. Changed: ${files.altered.join(', ') || 'none'}.`);
      const anchors = verifyAnchors(db);
      if (anchors.count) {
        console.log(anchors.ok
          ? `Every anchor matches the audit log (${anchors.count} anchors, ${anchors.pending} waiting for a Bitcoin block). The newest covers entry ${anchors.latest!.audit_id}; ${anchors.uncovered} entries have been written since.`
          : `The audit log no longer matches what was anchored. Anchors: ${anchors.mismatched.join(', ')}.`);
      } else if (loadAnchoring(db).opentimestamps_url || loadAnchoring(db).rfc3161_url) console.log('Anchoring is switched on, and no anchor has been taken yet.');
      db.close();
      process.exitCode = r.ok && sig.ok && files.ok && anchors.ok ? 0 : 1;
      return;
    }
    case 'anchor': {
      const { db } = openLab(dataDir);
      const check = str(opts.check);
      if (check) {
        const p = checkProofFile(db, fs.readFileSync(path.resolve(check)));
        console.log(`${p.kind === 'opentimestamps' ? 'OpenTimestamps proof' : 'RFC 3161 timestamp'} for the hash ${p.digest}`);
        if (p.rfc3161) console.log(`Signed at ${p.rfc3161.time}${p.rfc3161.signer ? ` by ${p.rfc3161.signer}` : ''}. Signature ${p.rfc3161.signature_ok ? 'valid for the certificate in the file' : 'not checked'}.`);
        for (const b of p.opentimestamps?.bitcoin ?? []) console.log(`Leads to Bitcoin block ${b.height}, whose header must hold the merkle root ${b.merkle_root}.`);
        for (const u of p.opentimestamps?.pending ?? []) console.log(`Accepted by ${u}.`);
        if (p.audit && !p.chain_intact) console.log(`Entry ${p.audit.id} of the audit log carries this hash, but the log has been altered at or before that entry. Run "samplestead verify".`);
        else console.log(p.audit ? `Entry ${p.audit.id} of the audit log (${p.audit.at}) carries this hash. The log up to that entry is as it was when the proof was made.` : 'No entry of the audit log carries this hash. The log has changed since the proof was made, or the proof is from another lab.');
        db.close();
        process.exitCode = p.audit && p.chain_intact ? 0 : 1;
        return;
      }
      const r = await anchorNow({ db, actor: { id: null, name: 'command line' }, via: 'system', dataDir });
      for (const a of r.made) console.log(`Anchored entry ${a.audit_id} with ${a.kind} (${a.source}). Proof: ${path.join(dataDir, 'anchors', `audit-${a.audit_id}.${a.kind === 'opentimestamps' ? 'ots' : 'tsr'}`)}`);
      for (const a of r.confirmed) console.log(`The anchor of entry ${a.audit_id} has reached a Bitcoin block.`);
      for (const k of r.skipped) console.log(`Nothing new to anchor with ${k}.`);
      for (const e of r.errors) console.error(`${e.kind}: ${e.message}`);
      db.close();
      process.exitCode = r.errors.length ? 1 : 0;
      return;
    }
    case 'reset-password': {
      const { db } = openLab(dataDir);
      const name = str(opts.user), password = str(opts.password);
      if (!name || !password) throw new Error('Give --user NAME and --password NEW');
      const u = listUsers(db).find((x) => x.username === name.toLowerCase());
      if (!u) throw new Error(`No user called "${name}"`);
      updateUser({ db, actor: { id: null, name: 'command line' }, via: 'system', dataDir }, u.id, { password });
      console.log(`Password changed for ${u.username}. Existing sessions were signed out.`);
      db.close();
      return;
    }
    default:
      process.stderr.write(`Unknown command "${cmd}".\n\n${HELP}`);
      process.exitCode = 2;
  }
}

main().catch((e) => { console.error(e instanceof Error ? e.message : e); process.exit(1); });
