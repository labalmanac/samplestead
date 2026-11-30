/**
 * Anchoring: proof, held outside this database, that the audit trail existed in a given state at a given time.
 *
 * The audit trail is a hash chain, so the hash of its newest row stands for every row before it. That one
 * hash is sent to a timestamping service, which returns a proof. Nothing else leaves the server.
 *
 *  - OpenTimestamps: a calendar server commits the hash into a Bitcoin transaction. The proof is a standard
 *    `.ots` file that the public `ots` client can check against the Bitcoin block chain.
 *  - RFC 3161: a timestamp authority signs the hash and the time. The proof is a standard timestamp response
 *    that `openssl ts -verify` can check against the authority's certificate.
 *
 * Someone who replaces the database can rebuild the hash chain, but cannot make a rebuilt chain match a hash
 * that was anchored earlier.
 */
import crypto from 'node:crypto';
import fs from 'node:fs';
import path from 'node:path';
import { Ctx, audit, verifyAudit } from './audit.js';
import { getSetting, setSetting } from './auth.js';
import { AppError, DB, all, bad, get, now, run, tx } from './db.js';

export type AnchorKind = 'opentimestamps' | 'rfc3161';
export type Fetch = (url: string, init?: { method?: string; headers?: Record<string, string>; body?: Uint8Array; signal?: AbortSignal }) => Promise<{ ok: boolean; status: number; arrayBuffer(): Promise<ArrayBuffer> }>;

const TIMEOUT_MS = 20_000;
const MAX_PROOF = 256 * 1024;

/* ───────── settings ───────── */
export interface AnchorSettings { opentimestamps_url: string; rfc3161_url: string }
export const DEFAULT_CALENDAR = 'https://a.pool.opentimestamps.org';

