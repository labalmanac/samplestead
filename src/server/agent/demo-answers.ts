import { Recording } from './replay.js';

/**
 * The answers the demo lab replays when no language model is connected.
 *
 * They were written by hand in the recording format, against the demo lab that seed.ts builds, and are
 * not the output of any model. They say nothing about how well a real model answers. To replace them
 * with real recordings, run the demo with a model connected and `--record FILE`, ask the questions,
 * then start the demo with `--answers FILE`.
 *
 * Only tool calls and closing sentences are stored here. Every row, count, fit and box map on screen is
 * produced by the server from the database when the answer is replayed. test/replay.test.ts replays each
 * one against a fresh demo lab, so a change to the seed that breaks an answer fails the tests.
 */
const sql = (s: string) => ({ name: 'run_sql', input: { sql: s } });
const view = (spec: unknown) => ({ name: 'show_view', input: { spec } });

const LATEST_SCREEN = `(SELECT id FROM result_set WHERE assay = 'CellTiter-Glo' ORDER BY run_date DESC LIMIT 1)`;
const INVENTORY = `t.is_inventory = 1 AND s.status != 'discarded'`;

export const DEMO_ANSWERS: Recording[] = [
  {
    question: 'Where are the HEK293 vials, and which ones are still available?',
    also: ['Where is HEK293 stored?', 'Which HEK293 vials are available?', 'Where are the HEK293 vials?'],
    turns: [
      { tool_calls: [sql(`SELECT l.id AS location_id, l.name AS location, s.status, count(*) AS vials FROM sample s JOIN location l ON l.id = s.location_id WHERE s.name = 'HEK293' AND s.status != 'discarded' GROUP BY l.id, s.status`)] },
      { tool_calls: [view({
        title: 'HEK293 vials in storage',
        queries: [
          { id: 'avail', sql: `SELECT id FROM sample WHERE name = 'HEK293' AND status = 'available'` },
          { id: 'list', sql: `SELECT code, status, position, json_extract(fields, '$.passage') AS passage, json_extract(fields, '$.frozen_on') AS frozen_on FROM sample WHERE name = 'HEK293' AND status != 'discarded' ORDER BY code` },
        ],
        blocks: [
          { type: 'box', location_id: 4, title: 'Box 1, available vials filled in', highlight: { query: 'avail', field: 'id' } },
          { type: 'table', query: 'list', title: 'Every HEK293 vial', columns: [{ field: 'code', label: 'Code', format: 'sample' }, { field: 'status', label: 'Status' }, { field: 'position', label: 'Slot' }, { field: 'passage', label: 'Passage', format: 'integer' }, { field: 'frozen_on', label: 'Frozen on', format: 'date' }] },
        ],
      })] },
      { text: 'All HEK293 vials are in Box 1 of Freezer A. The filled slots in the box map are the vials that are still available, and the table gives the status of each one. The master stock is [[sample:CL-0001]] in slot A1.' },
    ],
  },
  {
    question: 'Fit the dose-response curves from the latest viability screen',
    also: ['What are the IC50 values in the viability screen?', 'Show the dose-response curves', 'Fit the dose-response curves'],
    turns: [
      { tool_calls: [sql(`SELECT id, name, assay, run_date FROM result_set WHERE assay = 'CellTiter-Glo' ORDER BY run_date DESC LIMIT 1`)] },
      { tool_calls: [sql(`SELECT compound, count(DISTINCT dose) AS doses, count(*) AS wells, min(dose) AS lowest, max(dose) AS highest, dose_unit FROM result WHERE result_set_id = ${LATEST_SCREEN} AND dose IS NOT NULL GROUP BY compound`)] },
      { tool_calls: [view({
        title: 'Viability screen plate 1: dose-response',
        queries: [
          { id: 'dr', sql: `SELECT compound, dose, value FROM result WHERE result_set_id = ${LATEST_SCREEN} AND dose IS NOT NULL` },
          { id: 'plate', sql: `SELECT well, value, compound FROM result WHERE result_set_id = ${LATEST_SCREEN}` },
        ],
        blocks: [
          { type: 'dose_response', query: 'dr', dose: 'dose', response: 'value', group: 'compound', dose_label: 'Dose (µM)', response_label: 'Luminescence (RLU)' },
          { type: 'plate', query: 'plate', title: 'Raw plate', well: 'well', value: 'value', label: 'compound', size: 96 },
        ],
      })] },
      { text: 'The curves were fitted by the app from the plate in [[result_set:2]], one four-parameter fit per compound. The table under the chart lists the IC50 and the quality of each fit. Column 1 of the plate is the DMSO control and column 12 has no cells.' },
    ],
  },
  {
    question: 'Show the lineage of CL-0008 and what it was used for',
    also: ['What is the lineage of CL-0008?', 'What was CL-0008 used for?', 'Show the family tree of CL-0008'],
    turns: [
      { tool_calls: [{ name: 'get_record', input: { kind: 'sample', ref: 'CL-0008' } }] },
      { tool_calls: [view({
        title: 'CL-0008: lineage and use',
        queries: [
          { id: 'ev', sql: `SELECT e.entry_date AS date, e.title AS label, 'entry' AS kind FROM entry e JOIN entry_sample es ON es.entry_id = e.id JOIN sample s ON s.id = es.sample_id WHERE s.code = 'CL-0008' UNION ALL SELECT substr(ev.at, 1, 10), coalesce(ev.note, ev.kind), ev.kind FROM sample_event ev JOIN sample s ON s.id = ev.sample_id WHERE s.code = 'CL-0008' ORDER BY 1` },
        ],
        blocks: [
          { type: 'record', kind: 'sample', ref: 'CL-0008' },
          { type: 'lineage', sample: 'CL-0008', title: 'Family tree' },
          { type: 'timeline', query: 'ev', title: 'Entries and events that used it', date: 'date', label: 'label', kind: 'kind' },
        ],
      })] },
      { text: '[[sample:CL-0008]] is a passage 15 vial aliquoted from the HEK293 master stock [[sample:CL-0001]]. It was thawed for the viability screen, and the stable pool [[sample:CL-0029]] was derived from it. The timeline lists the notebook entries and the thaw that used it.' },
    ],
  },
  {
    question: 'Which reagents have expired or expire in the next 30 days?',
    also: ['Which reagents have expired?', 'What is expiring soon?', 'Which reagents expire in the next 30 days?'],
    turns: [
      { tool_calls: [view({
        title: 'Reagents: expired or expiring within 30 days',
        queries: [
          { id: 'n', sql: `SELECT sum(s.expires_on < date('now')) AS expired, sum(s.expires_on >= date('now') AND s.expires_on <= date('now', '+30 days')) AS soon FROM sample s JOIN sample_type t ON t.id = s.type_id WHERE ${INVENTORY}` },
          { id: 'q', sql: `SELECT s.code, s.name, s.lot, s.expires_on, s.quantity, s.unit FROM sample s JOIN sample_type t ON t.id = s.type_id WHERE ${INVENTORY} AND s.expires_on <= date('now', '+30 days') ORDER BY s.expires_on` },
        ],
        blocks: [
          { type: 'stats', query: 'n', tiles: [{ label: 'Already expired', field: 'expired', format: 'integer' }, { label: 'Expiring within 30 days', field: 'soon', format: 'integer' }] },
          { type: 'table', query: 'q', columns: [{ field: 'code', label: 'Code', format: 'sample' }, { field: 'name', label: 'Reagent' }, { field: 'lot', label: 'Lot' }, { field: 'expires_on', label: 'Expires', format: 'date' }, { field: 'quantity', label: 'Quantity', format: 'number' }, { field: 'unit', label: 'Unit' }] },
        ],
      })] },
      { text: 'The tiles count the reagents and the table lists them with the earliest expiry first. Rows dated before today have already expired.' },
    ],
  },
  {
    question: 'How has HEK293 viability changed with passage number?',
    also: ['Plot HEK293 viability by passage', 'HEK293 viability by passage number'],
    turns: [
      { tool_calls: [sql(`SELECT json_extract(s.fields, '$.passage') AS passage, count(*) AS vials, round(avg(r.value), 1) AS mean_viability FROM result r JOIN sample s ON s.id = r.sample_id WHERE r.analyte = 'viability' GROUP BY 1 ORDER BY 1`)] },
      { tool_calls: [view({
        title: 'HEK293 viability by passage',
        queries: [
          { id: 'q', sql: `SELECT json_extract(s.fields, '$.passage') AS passage, r.value AS viability FROM result r JOIN sample s ON s.id = r.sample_id WHERE r.analyte = 'viability'` },
          { id: 'm', sql: `SELECT json_extract(s.fields, '$.passage') AS passage, count(*) AS vials, round(avg(r.value), 1) AS mean_viability, min(r.value) AS lowest, max(r.value) AS highest FROM result r JOIN sample s ON s.id = r.sample_id WHERE r.analyte = 'viability' GROUP BY 1 ORDER BY 1` },
        ],
        blocks: [
          { type: 'chart', query: 'q', mark: 'point', x: { field: 'passage', kind: 'ordinal', label: 'Passage' }, y: { field: 'viability', kind: 'quantitative', label: 'Viability (%)' }, error_bars: true },
          { type: 'table', query: 'm', columns: [{ field: 'passage', label: 'Passage', format: 'integer' }, { field: 'vials', label: 'Vials', format: 'integer' }, { field: 'mean_viability', label: 'Mean viability (%)', format: 'number' }, { field: 'lowest', label: 'Lowest (%)', format: 'number' }, { field: 'highest', label: 'Highest (%)', format: 'number' }] },
        ],
      })] },
      { text: 'Each point is the mean viability of the vials frozen at that passage, with the spread across vials. The table gives the same values per passage. All counts come from the post-thaw viability log.' },
    ],
  },
  {
    question: 'What happened in the lab in the last two weeks?',
    also: ['Summarise recent lab activity', 'What happened in the last two weeks?', 'What happened recently?'],
    turns: [
      { tool_calls: [sql(`SELECT id, entry_date, title FROM entry WHERE entry_date >= date('now', '-14 days') ORDER BY entry_date`)] },
      { tool_calls: [view({
        title: 'Lab activity, last 14 days',
        queries: [
          { id: 'q', sql: `SELECT entry_date AS date, title AS label, 'entry' AS kind, 'Entry ' || id AS detail FROM entry WHERE entry_date >= date('now', '-14 days') UNION ALL SELECT run_date, name, 'results', assay FROM result_set WHERE run_date >= date('now', '-14 days') ORDER BY 1` },
          { id: 'by', sql: `SELECT actor_name AS person, count(*) AS changes FROM audit WHERE at >= date('now', '-14 days') AND actor_id IS NOT NULL GROUP BY actor_name ORDER BY changes DESC` },
        ],
        blocks: [
          { type: 'timeline', query: 'q', date: 'date', label: 'label', kind: 'kind', detail: 'detail' },
          { type: 'chart', query: 'by', title: 'Recorded changes per person', mark: 'bar', x: { field: 'changes', kind: 'quantitative', label: 'Changes' }, y: { field: 'person', kind: 'nominal', label: 'Person', sort: 'by_value' } },
        ],
      })] },
      { text: 'The timeline shows the notebook entries and result sets of the last two weeks. The dose-response screen is in [[entry:7]], the GFP transfection in [[entry:9]], the liver protein extraction in [[entry:10]] and the freeze of the stable pool in [[entry:11]]. The stock check in [[entry:8]] is still a draft.' },
    ],
  },
  {
    question: 'What is on the order list, and what has arrived?',
    also: ['What is on the order list?', 'Which orders are open?', 'What have we ordered?'],
    turns: [
      { tool_calls: [view({
        title: 'Order list',
        queries: [
          { id: 'n', sql: `SELECT sum(status = 'requested') AS requested, sum(status = 'ordered') AS ordered, sum(status = 'received') AS received FROM order_item` },
          { id: 'q', sql: `SELECT o.name, o.supplier, o.catalog_number, o.quantity, o.unit, o.status, substr(o.requested_at, 1, 10) AS requested_on, p.display_name AS requested_by, r.code AS new_lot FROM order_item o LEFT JOIN person p ON p.id = o.requested_by LEFT JOIN sample r ON r.id = o.received_sample_id WHERE o.status != 'cancelled' ORDER BY CASE o.status WHEN 'requested' THEN 0 WHEN 'ordered' THEN 1 ELSE 2 END, o.name` },
        ],
        blocks: [
          { type: 'stats', query: 'n', tiles: [{ label: 'Requested', field: 'requested', format: 'integer' }, { label: 'Ordered', field: 'ordered', format: 'integer' }, { label: 'Received', field: 'received', format: 'integer' }] },
          { type: 'table', query: 'q', columns: [{ field: 'name', label: 'Item' }, { field: 'supplier', label: 'Supplier' }, { field: 'catalog_number', label: 'Catalog number' }, { field: 'quantity', label: 'Quantity', format: 'number' }, { field: 'unit', label: 'Unit' }, { field: 'status', label: 'Status' }, { field: 'requested_on', label: 'Requested', format: 'date' }, { field: 'requested_by', label: 'Requested by' }, { field: 'new_lot', label: 'Booked in as', format: 'sample' }] },
        ],
      })] },
      { text: 'The table lists every order that was not cancelled, open ones first. A received order shows the code of the new lot it was booked in as.' },
    ],
  },
  {
    question: 'CL-0003 is used up. Mark it as depleted.',
    also: ['Mark CL-0003 as depleted', 'CL-0003 is empty, mark it depleted', 'Set CL-0003 to depleted'],
    turns: [
      { tool_calls: [{ name: 'get_record', input: { kind: 'sample', ref: 'CL-0003' } }] },
      { tool_calls: [{ name: 'propose_change', input: { kind: 'update_samples', summary: 'Mark CL-0003 as depleted and set its quantity to 0', payload: { updates: [{ code: 'CL-0003', status: 'depleted', quantity: 0 }] } } }] },
      { text: 'I prepared the change for [[sample:CL-0003]]. Nothing is saved until you confirm it, and you can discard it instead.' },
    ],
  },
];
