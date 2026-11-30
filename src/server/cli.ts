#!/usr/bin/env node
import fs from 'node:fs';
import path from 'node:path';
import { fileURLToPath } from 'node:url';
import { serve } from '@hono/node-server';
import { createApp } from './api.js';
import { LlmClient, loadLlmConfig, makeClient } from './agent/llm.js';
import { anchorDue, anchorNow, checkProofFile, loadAnchoring, verifyAnchors } from './anchor.js';
import { systemCtx, verifyAudit } from './audit.js';
import { listUsers, updateUser, userCount } from './auth.js';
import { DB, openDb } from './db.js';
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
  export           Write a full export next to the data (--format json | eln)
  backup           Write a copy of the database into <data>/backups now (the server also does this once a day)
  verify           Check that the audit log, the signed records and the attached files have not been altered
  anchor           Send the newest audit hash to the timestamping services set up in Settings and store the proofs
                   (--check FILE compares a proof file you kept elsewhere with the audit log as it is now)
  reset-password   Set a new password for a user (--user NAME --password NEW)

Options
  --data DIR       Where the lab's data lives (default ./samplestead-data, or SAMPLESTEAD_DATA)
  --port N         Port for the web app (default 4173, or PORT)
  --host HOST      Address to listen on (default 127.0.0.1; use 0.0.0.0 to share on your network)
  --https-only     Mark the session cookie Secure (use behind an HTTPS proxy)
  --user NAME      For mcp: the lab member the MCP client acts for (default: the first admin)
  --out FILE       For export: where to write the file
  --no-backup      For serve: do not take the automatic daily backup
  --answers FILE   For demo: replay the recorded answers in FILE instead of the built-in ones
  --record FILE    For serve and demo: write each answer of the connected model to FILE as a recording

The assistant needs a language model. Set one in Settings, or with environment variables:
  SAMPLESTEAD_LLM_PROVIDER=anthropic   SAMPLESTEAD_LLM_API_KEY=...   (or ANTHROPIC_API_KEY)
  SAMPLESTEAD_LLM_PROVIDER=ollama      SAMPLESTEAD_LLM_MODEL=qwen3   (runs fully on your machine)
The demo lab answers a fixed set of questions from recorded answers when no model is set, so it needs no key.
`;

function parseArgs(argv: string[]): { cmd: string; opts: Record<string, string | true> } {
  const opts: Record<string, string | true> = {};
  let cmd = '';
  for (let i = 0; i < argv.length; i++) {
    const a = argv[i]!;
    if (a.startsWith('--')) {
      const [k, inline] = a.slice(2).split('=', 2) as [string, string | undefined];
      if (inline !== undefined) opts[k] = inline;
      else if (argv[i + 1] !== undefined && !argv[i + 1]!.startsWith('--')) opts[k] = argv[++i]!;
      else opts[k] = true;
    } else if (a === '-h') opts.help = true;
    else if (a === '-v') opts.version = true;
    else if (!cmd) cmd = a;
  }
  return { cmd: cmd || 'serve', opts };
}

const str = (v: string | true | undefined): string | undefined => (typeof v === 'string' ? v : undefined);

function openLab(dataDir: string): { db: DB; file: string } {
  fs.mkdirSync(dataDir, { recursive: true });
  const file = path.join(dataDir, 'lab.db');
  return { db: openDb(file), file };
}

async function main(): Promise<void> {
  const { cmd, opts } = parseArgs(process.argv.slice(2));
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
      const app = createApp({ db, dataDir, runner, webDir, secureCookies: !!opts['https-only'], llmFallback, llmWrap, replayDelayMs: 350 });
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
      if (format !== 'json' && format !== 'eln') throw new Error('--format must be json or eln');
      const out = path.resolve(str(opts.out) ?? path.join(dataDir, `samplestead-export-${new Date().toISOString().slice(0, 10)}.${format}`));
      fs.writeFileSync(out, format === 'json' ? JSON.stringify(exportJson(db), null, 2) : exportEln(db, dataDir));
      console.log(`Wrote ${out}`);
      db.close();
      return;
    }
    case 'backup': {
      const { db } = openLab(dataDir);
      const b = makeBackup(db, dataDir, { stamp: true });
      console.log(`Wrote ${path.join(dataDir, 'backups', b.file)} (${Math.round(b.size / 1024)} KB)`);
      db.close();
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
