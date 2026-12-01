import crypto from 'node:crypto';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { Readable } from 'node:stream';
import { Context, Hono } from 'hono';
import { getCookie, setCookie, deleteCookie } from 'hono/cookie';
import { streamSSE } from 'hono/streaming';
import { z } from 'zod';
import { ViewSpecError } from '../shared/viewspec.js';
import { AgentStep, ask, deleteConversation, getConversation, listConversations } from './agent/agent.js';
import { suggestImportByRules, suggestImportWithModel } from './agent/assist.js';
import { DEMO_ANSWERS } from './agent/demo-answers.js';
import { replayClient } from './agent/replay.js';
import { DEFAULT_ANTHROPIC_MODEL, DEFAULT_LLM, LlmClient, LlmConfig, LlmError, OLLAMA_BASE_URL, isLocalUrl, loadLlmConfig, makeClient } from './agent/llm.js';
import { confirmProposal, getProposal, listProposals, rejectProposal } from './agent/proposals.js';
import { Fetch, anchorNow, anchorProof, listAnchors, loadAnchoring, proofName, saveAnchoring, verifyAnchors } from './anchor.js';
import { Ctx, audit, auditTable, cleanReason, history, listAudit, verifyAudit } from './audit.js';
import { User, confirmPassword, createUser, getSetting, hasPassword, listUsers, loadSecurity, login, logout, saveSecurity, sessionAgeMs, setSetting, updateUser, userCount, userFromToken } from './auth.js';
import { backupArchiveName, writeBackupArchive } from './backup.js';
import { exportCrateZip } from './crate.js';
import { createDashboard, deleteDashboard, getDashboard, listDashboards, pinView, renameDashboard, reorderViews, unpinView, updatePin } from './dashboards.js';
import { AppError, DB, all, bad, get, notFound } from './db.js';
import { deleteTemplate, listBackups, listEvents, listOrders, listReviews, listTemplates, makeBackup, placeSamples, receiveOrder, recordEvent, requestOrder, reviewEntry, saveTemplate, setOrderStatus, today } from './extras.js';
import { exportEln, exportJson, samplesTable } from './exporters.js';
import { applyResultImport, applySampleImport, buildResultRows, planSampleImport, suggestResultMapping } from './importers.js';
import { HttpFetch, SsoError, beginSignIn, describeOidc, discover, finishSignIn, loadOidc, saveOidc } from './oidc.js';
import { buildOpenApi, renderDocs } from './openapi.js';
import { MAX_ATTACHMENT, addAttachment, addProtocolVersion, approveProtocolVersion, archiveProtocol, createEntry, createProtocol, getEntry, getProtocol, listEntries, listProtocols, lockEntry, readAttachment, updateEntry, verifyAttachments } from './notebook.js';
import { labToday, registerLabRoutes } from './labroutes.js';
import { QueryRunner } from './queryrunner.js';
import { createResultSet, deleteResultSet, getResultSet, listResultSets } from './results.js';
import { aliquot, boxContents, createLocation, createSample, createType, findSampleByCode, freeSlots, lineage, listLocations, listSamples, listTypes, moveSamples, sampleDetail, updateLocation, updateSample, updateType } from './samples.js';
import { search } from './search.js';
import { listSignatures, signAttachment, signaturesOf, verifySignatures } from './signatures.js';
import { seedDemo, seedStarterTypes } from './seed.js';
import { Table, detectPlateGrid, parseDelimited, readTabular, readXlsx, toCsv, toTable, writeXlsx } from './tabular.js';
import { VERSION } from './version.js';
import { runView } from './viewrun.js';

export interface AppDeps {
  db: DB;
  dataDir: string;
  runner: QueryRunner;
  /** directory holding the built web app, when serving it */
  webDir?: string;
  /** tests inject a scripted model here */
  llmOverride?: LlmClient | null;
  /** used while no model is set up: the demo lab passes a client that replays recorded answers */
  llmFallback?: LlmClient;
  /** wraps the configured model, for example to record its answers */
  llmWrap?: (client: LlmClient) => LlmClient;
  /** a pause per replayed turn, so recorded steps appear one after the other */
  replayDelayMs?: number;
  /** set when the server is only reachable over HTTPS, so the session cookie is marked Secure */
  secureCookies?: boolean;
  /** tests stand in for the timestamping services here */
  anchorFetch?: Fetch;
  /** tests stand in for the identity provider here */
  ssoFetch?: HttpFetch;
}

type Env = { Variables: { user: User; ctx: Ctx } };
const COOKIE = 'samplestead_session';
const SSO_COOKIE = 'samplestead_sso';
/** a first password can be set without the old one only this soon after a single sign-on */
const FRESH_SESSION_MS = 10 * 60_000;
const SAFE_INLINE = new Set(['image/png', 'image/jpeg', 'image/gif', 'image/webp', 'application/pdf', 'text/plain', 'text/csv']);

interface Upload { id: string; userId: number; filename: string; mime: string; bytes: Buffer; table: Table; grid: string[][] | null; sheets?: string[]; at: number }

