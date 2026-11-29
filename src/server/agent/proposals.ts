import { z } from 'zod';
import { Ctx, audit } from '../audit.js';
import { DB, AppError, all, bad, dryRun, get, notFound, now, run, tx } from '../db.js';
import { createEntry } from '../notebook.js';
import { Sample, aliquot, createSample, findSampleByCode, findType, locationPath, moveSamples, updateSample } from '../samples.js';

/**
 * The agent cannot write. It can only file a proposal, which is checked by a dry run,
 * shown to the person as a before-and-after preview, and applied only when they confirm.
 */

const code = z.string().min(1).max(40);
const fields = z.record(z.string(), z.unknown());
const optNum = z.number().nullable().optional();
const optStr = z.string().max(2000).nullable().optional();

export const proposalSchemas = {
  create_samples: z.object({
    samples: z.array(z.object({
      type: z.string().min(1).max(80), name: z.string().min(1).max(200), fields: fields.optional(), parent: code.nullable().optional(),
      location_id: z.number().int().positive().nullable().optional(), position: z.string().max(4).nullable().optional(),
      quantity: optNum, unit: optStr, lot: optStr, expires_on: optStr, notes: optStr,
    }).strict()).min(1).max(200),
  }).strict(),
  update_samples: z.object({
    updates: z.array(z.object({
      code, name: z.string().min(1).max(200).optional(), fields: fields.optional(),
      status: z.enum(['available', 'in_use', 'depleted', 'discarded']).optional(),
      quantity: optNum, unit: optStr, lot: optStr, expires_on: optStr, notes: optStr,
    }).strict()).min(1).max(200),
  }).strict(),
  move_samples: z.object({
    moves: z.array(z.object({ code, location_id: z.number().int().positive().nullable(), position: z.string().max(4).nullable().optional() }).strict()).min(1).max(400),
  }).strict(),
  aliquot: z.object({
    parent: code, count: z.number().int().min(1).max(384), quantity_each: optNum, unit: optStr,
    location_id: z.number().int().positive().nullable().optional(), deduct_from_parent: z.boolean().optional(),
  }).strict(),
  create_entry: z.object({
    title: z.string().min(1).max(200), entry_date: z.string().regex(/^\d{4}-\d{2}-\d{2}$/).optional(), body_md: z.string().max(50_000),
    sample_codes: z.array(code).max(200).optional(), protocol: z.string().max(200).nullable().optional(),
  }).strict(),
} as const;
export type ProposalKind = keyof typeof proposalSchemas;
export const PROPOSAL_KINDS = Object.keys(proposalSchemas) as ProposalKind[];

export interface PreviewRow { label: string; change: 'create' | 'update' | 'move'; before?: Record<string, unknown>; after: Record<string, unknown> }
export interface Proposal {
  id: number; user_id: number; conversation_id: number | null; kind: ProposalKind; summary: string;
  payload: unknown; preview: PreviewRow[]; status: 'pending' | 'applied' | 'rejected' | 'failed'; result: string | null; created_at: string; resolved_at: string | null;
}

function need(db: DB, c: string): Sample {
  const s = findSampleByCode(db, c);
  if (!s) throw bad(`Sample ${c} does not exist`);
  return s;
}
const flat = (db: DB, s: Sample): Record<string, unknown> => ({
  name: s.name, status: s.status, ...s.fields, quantity: s.quantity, unit: s.unit, lot: s.lot, expires_on: s.expires_on,
  location: locationPath(db, s.location_id) || null, position: s.position, notes: s.notes || null,
});
function diff(before: Record<string, unknown>, after: Record<string, unknown>): { before: Record<string, unknown>; after: Record<string, unknown> } {
  const b: Record<string, unknown> = {}, a: Record<string, unknown> = {};
  for (const k of new Set([...Object.keys(before), ...Object.keys(after)])) {
    if (JSON.stringify(before[k] ?? null) !== JSON.stringify(after[k] ?? null)) { b[k] = before[k] ?? null; a[k] = after[k] ?? null; }
  }
  return { before: b, after: a };
}
const compact = (o: Record<string, unknown>) => Object.fromEntries(Object.entries(o).filter(([, v]) => v !== null && v !== undefined && v !== ''));