function cleanUrl(v: unknown, what: string, schemes: string[]): string {
  if (v == null || v === '') return '';
  if (typeof v !== 'string' || v.length > 300) throw bad(`The address of the ${what} is not valid`);
  let u: URL;
  try { u = new URL(v.trim()); } catch { throw bad(`The address of the ${what} is not valid`); }
  if (!schemes.includes(u.protocol) || u.username || u.password) throw bad(`The address of the ${what} must start with ${schemes.map((s) => `${s}//`).join(' or ')}`);
  return u.toString().replace(/\/$/, '');
}
export function loadAnchoring(db: DB): AnchorSettings {
  const s = getSetting<Partial<AnchorSettings>>(db, 'anchoring', {});
  return { opentimestamps_url: typeof s.opentimestamps_url === 'string' ? s.opentimestamps_url : '', rfc3161_url: typeof s.rfc3161_url === 'string' ? s.rfc3161_url : '' };
}
export function saveAnchoring(ctx: Ctx, input: Partial<AnchorSettings>): AnchorSettings {
  return tx(ctx.db, () => {
    const before = loadAnchoring(ctx.db);
    const after: AnchorSettings = {
      opentimestamps_url: input.opentimestamps_url === undefined ? before.opentimestamps_url : cleanUrl(input.opentimestamps_url, 'OpenTimestamps calendar', ['https:']),
      rfc3161_url: input.rfc3161_url === undefined ? before.rfc3161_url : cleanUrl(input.rfc3161_url, 'timestamp authority', ['https:', 'http:']),
    };
    setSetting(ctx.db, 'anchoring', after);
    audit(ctx, 'update', 'settings', null, { anchoring: before }, { anchoring: after });
    return after;
  });
}

async function http(fetcher: Fetch, url: string, init: Parameters<Fetch>[1], what: string): Promise<Buffer | null> {
  let res;
  try { res = await fetcher(url, { ...init, signal: AbortSignal.timeout(TIMEOUT_MS) }); } catch (e) { throw new AppError(502, `${what} could not be reached: ${e instanceof Error ? e.message : String(e)}`); }
  if (res.status === 404) return null;
  if (!res.ok) throw new AppError(502, `${what} answered with status ${res.status}`);
  const buf = Buffer.from(await res.arrayBuffer());
  if (buf.length === 0 || buf.length > MAX_PROOF) throw new AppError(502, `${what} sent an answer of an unexpected size`);
  return buf;
}

/* ───────── OpenTimestamps ───────── */
const OTS_MAGIC = Buffer.from('004f70656e54696d657374616d7073000050726f6f6600bf89e2e884e89294', 'hex');
const ATT_PENDING = Buffer.from('83dfe30d2ef90c8e', 'hex');
const ATT_BITCOIN = Buffer.from('0588960d73d71901', 'hex');
const OP_SHA1 = 0x02, OP_RIPEMD160 = 0x03, OP_SHA256 = 0x08, OP_APPEND = 0xf0, OP_PREPEND = 0xf1, OP_REVERSE = 0xf2, OP_HEXLIFY = 0xf3;
const MAX_MSG = 4096, MAX_DEPTH = 256;
/** calendars a proof may point at for its upgrade, besides the one the lab configured */
const KNOWN_CALENDARS = /^https:\/\/[a-z0-9.-]+\.calendar\.(opentimestamps\.org|eternitywall\.com|catallaxy\.com)$/;

interface OtsAtt { tag: Buffer; payload: Buffer }
interface OtsNode { msg: Buffer; atts: OtsAtt[]; ops: { tag: number; arg: Buffer | null; next: OtsNode }[] }

class Reader {
  pos = 0;
  constructor(private buf: Buffer) {}
  bytes(n: number): Buffer {
    if (n < 0 || this.pos + n > this.buf.length) throw new Error('the proof ends too early');
    const b = this.buf.subarray(this.pos, this.pos + n);
    this.pos += n;
    return b;
  }
  byte(): number { return this.bytes(1)[0]!; }
  varuint(): number {
    let v = 0, shift = 0;
    for (;;) {
      const b = this.byte();
      v += (b & 0x7f) * 2 ** shift;
      if (!(b & 0x80)) break;
      shift += 7;
      if (shift > 42) throw new Error('a number in the proof is too large');
    }
    return v;
  }
  varbytes(max = 8192): Buffer {
    const n = this.varuint();
    if (n > max) throw new Error('a field in the proof is too long');
    return this.bytes(n);
  }
  get done(): boolean { return this.pos === this.buf.length; }
}
const varuint = (n: number): Buffer => {
  const out: number[] = [];
  do { let b = n % 128; n = Math.floor(n / 128); if (n > 0) b |= 0x80; out.push(b); } while (n > 0);
  return Buffer.from(out);
};
const varbytes = (b: Buffer): Buffer => Buffer.concat([varuint(b.length), b]);

function applyOp(tag: number, arg: Buffer | null, msg: Buffer): Buffer {
  switch (tag) {
    case OP_APPEND: return Buffer.concat([msg, arg!]);
    case OP_PREPEND: return Buffer.concat([arg!, msg]);
    case OP_SHA256: return crypto.createHash('sha256').update(msg).digest();
    case OP_SHA1: return crypto.createHash('sha1').update(msg).digest();
    case OP_RIPEMD160: return crypto.createHash('ripemd160').update(msg).digest();
    case OP_REVERSE: return Buffer.from(msg).reverse();
    case OP_HEXLIFY: return Buffer.from(msg.toString('hex'), 'ascii');
    default: throw new Error(`the proof uses an operation this version cannot follow (0x${tag.toString(16)})`);
  }
}

function readNode(r: Reader, msg: Buffer, depth = 0): OtsNode {
  if (depth > MAX_DEPTH) throw new Error('the proof is nested too deeply');
  if (msg.length > MAX_MSG) throw new Error('a message in the proof is too long');
  const node: OtsNode = { msg, atts: [], ops: [] };
  const one = (tag: number) => {
    if (tag === 0x00) {
      const att = { tag: Buffer.from(r.bytes(8)), payload: Buffer.from(r.varbytes()) };
      if (!node.atts.some((a) => a.tag.equals(att.tag) && a.payload.equals(att.payload))) node.atts.push(att);
    } else {
      const arg = tag === OP_APPEND || tag === OP_PREPEND ? Buffer.from(r.varbytes(MAX_MSG)) : null;
      node.ops.push({ tag, arg, next: readNode(r, applyOp(tag, arg, msg), depth + 1) });
    }
  };
  let tag = r.byte();
  while (tag === 0xff) { one(r.byte()); tag = r.byte(); }
  one(tag);
  return node;
}

function writeNode(n: OtsNode): Buffer {
  const items: Buffer[] = [
    ...n.atts.map((a) => Buffer.concat([Buffer.from([0x00]), a.tag, varbytes(a.payload)])),
    ...n.ops.map((o) => Buffer.concat([Buffer.from([o.tag]), o.arg ? varbytes(o.arg) : Buffer.alloc(0), writeNode(o.next)])),
  ];
  if (!items.length) throw new Error('a proof cannot end without an attestation');
  return Buffer.concat(items.flatMap((it, i) => (i < items.length - 1 ? [Buffer.from([0xff]), it] : [it])));
}

function mergeNode(into: OtsNode, from: OtsNode): void {
  for (const a of from.atts) if (!into.atts.some((x) => x.tag.equals(a.tag) && x.payload.equals(a.payload))) into.atts.push(a);
  for (const o of from.ops) {
    const same = into.ops.find((x) => x.tag === o.tag && (x.arg ?? Buffer.alloc(0)).equals(o.arg ?? Buffer.alloc(0)));
    if (same) mergeNode(same.next, o.next); else into.ops.push(o);
  }
}

export interface OtsSummary {
  /** the hash the proof is about, as hex */
  digest: string;
  /** Bitcoin blocks the proof leads to. `merkle_root` is what the block header of that height must contain. */
  bitcoin: { height: number; merkle_root: string }[];
  /** calendars that have accepted the hash and not yet committed it to a block */
  pending: string[];
}
function walk(n: OtsNode, f: (n: OtsNode) => void): void { f(n); for (const o of n.ops) walk(o.next, f); }
function summarise(root: OtsNode): OtsSummary {
  const out: OtsSummary = { digest: root.msg.toString('hex'), bitcoin: [], pending: [] };
  walk(root, (n) => {
    for (const a of n.atts) {
      if (a.tag.equals(ATT_BITCOIN)) out.bitcoin.push({ height: new Reader(a.payload).varuint(), merkle_root: Buffer.from(n.msg).reverse().toString('hex') });
      else if (a.tag.equals(ATT_PENDING)) out.pending.push(new Reader(a.payload).varbytes(1000).toString('utf8'));
    }
  });
  out.bitcoin.sort((a, b) => a.height - b.height);
  return out;
}

function parseOts(file: Buffer): OtsNode {
  if (file.length < OTS_MAGIC.length || !file.subarray(0, OTS_MAGIC.length).equals(OTS_MAGIC)) throw new Error('this is not an OpenTimestamps proof');
  const r = new Reader(file);
  r.bytes(OTS_MAGIC.length);
  if (r.varuint() !== 1) throw new Error('the proof has a version this release cannot read');
  if (r.byte() !== OP_SHA256) throw new Error('the proof is not about a SHA-256 hash');
  const root = readNode(r, Buffer.from(r.bytes(32)));
  if (!r.done) throw new Error('the proof has extra bytes after its end');
  return root;
}
const writeOts = (root: OtsNode): Buffer => Buffer.concat([OTS_MAGIC, Buffer.from([0x01, OP_SHA256]), root.msg, writeNode(root)]);

/** Read an OpenTimestamps proof file. Every step from the hash to each attestation is recomputed while reading. */
export function readOts(file: Buffer): OtsSummary { return summarise(parseOts(file)); }

const OTS_ACCEPT = { Accept: 'application/vnd.opentimestamps.v1', 'User-Agent': 'samplestead' };

async function otsStamp(fetcher: Fetch, calendar: string, digest: Buffer): Promise<Buffer> {
  const body = await http(fetcher, `${calendar}/digest`, { method: 'POST', headers: { ...OTS_ACCEPT, 'Content-Type': 'application/x-www-form-urlencoded' }, body: digest }, 'The OpenTimestamps calendar');
  if (!body) throw new AppError(502, 'The OpenTimestamps calendar answered with status 404');
  let root: OtsNode;
  try {
    const r = new Reader(body);
    root = readNode(r, digest);
    if (!r.done) throw new Error('extra bytes');
  } catch (e) { throw new AppError(502, `The OpenTimestamps calendar sent a proof that cannot be read: ${e instanceof Error ? e.message : e}`); }
  const s = summarise(root);
  if (!s.pending.length && !s.bitcoin.length) throw new AppError(502, 'The OpenTimestamps calendar sent a proof without an attestation');
  return writeOts(root);
}

/** Ask the calendars named in a pending proof whether the hash has reached a Bitcoin block. Returns the longer proof, or null when nothing is new. */
async function otsUpgrade(fetcher: Fetch, calendar: string, file: Buffer): Promise<Buffer | null> {
  const root = parseOts(file);
  const pending: { node: OtsNode; uri: string }[] = [];
  walk(root, (n) => { for (const a of n.atts) if (a.tag.equals(ATT_PENDING)) pending.push({ node: n, uri: new Reader(a.payload).varbytes(1000).toString('utf8').replace(/\/$/, '') }); });
  let changed = false;
  for (const p of pending) {
    if (p.uri !== calendar && !KNOWN_CALENDARS.test(p.uri)) continue;
    let body: Buffer | null;
    try { body = await http(fetcher, `${p.uri}/timestamp/${p.node.msg.toString('hex')}`, { headers: OTS_ACCEPT }, 'The OpenTimestamps calendar'); } catch { continue; }
    if (!body) continue;
    try {
      const r = new Reader(body);
      const more = readNode(r, p.node.msg);
      if (!r.done || !summarise(more).bitcoin.length) continue;
      mergeNode(p.node, more);
      changed = true;
    } catch { /* an unreadable answer leaves the proof as it was */ }
  }
  return changed ? writeOts(root) : null;
}

/* ───────── RFC 3161 ───────── */
interface Der { tag: number; body: Buffer; raw: Buffer }
function derAt(buf: Buffer, off: number): Der & { end: number } {
  if (off + 2 > buf.length) throw new Error('the timestamp ends too early');
  const tag = buf[off]!;
  let len = buf[off + 1]!, p = off + 2;
  if (len & 0x80) {
    const n = len & 0x7f;
    if (n === 0 || n > 4 || p + n > buf.length) throw new Error('the timestamp has a length this release cannot read');
    len = 0;
    for (let i = 0; i < n; i++) len = len * 256 + buf[p + i]!;
    p += n;
  }
  if (p + len > buf.length) throw new Error('the timestamp ends too early');
  return { tag, body: buf.subarray(p, p + len), raw: buf.subarray(off, p + len), end: p + len };
}
function kids(d: Der): Der[] {
  const out: Der[] = [];
  for (let off = 0; off < d.body.length;) { const k = derAt(d.body, off); out.push(k); off = k.end; }
  return out;
}
function der(tag: number, ...parts: Buffer[]): Buffer {
  const body = Buffer.concat(parts);
  const len = body.length < 128 ? Buffer.from([body.length]) : body.length < 256 ? Buffer.from([0x81, body.length]) : Buffer.from([0x82, body.length >> 8, body.length & 0xff]);
  return Buffer.concat([Buffer.from([tag]), len, body]);
}
function oid(body: Buffer): string {
  const out = [Math.floor(body[0]! / 40), body[0]! % 40];
  let v = 0;
  for (const b of body.subarray(1)) { v = v * 128 + (b & 0x7f); if (!(b & 0x80)) { out.push(v); v = 0; } }
  return out.join('.');
}
const OID_SHA256 = Buffer.from('608648016503040201', 'hex');
const HASHES: Record<string, string> = { '2.16.840.1.101.3.4.2.1': 'sha256', '2.16.840.1.101.3.4.2.2': 'sha384', '2.16.840.1.101.3.4.2.3': 'sha512', '1.3.14.3.2.26': 'sha1' };
const OID_SIGNED_DATA = '1.2.840.113549.1.7.2', OID_TST_INFO = '1.2.840.113549.1.9.16.1.4', OID_MESSAGE_DIGEST = '1.2.840.113549.1.9.4', OID_RSA_PSS = '1.2.840.113549.1.1.10';

function timestampRequest(digest: Buffer, nonce: Buffer): Buffer {
  return der(0x30,
    der(0x02, Buffer.from([1])),
    der(0x30, der(0x30, der(0x06, OID_SHA256), der(0x05)), der(0x04, digest)),
    der(0x02, nonce),
    der(0x01, Buffer.from([0xff])), // ask for the signing certificate, so the answer can be checked on its own
  );
}

export interface TsaSummary {
  /** the hash the authority signed, as hex */
  digest: string;
  /** the time the authority put in the timestamp */
  time: string;
  nonce: string | null;
  /** subject of the certificate whose key made the signature, when the signature was checked */
  signer: string | null;
  /** true: the signature over the timestamp is valid for a certificate inside the answer. null: not checked here. */
  signature_ok: boolean | null;
}

/**
 * Read an RFC 3161 timestamp response and check its signature against the certificate it carries.
 * Whether that certificate belongs to an authority the lab trusts is not decided here: `openssl ts -verify` does that.
 */
export function readTimestamp(response: Buffer): TsaSummary {
  const resp = derAt(response, 0);
  const [statusInfo, token] = kids(resp);
  const status = statusInfo ? kids(statusInfo)[0] : undefined;
  if (!status || status.tag !== 0x02 || status.body.length !== 1 || status.body[0]! > 1) throw new Error('the timestamp authority refused the request');
  if (!token) throw new Error('the answer holds no timestamp');
  const [ctype, wrapped] = kids(token);
  if (!ctype || oid(ctype.body) !== OID_SIGNED_DATA || !wrapped) throw new Error('the timestamp is not signed data');
  const signed = kids(kids(wrapped)[0]!);
  const encap = signed.find((k, i) => i >= 2 && k.tag === 0x30);
  const [etype, econtent] = encap ? kids(encap) : [];
  if (!etype || oid(etype.body) !== OID_TST_INFO || !econtent) throw new Error('the signed data is not a timestamp');
  const content = kids(econtent)[0]!;
  if (content.tag !== 0x04) throw new Error('the timestamp content has an encoding this release cannot read');
  const info = kids(derAt(content.body, 0));
  const imprint = kids(info[2]!);
  if (oid(kids(imprint[0]!)[0]!.body) !== '2.16.840.1.101.3.4.2.1') throw new Error('the timestamp is not about a SHA-256 hash');
  const gen = info[4]!;
  const m = /^(\d{4})(\d\d)(\d\d)(\d\d)(\d\d)(\d\d)(\.\d+)?Z$/.exec(gen.body.toString('ascii'));
  if (gen.tag !== 0x18 || !m) throw new Error('the timestamp has no readable time');
  const nonce = info.slice(5).find((k) => k.tag === 0x02);
  const out: TsaSummary = {
    digest: imprint[1]!.body.toString('hex'),
    time: new Date(`${m[1]}-${m[2]}-${m[3]}T${m[4]}:${m[5]}:${m[6]}${m[7] ?? ''}Z`).toISOString(),
    nonce: nonce ? nonce.body.toString('hex') : null,
    signer: null,
    signature_ok: null,
  };

  const certs = signed.find((k) => k.tag === 0xa0);
  const signerInfo = kids(signed[signed.length - 1]!)[0];
  if (!certs || !signerInfo) return out;
  const si = kids(signerInfo);
  const digestAlg = HASHES[oid(kids(si[2]!)[0]!.body)];
  const attrs = si.find((k) => k.tag === 0xa0);
  const sigAlgAt = si.findIndex((k, i) => i >= 3 && k.tag === 0x30);
  const signature = si[sigAlgAt + 1];
  if (!digestAlg || sigAlgAt < 0 || !signature || signature.tag !== 0x04 || oid(kids(si[sigAlgAt]!)[0]!.body) === OID_RSA_PSS) return out;
  let data = content.body;
  if (attrs) {
    // the signature covers the signed attributes, and one of them is the hash of the timestamp content
    const md = kids(attrs).map(kids).find((a) => oid(a[0]!.body) === OID_MESSAGE_DIGEST);
    const stated = md ? kids(md[1]!)[0]!.body : null;
    if (!stated || !stated.equals(crypto.createHash(digestAlg).update(content.body).digest())) { out.signature_ok = false; return out; }
    data = Buffer.concat([Buffer.from([0x31]), attrs.raw.subarray(1)]);
  }
  out.signature_ok = false;
  for (const c of kids(certs)) {
    try {
      const cert = new crypto.X509Certificate(c.raw);
      const key = cert.publicKey;
      if (crypto.verify(key.asymmetricKeyType === 'ed25519' ? null : digestAlg, data, key, signature.body)) { out.signature_ok = true; out.signer = cert.subject.replace(/\n/g, ', '); break; }
    } catch { /* not this certificate */ }
  }
  return out;
}

async function tsaStamp(fetcher: Fetch, url: string, digest: Buffer): Promise<{ proof: Buffer; summary: TsaSummary }> {
  const nonce = crypto.randomBytes(8);
  nonce[0] = (nonce[0]! & 0x7f) | 0x40;
  const body = await http(fetcher, url, { method: 'POST', headers: { 'Content-Type': 'application/timestamp-query', Accept: 'application/timestamp-reply', 'User-Agent': 'samplestead' }, body: timestampRequest(digest, nonce) }, 'The timestamp authority');
  if (!body) throw new AppError(502, 'The timestamp authority answered with status 404');
  let summary: TsaSummary;
  try { summary = readTimestamp(body); } catch (e) { throw new AppError(502, `The timestamp authority sent an answer that cannot be used: ${e instanceof Error ? e.message : e}`); }
  if (summary.digest !== digest.toString('hex')) throw new AppError(502, 'The timestamp authority signed a different hash from the one it was sent');
  if (summary.nonce !== nonce.toString('hex')) throw new AppError(502, 'The timestamp authority sent an answer to a different request');
  if (summary.signature_ok === false) throw new AppError(502, 'The signature on the timestamp is not valid');
  return { proof: body, summary };
}

/* ───────── anchors ───────── */
export interface Anchor {
  id: number; created_at: string; audit_id: number; audit_hash: string; kind: AnchorKind; source: string;
  status: 'pending' | 'complete'; attested_at: string | null; detail: Record<string, unknown>;
}
const COLS = 'id, created_at, audit_id, audit_hash, kind, source, status, attested_at, detail';
const shape = (r: Omit<Anchor, 'detail'> & { detail: string }): Anchor => ({ ...r, detail: JSON.parse(r.detail) as Record<string, unknown> });

export function listAnchors(db: DB): Anchor[] {
  return all<Omit<Anchor, 'detail'> & { detail: string }>(db, `SELECT ${COLS} FROM anchor ORDER BY id DESC`).map(shape);
}
export const proofName = (a: Pick<Anchor, 'audit_id' | 'kind'>): string => `audit-${a.audit_id}.${a.kind === 'opentimestamps' ? 'ots' : 'tsr'}`;
export function anchorProof(db: DB, id: number): { anchor: Anchor; proof: Buffer } | null {
  const r = get<Omit<Anchor, 'detail'> & { detail: string; proof: Uint8Array }>(db, `SELECT ${COLS}, proof FROM anchor WHERE id = ?`, id);
  if (!r) return null;
  const { proof, ...rest } = r;
  return { anchor: shape(rest), proof: Buffer.from(proof) };
}

/** A copy of each proof is kept as a plain file, so that it can be stored somewhere the database cannot reach. */
function writeProofFile(dataDir: string, a: Pick<Anchor, 'audit_id' | 'kind'>, proof: Buffer): void {
  try {
    const dir = path.join(dataDir, 'anchors');
    fs.mkdirSync(dir, { recursive: true });
    fs.writeFileSync(path.join(dir, proofName(a)), proof);
  } catch { /* the proof is in the database either way */ }
}

const OWN_ACTIONS = "('anchor','anchor_confirm')";

export interface AnchorRun { made: Anchor[]; confirmed: Anchor[]; skipped: AnchorKind[]; errors: { kind: AnchorKind; message: string }[] }

/**
 * Anchor the newest audit row with every service that is switched on, and look for Bitcoin confirmations of
 * earlier OpenTimestamps anchors. A service is skipped when nothing has been written since its last anchor.
 */
export async function anchorNow(ctx: Ctx, opts: { fetch?: Fetch } = {}): Promise<AnchorRun> {
  const fetcher = opts.fetch ?? (globalThis.fetch as unknown as Fetch);
  const cfg = loadAnchoring(ctx.db);
  const kinds: { kind: AnchorKind; url: string }[] = [];
  if (cfg.opentimestamps_url) kinds.push({ kind: 'opentimestamps', url: cfg.opentimestamps_url });
  if (cfg.rfc3161_url) kinds.push({ kind: 'rfc3161', url: cfg.rfc3161_url });
  if (!kinds.length) throw bad('Anchoring is switched off. An admin can switch it on under Settings');
  const out: AnchorRun = { made: [], confirmed: [], skipped: [], errors: [] };

  const head = get<{ id: number; hash: string }>(ctx.db, 'SELECT id, hash FROM audit ORDER BY id DESC LIMIT 1');
  for (const { kind, url } of head ? kinds : []) {
    const last = get<{ audit_id: number }>(ctx.db, 'SELECT max(audit_id) audit_id FROM anchor WHERE kind = ?', kind)?.audit_id ?? 0;
    const fresh = get<{ n: number }>(ctx.db, `SELECT count(*) n FROM audit WHERE id > ? AND id <= ? AND NOT (entity = 'audit' AND action IN ${OWN_ACTIONS})`, last, head!.id)!.n;
    if (!fresh) { out.skipped.push(kind); continue; }
    try {
      const digest = Buffer.from(head!.hash, 'hex');
      let proof: Buffer, status: Anchor['status'] = 'complete', attested: string | null = null, detail: Record<string, unknown>;
      if (kind === 'opentimestamps') {
        proof = await otsStamp(fetcher, url, digest);
        const s = readOts(proof);
        status = s.bitcoin.length ? 'complete' : 'pending';
        detail = { bitcoin: s.bitcoin, pending: s.pending };
      } else {
        const t = await tsaStamp(fetcher, url, digest);
        proof = t.proof;
        attested = t.summary.time;
        detail = { signer: t.summary.signer, signature_checked: t.summary.signature_ok === true };
      }
      const made = tx(ctx.db, () => {
        const { id } = run(ctx.db, 'INSERT INTO anchor (created_at, audit_id, audit_hash, kind, source, status, proof, attested_at, detail) VALUES (?,?,?,?,?,?,?,?,?)',
          now(), head!.id, head!.hash, kind, url, status, proof, attested, JSON.stringify(detail));
        audit(ctx, 'anchor', 'audit', head!.id, null, { kind, source: url, audit_hash: head!.hash, status });
        return anchorProof(ctx.db, id)!.anchor;
      });
      writeProofFile(ctx.dataDir, made, proof);
      out.made.push(made);
    } catch (e) {
      out.errors.push({ kind, message: e instanceof Error ? e.message : String(e) });
    }
  }

  // earlier OpenTimestamps anchors: has the hash reached a block yet?
  const waiting = all<{ id: number; source: string; proof: Uint8Array }>(ctx.db, "SELECT id, source, proof FROM anchor WHERE kind = 'opentimestamps' AND status = 'pending' ORDER BY id");
  for (const w of waiting) {
    if (out.made.some((m) => m.id === w.id)) continue;
    try {
      const longer = await otsUpgrade(fetcher, w.source, Buffer.from(w.proof));
      if (!longer) continue;
      const s = readOts(longer);
      const done = tx(ctx.db, () => {
        run(ctx.db, "UPDATE anchor SET proof = ?, status = 'complete', detail = ? WHERE id = ?", longer, JSON.stringify({ bitcoin: s.bitcoin, pending: s.pending }), w.id);
        const a = anchorProof(ctx.db, w.id)!.anchor;
        audit(ctx, 'anchor_confirm', 'audit', a.audit_id, null, { kind: 'opentimestamps', bitcoin: s.bitcoin });
        return a;
      });
      writeProofFile(ctx.dataDir, done, longer);
      out.confirmed.push(done);
    } catch { /* tried again on the next run */ }
  }
  return out;
}

/** For the daily job: is any service switched on, and has a day passed since the last anchor or is a confirmation outstanding? */
export function anchorDue(db: DB): boolean {
  const cfg = loadAnchoring(db);
  if (!cfg.opentimestamps_url && !cfg.rfc3161_url) return false;
  if (get(db, "SELECT 1 FROM anchor WHERE status = 'pending' LIMIT 1")) return true;
  const last = get<{ at: string | null }>(db, 'SELECT max(created_at) at FROM anchor')?.at;
  return !last || Date.now() - Date.parse(last) >= 24 * 3600_000;
}

export interface AnchorCheck {
  ok: boolean; count: number; complete: number; pending: number;
  /** anchors whose audit row is gone or carries a different hash now, or whose proof no longer reads */
  mismatched: number[];
  /** the newest audit row covered by an anchor, and how many rows have been written after it */
  latest: { audit_id: number; created_at: string } | null;
  uncovered: number;
}

/** Compare every anchor with the audit trail as it is now. A rebuilt trail cannot match an anchor taken before it was rebuilt. */
export function verifyAnchors(db: DB): AnchorCheck {
  const rows = all<{ id: number; created_at: string; audit_id: number; audit_hash: string; kind: AnchorKind; status: string; proof: Uint8Array }>(db, 'SELECT id, created_at, audit_id, audit_hash, kind, status, proof FROM anchor ORDER BY id');
  const out: AnchorCheck = { ok: true, count: rows.length, complete: 0, pending: 0, mismatched: [], latest: null, uncovered: 0 };
  for (const a of rows) {
    if (a.status === 'complete') out.complete++; else out.pending++;
    let good = get<{ hash: string }>(db, 'SELECT hash FROM audit WHERE id = ?', a.audit_id)?.hash === a.audit_hash;
    try {
      const proof = Buffer.from(a.proof);
      if (a.kind === 'opentimestamps') good &&= readOts(proof).digest === a.audit_hash;
      else { const t = readTimestamp(proof); good &&= t.digest === a.audit_hash && t.signature_ok !== false; }
    } catch { good = false; }
    if (!good) out.mismatched.push(a.id);
    if (!out.latest || a.audit_id > out.latest.audit_id) out.latest = { audit_id: a.audit_id, created_at: a.created_at };
  }
  out.ok = out.mismatched.length === 0;
  if (out.latest) out.uncovered = get<{ n: number }>(db, `SELECT count(*) n FROM audit WHERE id > ? AND NOT (entity = 'audit' AND action IN ${OWN_ACTIONS})`, out.latest.audit_id)!.n;
  return out;
}

export interface ProofCheck {
  kind: AnchorKind;
  digest: string;
  /** the audit row that carries this hash today, if there is one */
  audit: { id: number; at: string } | null;
  /** false when the hash chain is broken at or before that row, so the row's stored hash proves nothing */
  chain_intact: boolean;
  opentimestamps?: OtsSummary;
  rfc3161?: TsaSummary;
}

/**
 * Check a proof file that was kept outside the database against the audit trail as it is now.
 * This is the check that matters after a suspected replacement of the database: the anchor table could have
 * been replaced with it, but a proof kept elsewhere could not.
 */
export function checkProofFile(db: DB, file: Buffer): ProofCheck {
  let out: Omit<ProofCheck, 'audit' | 'chain_intact'>;
  if (file.subarray(0, OTS_MAGIC.length).equals(OTS_MAGIC)) {
    const s = readOts(file);
    out = { kind: 'opentimestamps', digest: s.digest, opentimestamps: s };
  } else {
    let t: TsaSummary;
    try { t = readTimestamp(file); } catch (e) { throw bad(`This file is neither an OpenTimestamps proof nor an RFC 3161 timestamp response: ${e instanceof Error ? e.message : e}`); }
    out = { kind: 'rfc3161', digest: t.digest, rfc3161: t };
  }
  const row = get<{ id: number; at: string }>(db, 'SELECT id, at FROM audit WHERE hash = ?', out.digest);
  const chain = verifyAudit(db);
  return { ...out, audit: row ?? null, chain_intact: !!row && (chain.ok || chain.brokenAt! > row.id) };
}
