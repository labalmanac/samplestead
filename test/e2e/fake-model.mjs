// A scripted stand-in for a language model, speaking the OpenAI chat-completions protocol.
// It lets the end-to-end test drive the real assistant loop, the real HTTP client and the real
// view pipeline without a network or an API key. It says nothing about how well a real model answers.
import http from 'node:http';

const view = (spec) => [{ name: 'show_view', args: { spec } }];
const SCRIPTS = [
  { match: /where.*hek293|hek293.*where/i, steps: [
    [{ name: 'run_sql', args: { sql: "SELECT l.id, l.name, count(*) n FROM sample s JOIN location l ON l.id = s.location_id WHERE s.name LIKE 'HEK293%' AND s.status != 'discarded' GROUP BY l.id" } }],
    view({ title: 'HEK293 vials in storage', queries: [
      { id: 'avail', sql: "SELECT id FROM sample WHERE name LIKE 'HEK293%' AND status = 'available'" },
      { id: 'list', sql: "SELECT code, status, position, json_extract(fields, '$.passage') AS passage, json_extract(fields, '$.frozen_on') AS frozen_on FROM sample WHERE name LIKE 'HEK293%' AND status != 'discarded' ORDER BY code" },
    ], blocks: [
      { type: 'box', location_id: 4, title: 'Box 1, available vials filled in', highlight: { query: 'avail', field: 'id' } },
      { type: 'table', query: 'list', columns: [{ field: 'code', label: 'Code', format: 'sample' }, { field: 'status', label: 'Status' }, { field: 'position', label: 'Slot' }, { field: 'passage', label: 'Passage', format: 'integer' }, { field: 'frozen_on', label: 'Frozen on', format: 'date' }] },
    ] }),
    'All HEK293 vials are in Box 1 of Freezer A. The filled slots are the vials that are still available. The master stock is [[sample:CL-0001]].',
  ] },
  { match: /dose|ic50|curve/i, steps: [
    [{ name: 'run_sql', args: { sql: "SELECT id, name FROM result_set WHERE assay = 'CellTiter-Glo' ORDER BY run_date DESC LIMIT 1" } }],
    view({ title: 'Viability screen plate 1: dose-response', queries: [
      { id: 'dr', sql: "SELECT compound, dose, value FROM result WHERE result_set_id = 2 AND dose IS NOT NULL" },
      { id: 'plate', sql: "SELECT well, value, compound FROM result WHERE result_set_id = 2" },
    ], blocks: [
      { type: 'dose_response', query: 'dr', dose: 'dose', response: 'value', group: 'compound', dose_label: 'Dose (µM)', response_label: 'Luminescence (RLU)' },
      { type: 'plate', query: 'plate', title: 'Raw plate', well: 'well', value: 'value', label: 'compound', size: 96 },
    ] }),
    'The curves and IC50 values were fitted by the app from the plate in [[result_set:2]]. The table under the chart lists the fit for each compound.',
  ] },
  { match: /expire|reagent/i, steps: [
    view({ title: 'Reagents: expired or expiring within 30 days', queries: [
      { id: 'n', sql: "SELECT sum(expires_on < date('now')) AS expired, sum(expires_on >= date('now') AND expires_on <= date('now', '+30 days')) AS soon FROM sample s JOIN sample_type t ON t.id = s.type_id WHERE t.is_inventory = 1 AND s.status != 'discarded'" },
      { id: 'q', sql: "SELECT s.code, s.name, s.lot, s.expires_on, s.quantity, s.unit FROM sample s JOIN sample_type t ON t.id = s.type_id WHERE t.is_inventory = 1 AND s.status != 'discarded' AND s.expires_on <= date('now', '+30 days') ORDER BY s.expires_on" },
    ], blocks: [
      { type: 'stats', query: 'n', tiles: [{ label: 'Already expired', field: 'expired', format: 'integer' }, { label: 'Expiring within 30 days', field: 'soon', format: 'integer' }] },
      { type: 'table', query: 'q', columns: [{ field: 'code', label: 'Code', format: 'sample' }, { field: 'name', label: 'Reagent' }, { field: 'lot', label: 'Lot' }, { field: 'expires_on', label: 'Expires', format: 'date' }, { field: 'quantity', label: 'Quantity', format: 'number' }, { field: 'unit', label: 'Unit' }] },
    ] }),
    'The tiles count the reagents, and the table lists them with the earliest expiry first.',
  ] },
  { match: /lineage/i, steps: [
    [{ name: 'get_record', args: { kind: 'sample', ref: 'CL-0008' } }],
    view({ title: 'CL-0008: lineage and use', queries: [
      { id: 'ev', sql: "SELECT e.entry_date AS date, e.title AS label, 'entry' AS kind FROM entry e JOIN entry_sample es ON es.entry_id = e.id JOIN sample s ON s.id = es.sample_id WHERE s.code = 'CL-0008' ORDER BY e.entry_date" },
    ], blocks: [
      { type: 'record', kind: 'sample', ref: 'CL-0008' },
      { type: 'lineage', sample: 'CL-0008', title: 'Family tree' },
      { type: 'timeline', query: 'ev', title: 'Notebook entries that used it', date: 'date', label: 'label', kind: 'kind' },
    ] }),
    '[[sample:CL-0008]] is a passage 15 vial from the HEK293 master stock [[sample:CL-0001]]. The timeline lists the entries that used it.',
  ] },
  { match: /viability/i, steps: [
    view({ title: 'HEK293 viability by passage', queries: [
      { id: 'q', sql: "SELECT json_extract(s.fields, '$.passage') AS passage, r.value AS viability FROM result r JOIN sample s ON s.id = r.sample_id WHERE r.analyte = 'viability'" },
    ], blocks: [
      { type: 'chart', query: 'q', mark: 'point', x: { field: 'passage', kind: 'ordinal', label: 'Passage' }, y: { field: 'viability', kind: 'quantitative', label: 'Viability (%)' }, error_bars: true },
    ] }),
    'Each point is the mean viability of the vials frozen at that passage, with the spread across vials.',
  ] },
  { match: /happened|two weeks|activity/i, steps: [
    view({ title: 'Lab activity, last 14 days', queries: [
      { id: 'q', sql: "SELECT entry_date AS date, title AS label, 'entry' AS kind, 'Entry ' || id AS detail FROM entry WHERE entry_date >= date('now', '-14 days') UNION ALL SELECT run_date, name, 'results', assay FROM result_set WHERE run_date >= date('now', '-14 days') ORDER BY 1" },
      { id: 'by', sql: "SELECT actor_name AS person, count(*) AS changes FROM audit WHERE at >= date('now', '-14 days') AND actor_id IS NOT NULL GROUP BY actor_name ORDER BY changes DESC" },
    ], blocks: [
      { type: 'timeline', query: 'q', date: 'date', label: 'label', kind: 'kind', detail: 'detail' },
      { type: 'chart', query: 'by', title: 'Recorded changes per person', mark: 'bar', x: { field: 'changes', kind: 'quantitative', label: 'Changes' }, y: { field: 'person', kind: 'nominal', label: 'Person', sort: 'by_value' } },
    ] }),
    'The timeline shows the entries and result sets from the last two weeks, for example [[entry:7]].',
  ] },
  { match: /depleted|used up|mark/i, steps: [
    [{ name: 'propose_change', args: { kind: 'update_samples', summary: 'Mark CL-0003 as depleted', payload: { updates: [{ code: 'CL-0003', status: 'depleted', quantity: 0 }] } } }],
    'I prepared the change for [[sample:CL-0003]]. Nothing is saved until you confirm it.',
  ] },
  { match: /./, steps: [
    view({ title: 'Samples by type', queries: [{ id: 'q', sql: "SELECT t.name AS sample_type, s.status, count(*) AS samples FROM sample s JOIN sample_type t ON t.id = s.type_id GROUP BY t.name, s.status" }],
      blocks: [{ type: 'chart', query: 'q', mark: 'bar', x: { field: 'sample_type', kind: 'nominal', label: 'Sample type' }, y: { field: 'samples', kind: 'quantitative', label: 'Samples' }, color: { field: 'status', label: 'Status' } }] }),
    'This chart counts samples by type and status.',
  ] },
];