/** Perform a change. Runs for real inside tx(), or inside dryRun() to build the preview. */
function perform(ctx: Ctx, kind: ProposalKind, payload: unknown): PreviewRow[] {
  const db = ctx.db;
  switch (kind) {
    case 'create_samples': {
      const p = proposalSchemas.create_samples.parse(payload);
      return p.samples.map((s) => {
        const type = findType(db, s.type);
        if (!type) throw bad(`Sample type "${s.type}" does not exist`);
        const made = createSample(ctx, {
          type_id: type.id, name: s.name, fields: s.fields, parent_id: s.parent ? need(db, s.parent).id : null, location_id: s.location_id ?? null,
          position: s.position ?? null, quantity: s.quantity ?? null, unit: s.unit ?? null, lot: s.lot ?? null, expires_on: s.expires_on ?? null, notes: s.notes ?? '',
        });
        return { label: `${made.code} (${type.name})`, change: 'create' as const, after: compact({ ...flat(db, made), parent: s.parent ?? null }) };
      });
    }
    case 'update_samples': {
      const p = proposalSchemas.update_samples.parse(payload);
      return p.updates.map((u) => {
        const before = need(db, u.code);
        const { code: _c, ...patch } = u;
        const after = updateSample(ctx, before.id, { ...patch, notes: patch.notes ?? undefined });
        const d = diff(flat(db, before), flat(db, after));
        if (!Object.keys(d.after).length) throw bad(`The update for ${u.code} changes nothing`);
        return { label: before.code, change: 'update' as const, ...d };
      });
    }
    case 'move_samples': {
      const p = proposalSchemas.move_samples.parse(payload);
      const befores = p.moves.map((m) => need(db, m.code));
      const afters = moveSamples(ctx, p.moves.map((m, i) => ({ id: befores[i].id, location_id: m.location_id, position: m.position ?? null })));
      return afters.map((a, i) => ({
        label: a.code, change: 'move' as const,
        before: { location: locationPath(db, befores[i].location_id) || null, position: befores[i].position },
        after: { location: locationPath(db, a.location_id) || null, position: a.position },
      }));
    }
    case 'aliquot': {
      const p = proposalSchemas.aliquot.parse(payload);
      const parent = need(db, p.parent);
      const kids = aliquot(ctx, parent.id, { count: p.count, quantity_each: p.quantity_each ?? null, unit: p.unit ?? null, location_id: p.location_id ?? null, deduct_from_parent: p.deduct_from_parent });
      const rows: PreviewRow[] = kids.map((k) => ({ label: `${k.code} (aliquot of ${parent.code})`, change: 'create' as const, after: compact({ quantity: k.quantity, unit: k.unit, location: locationPath(db, k.location_id) || null, position: k.position }) }));
      const after = need(db, parent.code);
      if (after.quantity !== parent.quantity || after.status !== parent.status) rows.push({ label: parent.code, change: 'update', ...diff(flat(db, parent), flat(db, after)) });
      return rows;
    }
    case 'create_entry': {
      const p = proposalSchemas.create_entry.parse(payload);
      let pv: number | null = null;
      if (p.protocol) {
        const v = get<{ id: number }>(db, `SELECT v.id FROM protocol p JOIN protocol_version v ON v.protocol_id = p.id WHERE p.name = ? ORDER BY v.version DESC LIMIT 1`, p.protocol);
        if (!v) throw bad(`Protocol "${p.protocol}" does not exist`);
        pv = v.id;
      }
      const e = createEntry(ctx, { title: p.title, entry_date: p.entry_date, body_md: p.body_md, protocol_version_id: pv, sample_ids: (p.sample_codes ?? []).map((c) => need(db, c).id) });
      return [{ label: `Notebook entry: ${e.title}`, change: 'create', after: compact({ date: e.entry_date, samples: (p.sample_codes ?? []).join(', '), protocol: p.protocol ?? null, text: p.body_md }) }];
    }
  }
}

