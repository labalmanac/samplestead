import { z } from 'zod';

/**
 * A view spec is the only thing the agent can put on screen.
 * It names catalog components and binds them to query columns. It never carries data values:
 * the server runs the queries and the renderer fills the components from the results.
 */

const field = z.string().regex(/^[A-Za-z_][A-Za-z0-9_]*$/, 'must be a plain column name').max(64);
const title = z.string().max(140);

export const FORMATS = ['text', 'number', 'integer', 'percent', 'date', 'datetime', 'sample', 'entry', 'location'] as const;
const format = z.enum(FORMATS);

const querySchema = z.object({ id: field, sql: z.string().min(1).max(6000) }).strict();

const axis = z.object({
  field,
  kind: z.enum(['nominal', 'ordinal', 'quantitative', 'temporal']),
  label: z.string().max(80).optional(),
  aggregate: z.enum(['sum', 'mean', 'median', 'min', 'max', 'count']).optional(),
  scale: z.enum(['linear', 'log']).optional(),
  bin: z.boolean().optional(),
  time_unit: z.enum(['day', 'week', 'month', 'year']).optional(),
  sort: z.enum(['ascending', 'descending', 'by_value', 'none']).optional(),
}).strict();

const tableBlock = z.object({
  type: z.literal('table'), query: field, title: title.optional(),
  columns: z.array(z.object({ field, label: z.string().max(80).optional(), format: format.optional() }).strict()).max(30).optional(),
}).strict();

const chartBlock = z.object({
  type: z.literal('chart'), query: field, title: title.optional(),
  mark: z.enum(['bar', 'line', 'point', 'area', 'boxplot', 'heatmap']),
  x: axis, y: axis,
  color: z.object({ field, kind: z.enum(['nominal', 'ordinal', 'quantitative']).optional(), label: z.string().max(80).optional() }).strict().optional(),
  facet: z.object({ field }).strict().optional(),
  stack: z.boolean().optional(),
  error_bars: z.boolean().optional(),
}).strict();

const statsBlock = z.object({
  type: z.literal('stats'), query: field, title: title.optional(),
  tiles: z.array(z.object({ label: z.string().max(60), field, format: format.optional(), unit: z.string().max(20).optional() }).strict()).min(1).max(8),
}).strict();

const plateBlock = z.object({
  type: z.literal('plate'), query: field, title: title.optional(),
  well: field, value: field, label: field.optional(),
  size: z.union([z.literal(6), z.literal(12), z.literal(24), z.literal(48), z.literal(96), z.literal(384)]).default(96),
  scale: z.enum(['linear', 'log']).optional(),
}).strict();

const boxBlock = z.object({
  type: z.literal('box'), location_id: z.number().int().positive(), title: title.optional(),
  highlight: z.object({ query: field, field }).strict().optional(),
}).strict();

const lineageBlock = z.object({ type: z.literal('lineage'), sample: z.string().min(1).max(40), title: title.optional() }).strict();

const timelineBlock = z.object({
  type: z.literal('timeline'), query: field, title: title.optional(),
  date: field, label: field, kind: field.optional(), detail: field.optional(),
}).strict();

const recordBlock = z.object({
  type: z.literal('record'), kind: z.enum(['sample', 'entry', 'protocol']), ref: z.string().min(1).max(40), title: title.optional(),
}).strict();

const historyBlock = z.object({
  type: z.literal('history'), kind: z.enum(['sample', 'entry', 'protocol']), ref: z.string().min(1).max(40), title: title.optional(),
}).strict();

const doseResponseBlock = z.object({
  type: z.literal('dose_response'), query: field, title: title.optional(),
  dose: field, response: field, group: field.optional(),
  dose_label: z.string().max(60).optional(), response_label: z.string().max(60).optional(),
}).strict();

const calloutBlock = z.object({
  type: z.literal('callout'), tone: z.enum(['info', 'warning', 'success']).default('info'), text: z.string().min(1).max(800),
}).strict();

export const blockSchema = z.discriminatedUnion('type', [
  tableBlock, chartBlock, statsBlock, plateBlock, boxBlock, lineageBlock, timelineBlock, recordBlock, historyBlock, doseResponseBlock, calloutBlock,
]);

export const viewSpecSchema = z.object({
  title: z.string().min(1).max(140),
  queries: z.array(querySchema).max(8).default([]),
  blocks: z.array(blockSchema).min(1).max(12),
}).strict().superRefine((spec, ctx) => {
  const ids = new Set<string>();
  spec.queries.forEach((q, i) => {
    if (ids.has(q.id)) ctx.addIssue({ code: 'custom', path: ['queries', i, 'id'], message: `duplicate query id "${q.id}"` });
    ids.add(q.id);
  });
  spec.blocks.forEach((b, i) => {
    const refs: string[] = [];
    if ('query' in b) refs.push(b.query);
    if (b.type === 'box' && b.highlight) refs.push(b.highlight.query);
    for (const r of refs) if (!ids.has(r)) ctx.addIssue({ code: 'custom', path: ['blocks', i], message: `block uses query "${r}", which is not defined in queries` });
  });
});

export type ViewSpec = z.infer<typeof viewSpecSchema>;
export type Block = z.infer<typeof blockSchema>;
export type ChartBlock = z.infer<typeof chartBlock>;
export type Format = (typeof FORMATS)[number];

export class ViewSpecError extends Error {
  constructor(public issues: string[]) {
    super(`Invalid view spec: ${issues.join('; ')}`);
  }
}

export function parseViewSpec(input: unknown): ViewSpec {
  const r = viewSpecSchema.safeParse(typeof input === 'string' ? safeJson(input) : input);
  if (!r.success) throw new ViewSpecError(r.error.issues.slice(0, 12).map((i) => `${i.path.join('.') || 'spec'}: ${i.message}`));
  return r.data;
}
function safeJson(s: string): unknown {
  try { return JSON.parse(s); } catch { return null; }
}

/* ───────── data returned for a spec ───────── */

export interface QueryResult {
  sql: string;
  columns: string[];
  rows: unknown[][];
  row_count: number;
  truncated: boolean;
  ms: number;
  error?: string;
}
export interface FitResult {
  group: string; n: number; ok: boolean; reason?: string;
  bottom?: number; top?: number; ic50?: number; hill?: number; r2?: number;
  curve?: { dose: number; response: number }[];
  points: { dose: number; response: number }[];
}
export interface ViewData {
  spec: ViewSpec;
  queries: Record<string, QueryResult>;
  blocks: (Record<string, unknown> | null)[];
  ran_at: string;
}

export const PLATE_DIMS: Record<number, [number, number]> = { 6: [2, 3], 12: [3, 4], 24: [4, 6], 48: [6, 8], 96: [8, 12], 384: [16, 24] };