export function startFakeModel(port = 0) {
  const server = http.createServer((req, res) => {
    let body = '';
    req.on('data', (c) => { body += c; });
    req.on('end', () => {
      const { messages = [] } = JSON.parse(body || '{}');
      const lastUser = [...messages].reverse().find((m) => m.role === 'user')?.content ?? '';
      const after = messages.slice(messages.map((m) => m.role).lastIndexOf('user') + 1);
      const step = after.filter((m) => m.role === 'assistant').length;
      const script = /connection test|single word: ready/i.test(lastUser) ? { steps: ['ready'] } : SCRIPTS.find((s) => s.match.test(lastUser));
      const cur = script.steps[Math.min(step, script.steps.length - 1)];
      const message = typeof cur === 'string'
        ? { role: 'assistant', content: cur }
        : { role: 'assistant', content: '', tool_calls: cur.map((c, i) => ({ id: `call_${step}_${i}`, type: 'function', function: { name: c.name, arguments: JSON.stringify(c.args) } })) };
      res.writeHead(200, { 'content-type': 'application/json' });
      res.end(JSON.stringify({ choices: [{ message, finish_reason: typeof cur === 'string' ? 'stop' : 'tool_calls' }] }));
    });
  });
  return new Promise((resolve) => server.listen(port, '127.0.0.1', () => resolve({ server, port: server.address().port })));
}

if (import.meta.url === `file://${process.argv[1]}`) {
  const { port } = await startFakeModel(Number(process.env.PORT ?? 4601));
  console.log(`Scripted model listening on http://127.0.0.1:${port}/v1`);
}