export function createApp(deps: AppDeps): Hono<Env> {
  const { db, dataDir, runner } = deps;
  const app = new Hono<Env>();
  const uploads = new Map<string, Upload>();
  const demoReplay = replayClient(DEMO_ANSWERS, { delayMs: deps.replayDelayMs });
  const llm = (): { client: LlmClient | null; cfg: LlmConfig } => {
    const cfg = loadLlmConfig(db);
    if (deps.llmOverride !== undefined) return { client: deps.llmOverride, cfg };
    const made = makeClient(cfg);
    if (made) return { client: deps.llmWrap ? deps.llmWrap(made) : made, cfg };
    // the demo lab, however it was loaded, answers from recordings until a model is connected
    return { client: deps.llmFallback ?? (getSetting(db, 'demo_lab', false) ? demoReplay : null), cfg };
  };

  /* ───────── errors and headers ───────── */
  app.onError((err, c) => {
    if (err instanceof AppError) return c.json({ error: err.message, details: err.details }, err.status as 400);
    if (err instanceof LlmError) return c.json({ error: err.message }, err.status as 400);
    if (err instanceof ViewSpecError) return c.json({ error: 'This view is not valid', details: err.issues }, 400);
    if (err instanceof z.ZodError) return c.json({ error: 'The request is not valid', details: err.issues.slice(0, 10).map((i) => `${i.path.join('.')}: ${i.message}`) }, 400);
    if (err instanceof SyntaxError) return c.json({ error: 'The request body is not valid JSON' }, 400);
    console.error(err);
    return c.json({ error: 'Something went wrong on the server' }, 500);
  });
  app.use('*', async (c, next) => {
    await next();
    c.header('X-Content-Type-Options', 'nosniff');
    c.header('Referrer-Policy', 'no-referrer');
    c.header('X-Frame-Options', 'DENY');
    // no inline scripts, no eval, and no connections anywhere but this server
    if (!c.res.headers.has('Content-Security-Policy')) c.header('Content-Security-Policy', "default-src 'self'; img-src 'self' data: blob:; style-src 'self' 'unsafe-inline'; script-src 'self'; connect-src 'self'; object-src 'none'; base-uri 'none'; frame-ancestors 'none'; form-action 'self'");
  });

  const api = new Hono<Env>();

  /* every request that changes something must carry a custom header and come from this origin */
  api.use('*', async (c, next) => {
    if (!['GET', 'HEAD', 'OPTIONS'].includes(c.req.method)) {
      if (c.req.header('x-samplestead') !== '1') throw new AppError(403, 'Missing request header');
      const origin = c.req.header('origin');
      if (origin) {
        let host = '';
        try { host = new URL(origin).host; } catch { /* malformed */ }
        if (host !== c.req.header('host')) throw new AppError(403, 'Cross-site request refused');
      }
    }
    await next();
  });

  const num = (v: string | undefined, label = 'id'): number => {
    const n = Number(v);
    if (!Number.isInteger(n) || n < 1) throw bad(`${label} is not valid`);
    return n;
  };
  const body = async <T = Record<string, unknown>>(c: Context): Promise<T> => {
    const text = await c.req.text();
    if (text.length > 8_000_000) throw new AppError(413, 'The request is too large');
    const parsed = text ? JSON.parse(text) : {};
    if (!parsed || typeof parsed !== 'object' || Array.isArray(parsed)) throw bad('The request body must be a JSON object');
    return parsed as T;
  };
  const llmState = () => {
    const { client, cfg } = llm();
    return { configured: !!client, label: client?.label ?? null, local: client?.local ?? false, provider: cfg.provider, replay: !!client?.replay, examples: client?.examples ?? null };
  };

  /* ───────── public: state, first-run setup, sign-in ───────── */
  api.get('/state', (c) => {
    const user = userFromToken(db, getCookie(c, COOKIE));
    const sso = loadOidc(db);
    return c.json({ version: VERSION, setup_needed: userCount(db) === 0, user: user && { ...user, has_password: hasPassword(db, user.id) }, llm: user ? llmState() : null, sso: sso.enabled ? { label: sso.label } : null });
  });
  /* for container health checks and load balancers: the server answers and can read its database */
  api.get('/health', (c) => { get(db, 'SELECT 1'); return c.json({ ok: true, version: VERSION }); });
  /* the API described for machines and for people */
  api.get('/openapi.json', (c) => c.json(buildOpenApi(app.routes)));
  api.get('/docs', (c) => c.html(renderDocs(app.routes)));
  const startSession = (c: Context, username: string, password: string) => {
    const { token, user } = login(db, username, password);
    setCookie(c, COOKIE, token, { httpOnly: true, sameSite: 'Lax', path: '/', maxAge: 30 * 86400, secure: !!deps.secureCookies });
    return user;
  };
  api.post('/setup', async (c) => {
    if (userCount(db) > 0) throw new AppError(409, 'This lab is already set up');
    const b = await body<{ username?: string; display_name?: string; password?: string; demo?: boolean }>(c);
    const sys: Ctx = { db, actor: { id: null, name: 'system' }, via: 'system', dataDir };
    if (b.demo) {
      const d = seedDemo(db, dataDir);
      return c.json({ user: startSession(c, d.username, d.password), demo: true });
    }
    const u = createUser(sys, { username: String(b.username ?? ''), display_name: String(b.display_name ?? ''), password: String(b.password ?? ''), role: 'admin' });
    seedStarterTypes({ db, actor: { id: u.id, name: u.display_name, role: 'admin' }, via: 'user', dataDir });
    return c.json({ user: startSession(c, u.username, String(b.password)), demo: false });
  });
  api.post('/login', async (c) => {
    const b = await body<{ username?: string; password?: string }>(c);
    return c.json({ user: startSession(c, String(b.username ?? ''), String(b.password ?? '')) });
  });
  api.post('/logout', (c) => {
    const t = getCookie(c, COOKIE);
    if (t) logout(db, t);
    deleteCookie(c, COOKIE, { path: '/' });
    return c.json({ ok: true });
  });

  /* single sign-on: off until an admin sets it up. The browser leaves for the identity provider and comes back with a code */
  const origin = (c: Context) => new URL(c.req.url).origin;
  api.get('/auth/oidc/login', async (c) => {
    if (!loadOidc(db).enabled) throw new AppError(404, 'Single sign-on is not switched on');
    try {
      const { url, state } = await beginSignIn(db, origin(c), deps.ssoFetch);
      setCookie(c, SSO_COOKIE, state, { httpOnly: true, sameSite: 'Lax', path: '/api/auth/oidc', maxAge: 600, secure: !!deps.secureCookies });
      return c.redirect(url, 302);
    } catch (e) {
      if (!(e instanceof SsoError)) throw e;
      console.error(`Single sign-on: ${e.message}`);
      return c.redirect(`/?sso_error=${e.code}`, 302);
    }
  });
  api.get('/auth/oidc/callback', async (c) => {
    const q = c.req.query();
    const cookieState = getCookie(c, SSO_COOKIE);
    deleteCookie(c, SSO_COOKIE, { path: '/api/auth/oidc' });
    try {
      const { token } = await finishSignIn(db, dataDir, { state: q.state, cookieState, code: q.code, error: q.error, errorDescription: q.error_description }, deps.ssoFetch);
      setCookie(c, COOKIE, token, { httpOnly: true, sameSite: 'Lax', path: '/', maxAge: 30 * 86400, secure: !!deps.secureCookies });
      return c.redirect('/', 302);
    } catch (e) {
      if (!(e instanceof SsoError)) throw e;
      console.error(`Single sign-on: ${e.message}`);
      return c.redirect(`/?sso_error=${e.code}`, 302);
    }
  });

  /* ───────── everything below needs a signed-in user ───────── */
  api.use('*', async (c, next) => {
    const user = userFromToken(db, getCookie(c, COOKIE));
    if (!user) throw new AppError(401, 'Please sign in');
    c.set('user', user);
    // a reason for the change, when the person gave one, travels in a header and is stored with the audit row
    let reason: string | null = null;
    try { reason = cleanReason(decodeURIComponent(c.req.header('x-change-reason') ?? '')); } catch { /* not valid percent-encoding */ }
    c.set('ctx', { db, actor: { id: user.id, name: user.display_name, role: user.role }, via: 'user', dataDir, ...(reason ? { reason } : {}) });
    await next();
  });
  const admin = (c: Context<Env>) => { if (c.get('user').role !== 'admin') throw new AppError(403, 'Only an admin can do this'); };

  /* users */
  api.get('/people', (c) => c.json(all(db, 'SELECT id, display_name, active FROM person ORDER BY display_name')));
  api.get('/users', (c) => { admin(c); return c.json(listUsers(db)); });
  api.post('/users', async (c) => { admin(c); return c.json(createUser(c.get('ctx'), await body(c))); });
  api.patch('/users/:id', async (c) => {
    const id = num(c.req.param('id'));
    const b = await body<{ display_name?: string; role?: 'admin' | 'member'; active?: boolean; password?: string; current_password?: string }>(c);
    const me = c.get('user');
    if (me.role !== 'admin') {
      if (id !== me.id) throw new AppError(403, 'Only an admin can change other people');
      if (b.role !== undefined || b.active !== undefined) throw new AppError(403, 'Only an admin can change roles');
    }
    if (id === me.id && b.password !== undefined && !hasPassword(db, me.id)) {
      // an account that came in through single sign-on has no password yet. The first one is set right after a sign-in there
      const age = sessionAgeMs(db, getCookie(c, COOKIE));
      if (age === null || age > FRESH_SESSION_MS) throw new AppError(403, 'Sign out, sign in again through single sign-on, and set the password within ten minutes');
    } else if (id === me.id && b.password !== undefined) {
      // changing your own password needs the current one
      try { confirmPassword(db, me.id, b.current_password, 'password change'); } catch (e) { if (e instanceof AppError && e.status === 429) throw e; throw bad('The current password is not correct'); }
    }
    const { current_password: _cp, ...patch } = b;
    const u = updateUser(c.get('ctx'), id, patch);
    if (id === me.id && b.password !== undefined) startSession(c, me.username, b.password);
    return c.json(u);
  });

  /* sample types */
  api.get('/types', (c) => c.json(listTypes(db, c.req.query('archived') === '1')));
  api.post('/types', async (c) => { admin(c); return c.json(createType(c.get('ctx'), await body(c))); });
  api.patch('/types/:id', async (c) => { admin(c); return c.json(updateType(c.get('ctx'), num(c.req.param('id')), await body(c))); });

  /* locations */
  api.get('/locations', (c) => c.json(listLocations(db)));
  api.post('/locations', async (c) => c.json(createLocation(c.get('ctx'), await body(c))));
  api.patch('/locations/:id', async (c) => c.json(updateLocation(c.get('ctx'), num(c.req.param('id')), await body(c))));
  api.get('/locations/:id/box', (c) => c.json(boxContents(db, num(c.req.param('id')))));
  api.get('/locations/:id/free', (c) => c.json(freeSlots(db, num(c.req.param('id')))));

  /* samples */
  const sampleQuery = (c: Context) => {
    const q = c.req.query();
    return {
      type_id: q.type_id ? num(q.type_id, 'type') : undefined, status: q.status || undefined, q: q.q || undefined,
      location_id: q.location_id ? num(q.location_id, 'location') : undefined,
      inventory: q.inventory === undefined ? undefined : q.inventory === '1',
      ids: q.ids ? q.ids.split(',').map((x) => num(x)) : undefined,
      limit: q.limit ? Math.min(Number(q.limit) || 100, 1000) : 100, offset: Number(q.offset) || 0, sort: q.sort || undefined,
    };
  };
  api.get('/samples', (c) => c.json(listSamples(db, sampleQuery(c))));
  api.post('/samples', async (c) => c.json(createSample(c.get('ctx'), await body(c))));
  api.post('/samples/move', async (c) => {
    const b = await body<{ moves?: { id: number; location_id: number | null; position?: string | null }[] }>(c);
    if (!Array.isArray(b.moves) || !b.moves.length) throw bad('No moves given');
    return c.json(moveSamples(c.get('ctx'), b.moves));
  });
  api.post('/samples/bulk', async (c) => {
    const b = await body<{ ids?: number[]; patch?: { status?: string } }>(c);
    if (!Array.isArray(b.ids) || !b.ids.length || b.ids.length > 1000) throw bad('Choose between 1 and 1000 samples');
    if (!b.patch?.status) throw bad('Only the status can be changed in bulk');
    return c.json(b.ids.map((id) => updateSample(c.get('ctx'), num(String(id)), { status: b.patch!.status })).length);
  });
  api.post('/samples/place', async (c) => {
    const b = await body<{ ids?: number[]; location_id?: number | null }>(c);
    if (!Array.isArray(b.ids)) throw bad('No samples given');
    return c.json(placeSamples(c.get('ctx'), b.ids.map((x) => num(String(x))), b.location_id == null ? null : num(String(b.location_id), 'location')));
  });
  api.post('/samples/events', async (c) => {
    // the same event for a list of samples, for example a thaw of everything just scanned
    const b = await body<{ ids?: number[]; kind?: string; note?: string }>(c);
    if (!Array.isArray(b.ids) || !b.ids.length || b.ids.length > 400) throw bad('Choose between 1 and 400 samples');
    if (b.kind !== 'thaw' && b.kind !== 'note') throw bad('Only a thaw or a note can be recorded for several samples at once');
    return c.json(b.ids.map((id) => recordEvent(c.get('ctx'), num(String(id)), { kind: b.kind!, note: b.note }).event));
  });
  api.get('/samples/code/:code', (c) => {
    const s = findSampleByCode(db, c.req.param('code'));
    if (!s) throw notFound('Sample');
    return c.json(sampleDetail(db, s.id));
  });
  api.get('/samples/:id', (c) => c.json(sampleDetail(db, num(c.req.param('id')))));
  api.patch('/samples/:id', async (c) => c.json(updateSample(c.get('ctx'), num(c.req.param('id')), await body(c))));
  api.post('/samples/:id/aliquot', async (c) => c.json(aliquot(c.get('ctx'), num(c.req.param('id')), await body(c))));
  api.get('/samples/:id/events', (c) => c.json(listEvents(db, num(c.req.param('id')))));
  api.post('/samples/:id/events', async (c) => c.json(recordEvent(c.get('ctx'), num(c.req.param('id')), await body(c))));
  api.get('/samples/:id/lineage', (c) => c.json(lineage(db, num(c.req.param('id')))));
  api.get('/history/:entity/:id', (c) => {
    const entity = c.req.param('entity');
    if (!['sample', 'entry', 'protocol', 'location', 'sample_type', 'result_set', 'dashboard', 'order', 'equipment', 'training_record', 'deviation', 'change_request'].includes(entity)) throw bad('Unknown record kind');
    return c.json(history(db, entity, num(c.req.param('id'))));
  });

  /* protocols */
  api.get('/protocols', (c) => c.json(listProtocols(db)));
  api.post('/protocols', async (c) => c.json(createProtocol(c.get('ctx'), await body(c))));
  api.get('/protocols/:id', (c) => c.json(getProtocol(db, num(c.req.param('id')))));
  api.post('/protocols/:id/versions', async (c) => c.json(addProtocolVersion(c.get('ctx'), num(c.req.param('id')), await body(c))));
  api.post('/protocols/versions/:id/approve', async (c) => {
    const b = await body<{ password?: string; comment?: string }>(c);
    return c.json(approveProtocolVersion(c.get('ctx'), num(c.req.param('id')), { password: b.password, comment: b.comment }));
  });
  api.patch('/protocols/:id', async (c) => c.json(archiveProtocol(c.get('ctx'), num(c.req.param('id')), !!(await body<{ archived?: boolean }>(c)).archived)));

  /* notebook */
  api.get('/entries', (c) => c.json(listEntries(db, { q: c.req.query('q'), sample_id: c.req.query('sample_id') ? num(c.req.query('sample_id')) : undefined, limit: Number(c.req.query('limit')) || 100, offset: Number(c.req.query('offset')) || 0 })));
  api.post('/entries', async (c) => c.json(createEntry(c.get('ctx'), await body(c))));
  api.get('/entries/:id', (c) => { const id = num(c.req.param('id')); return c.json({ ...getEntry(db, id), reviews: listReviews(db, id), signatures: listSignatures(db, id) }); });
  api.post('/entries/:id/review', async (c) => { const b = await body<{ password?: string; comment?: string }>(c); return c.json(reviewEntry(c.get('ctx'), num(c.req.param('id')), { password: b.password, comment: String(b.comment ?? '') })); });
  api.get('/templates', (c) => c.json(listTemplates(db)));
  api.post('/templates', async (c) => c.json(saveTemplate(c.get('ctx'), await body(c))));
  api.delete('/templates/:id', (c) => { deleteTemplate(c.get('ctx'), num(c.req.param('id'))); return c.json({ ok: true }); });

  /* today, and the order list */
  api.get('/today', (c) => c.json({ ...today(db, c.get('user').id), ...labToday(db, c.get('user')) }));
  api.get('/orders', (c) => c.json(listOrders(db, c.req.query('status') || undefined)));
  api.post('/orders', async (c) => c.json(requestOrder(c.get('ctx'), await body(c))));
  api.patch('/orders/:id', async (c) => c.json(setOrderStatus(c.get('ctx'), num(c.req.param('id')), String((await body(c)).status ?? '') as 'ordered')));
  api.post('/orders/:id/receive', async (c) => c.json(receiveOrder(c.get('ctx'), num(c.req.param('id')), await body(c))));
  api.patch('/entries/:id', async (c) => c.json(updateEntry(c.get('ctx'), num(c.req.param('id')), await body(c))));
  api.post('/entries/:id/lock', async (c) => {
    const id = num(c.req.param('id'));
    const b = await body<{ password?: string; comment?: string }>(c);
    return c.json({ ...lockEntry(c.get('ctx'), id, { password: b.password, comment: b.comment }), reviews: listReviews(db, id), signatures: listSignatures(db, id) });
  });

  /* attachments */
  const readFile = async (c: Context): Promise<{ filename: string; mime: string; bytes: Buffer }> => {
    const len = Number(c.req.header('content-length') ?? 0);
    if (len > MAX_ATTACHMENT + 1_000_000) throw new AppError(413, 'Files are limited to 50 MB');
    const form = await c.req.parseBody();
    const f = form.file;
    if (!(f instanceof File)) throw bad('No file was sent');
    if (f.size > MAX_ATTACHMENT) throw new AppError(413, 'Files are limited to 50 MB');
    return { filename: f.name || 'file', mime: f.type || 'application/octet-stream', bytes: Buffer.from(await f.arrayBuffer()) };
  };
  api.post('/attachments', async (c) => {
    const kind = c.req.query('owner_kind');
    if (kind !== 'entry' && kind !== 'sample' && kind !== 'result_set') throw bad('owner_kind must be entry, sample or result_set');
    const f = await readFile(c);
    return c.json(addAttachment(c.get('ctx'), kind, num(c.req.query('owner_id')), f.filename, f.mime, f.bytes));
  });
  api.get('/attachments', (c) => c.json(all<{ id: number }>(db, 'SELECT * FROM attachment WHERE owner_kind = ? AND owner_id = ? ORDER BY id', c.req.query('owner_kind') ?? '', num(c.req.query('owner_id'))).map((a) => ({ ...a, signatures: signaturesOf(db, 'attachment', a.id) }))));
  api.post('/attachments/:id/sign', async (c) => {
    const b = await body<{ password?: string; meaning?: string; comment?: string }>(c);
    return c.json(signAttachment(c.get('ctx'), num(c.req.param('id')), { password: b.password, meaning: b.meaning, comment: b.comment }));
  });
  api.get('/attachments/:id', (c) => {
    const { meta, data } = readAttachment(db, dataDir, num(c.req.param('id')));
    const inline = SAFE_INLINE.has(meta.mime) && c.req.query('download') !== '1';
    // anything that a browser could run (HTML, SVG, scripts) is always sent as a download
    return new Response(new Uint8Array(data), { headers: {
      'Content-Type': inline ? meta.mime : 'application/octet-stream',
      'Content-Disposition': `${inline ? 'inline' : 'attachment'}; filename*=UTF-8''${encodeURIComponent(meta.filename)}`,
      'Content-Security-Policy': "default-src 'none'; sandbox", 'X-Content-Type-Options': 'nosniff', 'Cache-Control': 'private, max-age=3600',
    } });
  });

  /* results */
  api.get('/results', (c) => c.json(listResultSets(db)));
  api.post('/results', async (c) => {
    const b = await body<{ meta?: never; rows?: never[] }>(c);
    return c.json(createResultSet(c.get('ctx'), b.meta ?? ({} as never), Array.isArray(b.rows) ? b.rows : []));
  });
  api.get('/results/:id', (c) => c.json({ ...getResultSet(db, num(c.req.param('id'))), attachments: all(db, `SELECT * FROM attachment WHERE owner_kind = 'result_set' AND owner_id = ?`, num(c.req.param('id'))) }));
  api.delete('/results/:id', (c) => {
    const id = num(c.req.param('id'));
    const rs = get<{ created_by: number | null }>(db, 'SELECT created_by FROM result_set WHERE id = ?', id);
    if (!rs) throw notFound('Result set');
    if (c.get('user').role !== 'admin' && rs.created_by !== c.get('user').id) throw new AppError(403, 'Only the person who imported it or an admin can delete a result set');
    if (!c.get('ctx').reason) throw bad('Give a reason for deleting this result set. It is kept in the history');
    deleteResultSet(c.get('ctx'), id);
    return c.json({ ok: true });
  });

  /* ───────── import ───────── */
  const takeUpload = (c: Context<Env>, id: unknown): Upload => {
    const u = uploads.get(String(id ?? ''));
    if (!u || u.userId !== c.get('user').id) throw bad('The uploaded file is no longer available. Upload it again');
    return u;
  };
  const describe = (u: Upload) => ({ upload_id: u.id, filename: u.filename, headers: u.table.headers, row_count: u.table.rows.length, preview: u.table.rows.slice(0, 15), sheets: u.sheets, is_plate_grid: !!u.grid && !!detectPlateGrid(u.grid) });
  api.post('/import/upload', async (c) => {
    const f = await readFile(c);
    for (const [k, u] of uploads) if (Date.now() - u.at > 60 * 60_000) uploads.delete(k);
    if (uploads.size > 40) uploads.delete(uploads.keys().next().value as string);
    const sheet = c.req.query('sheet') || undefined;
    const isXlsx = (f.bytes[0] === 0x50 && f.bytes[1] === 0x4b) || /\.xlsx$/i.test(f.filename);
    let table: Table & { sheets?: string[] };
    let grid: string[][];
    if (isXlsx) { const x = readXlsx(f.bytes, sheet); grid = x.grid; table = { ...toTable(grid), sheets: x.sheets }; }
    else { table = readTabular(f.filename, f.bytes); grid = parseDelimited(new TextDecoder().decode(f.bytes)); }
    if (!table.headers.length) throw bad('The file is empty');
    const u: Upload = { id: crypto.randomBytes(12).toString('hex'), userId: c.get('user').id, filename: f.filename, mime: f.mime, bytes: f.bytes, table, grid, sheets: table.sheets, at: Date.now() };
    uploads.set(u.id, u);
    return c.json(describe(u));
  });
  api.post('/import/samples/suggest', async (c) => {
    const b = await body<{ upload_id?: string; use_model?: boolean }>(c);
    const u = takeUpload(c, b.upload_id);
    const { client } = llm();
    const s = b.use_model && client ? await suggestImportWithModel(db, client, u.table, u.filename) : suggestImportByRules(db, u.table, u.filename);
    return c.json(s);
  });
  const importInput = (c: Context<Env>, b: Record<string, unknown>) => {
    const u = takeUpload(c, b.upload_id);
    return { table: u.table, type_id: b.type_id == null ? undefined : num(String(b.type_id), 'type'), new_type: b.new_type as never, mapping: (b.mapping ?? {}) as Record<string, string | null>, default_location_id: b.default_location_id == null ? null : num(String(b.default_location_id), 'location') };
  };
  api.post('/import/samples/plan', async (c) => {
    const plan = planSampleImport(db, importInput(c, await body(c)));
    return c.json({ ...plan, rows: plan.rows.filter((r) => r.errors.length || r.warnings.length).slice(0, 200).concat(plan.rows.filter((r) => !r.errors.length && !r.warnings.length).slice(0, 25)) });
  });
  api.post('/import/samples/apply', async (c) => {
    const b = await body(c);
    if (b.new_type && c.get('user').role !== 'admin') throw new AppError(403, 'Only an admin can create a sample type. Ask an admin, or import into an existing type');
    const out = applySampleImport({ ...c.get('ctx'), via: 'import' }, importInput(c, b));
    uploads.delete(String(b.upload_id));
    return c.json({ created: out.created, type_id: out.type_id, sample_ids: out.sample_ids.slice(0, 2000) });
  });
  const resultTable = (u: Upload): { table: Table; plate: boolean } => {
    const wells = u.grid ? detectPlateGrid(u.grid) : null;
    return wells ? { table: { headers: ['Well', 'Value'], rows: wells.map((w) => [w.well, w.value]) }, plate: true } : { table: u.table, plate: false };
  };
  api.post('/import/results/suggest', async (c) => {
    const u = takeUpload(c, (await body(c)).upload_id);
    const { table, plate } = resultTable(u);
    return c.json({ plate_grid: plate, headers: table.headers, row_count: table.rows.length, preview: table.rows.slice(0, 12), mapping: suggestResultMapping(table) });
  });
  api.post('/import/results/apply', async (c) => {
    const b = await body<{ upload_id?: string; layout_upload_id?: string | null; mapping?: never; meta?: never; dry_run?: boolean }>(c);
    const u = takeUpload(c, b.upload_id);
    const layout = b.layout_upload_id ? takeUpload(c, b.layout_upload_id).table : null;
    const input = { table: resultTable(u).table, mapping: b.mapping as never, layout, meta: (b.meta ?? {}) as never };
    if (b.dry_run) {
      const { rows, errors } = buildResultRows(input);
      return c.json({ errors, row_count: rows.length, preview: rows.slice(0, 12), with_compound: rows.filter((r) => r.compound).length, with_sample: rows.filter((r) => r.sample_code).length });
    }
    const rs = applyResultImport(c.get('ctx'), input);
    // the raw instrument file is kept with the result set
    addAttachment(c.get('ctx'), 'result_set', rs.id, u.filename, u.mime, u.bytes);
    uploads.delete(u.id);
    return c.json(rs);
  });

  /* ───────── export ───────── */
  const download = (data: Uint8Array | string, filename: string, mime: string) =>
    new Response(typeof data === 'string' ? data : new Uint8Array(data), { headers: { 'Content-Type': mime, 'Content-Disposition': `attachment; filename="${filename}"`, 'Cache-Control': 'no-store' } });
  const stamp = () => new Date().toISOString().slice(0, 10);
  api.get('/export/samples.csv', (c) => { const t = samplesTable(db, sampleQuery(c)); return download(`﻿${toCsv(t.headers, t.rows)}`, `samples-${stamp()}.csv`, 'text/csv; charset=utf-8'); });
  api.get('/export/samples.xlsx', (c) => { const t = samplesTable(db, sampleQuery(c)); return download(writeXlsx([{ name: 'Samples', ...t }]), `samples-${stamp()}.xlsx`, 'application/vnd.openxmlformats-officedocument.spreadsheetml.sheet'); });
  api.get('/export/results/:id.csv', (c) => {
    const rs = getResultSet(db, num(c.req.param('id')), 200_000);
    const headers = ['sample', 'well', 'analyte', 'value', 'text_value', 'unit', 'compound', 'dose', 'dose_unit', 'replicate'];
    return download(`﻿${toCsv(headers, rs.rows.map((r) => { const o = r as Record<string, unknown>; return [o.sample_code, o.well, o.analyte, o.value, o.text_value, o.unit, o.compound, o.dose, o.dose_unit, o.replicate]; }))}`, `results-${rs.id}.csv`, 'text/csv; charset=utf-8');
  });
  api.get('/export/all.json', (c) => { admin(c); return download(JSON.stringify(exportJson(db), null, 2), `samplestead-${stamp()}.json`, 'application/json'); });
  api.get('/export/all.eln', (c) => { admin(c); return download(exportEln(db, dataDir), `samplestead-${stamp()}.eln`, 'application/vnd.eln+zip'); });
  api.get('/export/all.crate.zip', (c) => { admin(c); audit(c.get('ctx'), 'export', 'crate', null, null, null); return download(exportCrateZip(db, dataDir), `samplestead-${stamp()}.crate.zip`, 'application/zip'); });
  api.get('/export/backup.tar', (c) => {
    admin(c);
    // the note goes into the history first, so the backup holds it
    audit(c.get('ctx'), 'backup', 'settings', null, null, { kind: 'full', to: 'download' });
    const name = backupArchiveName();
    const tmp = path.join(os.tmpdir(), `${crypto.randomBytes(8).toString('hex')}-${name}`);
    try { writeBackupArchive(db, dataDir, tmp); } catch (e) { fs.rmSync(tmp, { force: true }); throw e; }
    const file = fs.createReadStream(tmp);
    file.on('close', () => fs.rmSync(tmp, { force: true }));
    return new Response(Readable.toWeb(file) as ReadableStream, { headers: { 'Content-Type': 'application/x-tar', 'Content-Length': String(fs.statSync(tmp).size), 'Content-Disposition': `attachment; filename="${name}"`, 'Cache-Control': 'no-store' } });
  });
  api.get('/export/backup.db', (c) => {
    admin(c);
    // a consistent copy of the live database, made by SQLite itself
    const tmp = path.join(os.tmpdir(), `samplestead-backup-${crypto.randomBytes(8).toString('hex')}.db`);
    try {
      db.prepare('VACUUM INTO ?').run(tmp);
      return download(new Uint8Array(fs.readFileSync(tmp)), `samplestead-backup-${stamp()}.db`, 'application/vnd.sqlite3');
    } finally { fs.rmSync(tmp, { force: true }); }
  });

  api.get('/backups', (c) => { admin(c); return c.json({ dir: path.join(path.resolve(dataDir), 'backups'), backups: listBackups(dataDir) }); });
  api.post('/backups', (c) => { admin(c); const b = makeBackup(db, dataDir, { stamp: true }); audit(c.get('ctx'), 'backup', 'settings', null, null, { file: b.file }); return c.json(b); });

  /* audit and search */
  api.get('/audit', (c) => c.json(listAudit(db, { limit: Number(c.req.query('limit')) || 100, offset: Number(c.req.query('offset')) || 0, entity: c.req.query('entity') || undefined, via: c.req.query('via') || undefined })));
  api.get('/audit/verify', (c) => c.json({ ...verifyAudit(db), signatures: verifySignatures(db), attachments: verifyAttachments(db, dataDir), anchors: verifyAnchors(db) }));
  api.get('/audit/anchors', (c) => { const s = loadAnchoring(db); return c.json({ enabled: !!(s.opentimestamps_url || s.rfc3161_url), anchors: listAnchors(db) }); });
  api.post('/audit/anchors', async (c) => { admin(c); return c.json(await anchorNow(c.get('ctx'), { fetch: deps.anchorFetch })); });
  api.get('/audit/anchors/:id/proof', (c) => {
    const p = anchorProof(db, Number(c.req.param('id')));
    if (!p) throw notFound('Anchor');
    return download(new Uint8Array(p.proof), proofName(p.anchor), 'application/octet-stream');
  });
  api.get('/export/audit.csv', (c) => {
    admin(c);
    const t = auditTable(db);
    audit(c.get('ctx'), 'export', 'audit', null, null, { rows: t.rows.length });
    return download(`\uFEFF${toCsv(t.headers, t.rows)}`, `samplestead-audit-${stamp()}.csv`, 'text/csv; charset=utf-8');
  });
  api.get('/search', (c) => {
    const hits = search(db, c.req.query('q') ?? '', 30).map((h) => ({ ...h, code: h.kind === 'sample' ? get<{ code: string }>(db, 'SELECT code FROM sample WHERE id = ?', h.ref_id)?.code : undefined }));
    return c.json(hits);
  });

  /* dashboards and views */
  api.get('/dashboards', (c) => c.json(listDashboards(db)));
  api.post('/dashboards', async (c) => c.json(createDashboard(c.get('ctx'), String((await body(c)).name ?? ''))));
  api.get('/dashboards/:id', (c) => c.json(getDashboard(db, num(c.req.param('id')))));
  api.patch('/dashboards/:id', async (c) => {
    const id = num(c.req.param('id'));
    const b = await body<{ name?: string; order?: number[] }>(c);
    if (b.name !== undefined) renameDashboard(c.get('ctx'), id, b.name);
    if (Array.isArray(b.order)) reorderViews(c.get('ctx'), id, b.order.map((x) => num(String(x))));
    return c.json(getDashboard(db, id));
  });
  api.delete('/dashboards/:id', (c) => { deleteDashboard(c.get('ctx'), num(c.req.param('id'))); return c.json({ ok: true }); });
  api.post('/dashboards/:id/pins', async (c) => {
    const b = await body<{ spec?: unknown; title?: string }>(c);
    return c.json(pinView(c.get('ctx'), num(c.req.param('id')), b.spec, b.title));
  });
  api.patch('/pins/:id', async (c) => c.json(updatePin(c.get('ctx'), num(c.req.param('id')), await body(c))));
  api.delete('/pins/:id', (c) => { unpinView(c.get('ctx'), num(c.req.param('id'))); return c.json({ ok: true }); });
  api.post('/views/run', async (c) => c.json(await runView({ db, runner }, (await body(c)).spec)));

  /* ───────── the assistant ───────── */
  api.post('/ask', async (c) => {
    const b = await body<{ question?: string; conversation_id?: number | null }>(c);
    const { client } = llm();
    if (!client) throw new AppError(409, 'No language model is set up yet. An admin can add one in Settings');
    const ctx = c.get('ctx');
    return streamSSE(c, async (stream) => {
      const send = (event: string, data: unknown) => stream.writeSSE({ event, data: JSON.stringify(data) });
      try {
        const steps: AgentStep[] = [];
        const reply = await ask({ db, runner, dataDir }, ctx, client, {
          question: String(b.question ?? ''), conversationId: b.conversation_id ?? null,
          onStep: (s) => { steps.push(s); void send('step', s); },
        });
        await send('done', reply);
      } catch (e) {
        await send('error', { error: e instanceof LlmError || e instanceof AppError ? e.message : 'The assistant failed. Try again' });
        if (!(e instanceof LlmError) && !(e instanceof AppError)) console.error(e);
      }
    });
  });
  api.get('/conversations', (c) => c.json(listConversations(db, c.get('user').id)));
  api.get('/conversations/:id', async (c) => {
    const conv = getConversation(db, c.get('user').id, num(c.req.param('id')));
    if (!conv) throw notFound('Conversation');
    // stored views are specs, so they are run again and show current data
    const messages = [];
    for (const m of conv.messages) {
      const views = [];
      for (const v of m.content.views ?? []) { try { views.push(await runView({ db, runner }, v.spec)); } catch { /* a spec that no longer validates is skipped */ } }
      const proposals = (m.content.proposal_ids ?? []).map((id) => { try { return getProposal(db, id); } catch { return null; } }).filter(Boolean);
      messages.push({ id: m.id, role: m.role, created_at: m.created_at, text: m.content.text, views, proposals, steps: m.content.steps ?? [], stopped: m.content.stopped, model: m.content.model });
    }
    return c.json({ id: conv.id, title: conv.title, messages });
  });
  api.delete('/conversations/:id', (c) => { deleteConversation(db, c.get('user').id, num(c.req.param('id'))); return c.json({ ok: true }); });
  api.get('/proposals', (c) => c.json(listProposals(db, c.get('user').id, c.req.query('status') || undefined)));
  api.post('/proposals/:id/confirm', (c) => c.json(confirmProposal(c.get('ctx'), num(c.req.param('id')))));
  api.post('/proposals/:id/reject', (c) => c.json(rejectProposal(c.get('ctx'), num(c.req.param('id')))));

  /* ───────── settings ───────── */
  const maskedLlm = () => {
    const saved = { ...DEFAULT_LLM, ...getSetting<Partial<LlmConfig>>(db, 'llm', {}) };
    const effective = loadLlmConfig(db);
    return {
      ...saved, api_key: '', has_api_key: !!saved.api_key, from_environment: saved.provider === 'none' && effective.provider !== 'none',
      effective: { provider: effective.provider, model: effective.model, base_url: effective.base_url, local: effective.provider === 'openai_compatible' && isLocalUrl(effective.base_url) },
      defaults: { anthropic_model: DEFAULT_ANTHROPIC_MODEL, ollama_base_url: OLLAMA_BASE_URL },
    };
  };
  api.get('/settings/llm', (c) => { admin(c); return c.json(maskedLlm()); });
  api.put('/settings/llm', async (c) => {
    admin(c);
    const b = await body<Partial<LlmConfig> & { clear_api_key?: boolean }>(c);
    const prev = { ...DEFAULT_LLM, ...getSetting<Partial<LlmConfig>>(db, 'llm', {}) };
    const provider = b.provider ?? prev.provider;
    if (!['none', 'anthropic', 'openai_compatible'].includes(provider)) throw bad('Unknown provider');
    const base_url = String(b.base_url ?? prev.base_url).trim();
    if (base_url) { try { const u = new URL(base_url); if (!['http:', 'https:'].includes(u.protocol)) throw new Error(); } catch { throw bad('The server address must start with http:// or https://'); } }
    if (provider === 'openai_compatible' && !base_url) throw bad('A server address is needed, for example http://localhost:11434/v1');
    const effort = (b.effort ?? prev.effort) as LlmConfig['effort'];
    if (!['', 'low', 'medium', 'high', 'xhigh', 'max'].includes(effort)) throw bad('Unknown effort level');
    const next: LlmConfig = {
      provider, model: String(b.model ?? prev.model).trim(), base_url, effort, fallbacks: b.fallbacks ?? prev.fallbacks,
      api_key: b.clear_api_key ? '' : b.api_key ? String(b.api_key).trim() : prev.api_key,
    };
    setSetting(db, 'llm', next);
    // the key itself never goes into the audit log
    audit(c.get('ctx'), 'update', 'settings', null, { provider: prev.provider, model: prev.model, base_url: prev.base_url }, { provider: next.provider, model: next.model, base_url: next.base_url, api_key_set: !!next.api_key });
    return c.json(maskedLlm());
  });
  api.get('/settings/anchoring', (c) => { admin(c); return c.json(loadAnchoring(db)); });
  api.put('/settings/anchoring', async (c) => { admin(c); return c.json(saveAnchoring(c.get('ctx'), await body(c))); });
  api.get('/settings/security', (c) => { admin(c); return c.json(loadSecurity(db)); });
  api.put('/settings/security', async (c) => { admin(c); return c.json(saveSecurity(c.get('ctx'), await body(c))); });
  api.get('/settings/sso', (c) => { admin(c); return c.json(describeOidc(db, origin(c))); });
  api.put('/settings/sso', async (c) => {
    admin(c);
    if (loadOidc(db).from_environment) throw bad('Single sign-on is set through SAMPLESTEAD_OIDC_* in the environment of the server. Change it there');
    saveOidc(c.get('ctx'), await body(c));
    return c.json(describeOidc(db, origin(c)));
  });
  api.post('/settings/sso/test', async (c) => {
    admin(c);
    const cfg = loadOidc(db);
    if (!cfg.issuer) throw bad('Enter the issuer first');
    try {
      const d = await discover(cfg.issuer, deps.ssoFetch);
      return c.json({ ok: true, issuer: d.issuer, authorization_endpoint: d.authorization_endpoint, token_endpoint: d.token_endpoint });
    } catch (e) { if (e instanceof SsoError) throw bad(e.message); throw e; }
  });
  api.post('/settings/llm/test', async (c) => {
    admin(c);
    const { client } = llm();
    if (!client) throw bad('No language model is set up');
    const session = client.start({ system: 'You are a connection test. Reply with the single word: ready', context: 'No tools are needed.', tools: [] });
    const t0 = Date.now();
    const turn = await session.send({ user: 'Reply with the single word: ready' });
    return c.json({ ok: true, label: client.label, local: client.local, reply: turn.text.slice(0, 80), ms: Date.now() - t0 });
  });

  registerLabRoutes(api, { db, num, body });

  api.all('*', () => { throw new AppError(404, 'Not found'); });
  app.route('/api', api);

  /* ───────── the web app ───────── */
  if (deps.webDir && fs.existsSync(deps.webDir)) {
    const root = path.resolve(deps.webDir);
    const types: Record<string, string> = { '.html': 'text/html; charset=utf-8', '.js': 'text/javascript; charset=utf-8', '.css': 'text/css; charset=utf-8', '.svg': 'image/svg+xml', '.png': 'image/png', '.ico': 'image/x-icon', '.json': 'application/json', '.woff2': 'font/woff2', '.map': 'application/json' };
    app.get('*', (c) => {
      const rel = decodeURIComponent(new URL(c.req.url).pathname);
      let file = path.resolve(root, `.${rel}`);
      if (!file.startsWith(root + path.sep) || !fs.existsSync(file) || fs.statSync(file).isDirectory()) file = path.join(root, 'index.html');
      const ext = path.extname(file);
      return new Response(new Uint8Array(fs.readFileSync(file)), { headers: { 'Content-Type': types[ext] ?? 'application/octet-stream', 'Cache-Control': rel.startsWith('/assets/') ? 'public, max-age=31536000, immutable' : 'no-cache' } });
    });
  }
  return app;
}