const toMessage = (e: unknown): string => {
  if (e instanceof z.ZodError) return e.issues.slice(0, 8).map((i) => `${i.path.join('.') || 'payload'}: ${i.message}`).join('; ');
  return e instanceof Error ? e.message : String(e);
};

const parseRow = (r: Record<string, unknown>): Proposal => {
  const stored = JSON.parse(r.payload as string) as { input: unknown; preview: PreviewRow[] };
  return { ...(r as unknown as Proposal), payload: stored.input, preview: stored.preview };
};

/** Check a proposed change with a dry run and store it as pending. Nothing is written to lab records here. */
export function fileProposal(ctx: Ctx, input: { kind: string; summary: string; payload: unknown; conversation_id?: number | null }): Proposal {
  if (ctx.actor.id == null) throw bad('Only a signed-in person can receive proposals');
  if (!PROPOSAL_KINDS.includes(input.kind as ProposalKind)) throw bad(`kind must be one of: ${PROPOSAL_KINDS.join(', ')}`);
  const kind = input.kind as ProposalKind;
  let preview: PreviewRow[];
  try {
    preview = dryRun(ctx.db, () => perform({ ...ctx, via: 'agent' }, kind, input.payload));
  } catch (e) {
    throw bad(toMessage(e));
  }
  const { id } = run(ctx.db, 'INSERT INTO app_proposal (user_id, conversation_id, kind, summary, payload, created_at) VALUES (?,?,?,?,?,?)',
    ctx.actor.id, input.conversation_id ?? null, kind, String(input.summary ?? '').slice(0, 300) || kind, JSON.stringify({ input: input.payload, preview }), now());
  return getProposal(ctx.db, id);
}

export function getProposal(db: DB, id: number): Proposal {
  const r = get(db, 'SELECT * FROM app_proposal WHERE id = ?', id);
  if (!r) throw notFound('Proposal');
  return parseRow(r);
}
export function listProposals(db: DB, userId: number, status?: string): Proposal[] {
  return all(db, `SELECT * FROM app_proposal WHERE user_id = ? ${status ? 'AND status = ?' : ''} ORDER BY id DESC LIMIT 100`, ...(status ? [userId, status] : [userId])).map(parseRow);
}

/** The person confirms: the change is applied under their name and marked in the audit log as drafted by the agent. */
export function confirmProposal(ctx: Ctx, id: number): Proposal {
  const p = getProposal(ctx.db, id);
  if (p.user_id !== ctx.actor.id) throw new AppError(403, 'This proposal belongs to someone else');
  if (p.status !== 'pending') throw bad(`This proposal was already ${p.status}`);
  try {
    tx(ctx.db, () => {
      const rows = perform({ ...ctx, via: 'agent' }, p.kind, p.payload);
      audit({ ...ctx, via: 'agent' }, 'confirm_proposal', 'proposal', id, null, { kind: p.kind, summary: p.summary, changes: rows.length });
      run(ctx.db, `UPDATE app_proposal SET status = 'applied', result = ?, resolved_at = ? WHERE id = ?`, `${rows.length} ${rows.length === 1 ? 'change' : 'changes'} applied`, now(), id);
    });
  } catch (e) {
    run(ctx.db, `UPDATE app_proposal SET status = 'failed', result = ?, resolved_at = ? WHERE id = ?`, toMessage(e).slice(0, 500), now(), id);
    throw bad(`The change could not be applied: ${toMessage(e)}`);
  }
  return getProposal(ctx.db, id);
}
export function rejectProposal(ctx: Ctx, id: number): Proposal {
  const p = getProposal(ctx.db, id);
  if (p.user_id !== ctx.actor.id) throw new AppError(403, 'This proposal belongs to someone else');
  if (p.status !== 'pending') throw bad(`This proposal was already ${p.status}`);
  run(ctx.db, `UPDATE app_proposal SET status = 'rejected', resolved_at = ? WHERE id = ?`, now(), id);
  return getProposal(ctx.db, id);
}
