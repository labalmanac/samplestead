import crypto from 'node:crypto';
import fs from 'node:fs';
import path from 'node:path';
import { strToU8, zipSync } from 'fflate';
import { DB, all } from './db.js';
import { exportJson, samplesTable } from './exporters.js';
import { toCsv } from './tabular.js';
import { VERSION } from './version.js';

/**
 * The open-format export: a folder (or a zip of it) that needs no samplestead to read.
 *
 *   ro-crate-metadata.json   an RO-Crate 1.1 description of every file below
 *   ro-crate-preview.html    the same as a page for people
 *   datapackage.json         a Frictionless Data Package: the columns, types and keys of every CSV table
 *   tables/*.csv             every table of the lab, one CSV each (UTF-8, RFC 4180)
 *   entries/*.md             notebook entries as Markdown
 *   protocols/*.md           every protocol version as Markdown
 *   attachments/…            attached files as they were uploaded
 *   anchors/…                timestamp proofs of the audit trail
 *   samplestead-export.json  the complete machine-readable dump
 *
 * Passwords, sessions, single sign-on identities, settings and assistant conversations are never part of it.
 */
export type CrateFile = { bytes: Uint8Array } | { source: string; size: number; sha256: string };

const HIDDEN = /^(auth_|app_|sqlite_|search_index)/;
const SAFE_NAME = /[^A-Za-z0-9._-]+/g;
const sha256 = (b: Uint8Array) => crypto.createHash('sha256').update(b).digest('hex');
const esc = (s: unknown) => String(s ?? '').replace(/&/g, '&amp;').replace(/</g, '&lt;').replace(/>/g, '&gt;').replace(/"/g, '&quot;');

interface Column { name: string; type: string; notnull: number; pk: number }

/** The tables that hold lab records: everything except sign-in data, settings and the search index. */
export function exportableTables(db: DB): string[] {
  return all<{ name: string }>(db, `SELECT name FROM sqlite_master WHERE type = 'table' ORDER BY name`).map((r) => r.name).filter((n) => !HIDDEN.test(n));
}

const fieldType = (sqlType: string): string => (/INT/i.test(sqlType) ? 'integer' : /REAL|FLOA|DOUB|NUM/i.test(sqlType) ? 'number' : 'string');

function tableCsv(db: DB, table: string): { csv: string; resource: Record<string, unknown>; rows: number } {
  const cols = all<Column>(db, `PRAGMA table_info("${table}")`);
  const rows = all<Record<string, unknown>>(db, `SELECT * FROM "${table}" ORDER BY ${cols.some((c) => c.pk) ? cols.filter((c) => c.pk).sort((a, b) => a.pk - b.pk).map((c) => `"${c.name}"`).join(', ') : 'rowid'}`);
  const binary = new Set<string>();
  const data = rows.map((r) => cols.map((c) => {
    const v = r[c.name];
    if (v instanceof Uint8Array) { binary.add(c.name); return Buffer.from(v).toString('base64'); }
    return v;
  }));
  const fks = all<{ id: number; table: string; from: string; to: string | null }>(db, `PRAGMA foreign_key_list("${table}")`).filter((f) => !HIDDEN.test(f.table) || f.table === 'auth_user');
  const pk = cols.filter((c) => c.pk).sort((a, b) => a.pk - b.pk).map((c) => c.name);
  const resource = {
    name: table.replace(/_/g, '-'), path: `tables/${table}.csv`, profile: 'tabular-data-resource', format: 'csv', mediatype: 'text/csv', encoding: 'utf-8',
    dialect: { delimiter: ',', lineTerminator: '\r\n', quoteChar: '"', doubleQuote: true, header: true },
    schema: {
      fields: cols.map((c) => ({
        name: c.name, type: binary.has(c.name) || /BLOB/i.test(c.type) ? 'string' : fieldType(c.type),
        ...(binary.has(c.name) || /BLOB/i.test(c.type) ? { format: 'binary', description: 'base64' } : {}),
        // an empty text and a missing value look the same in CSV, so only numbers and keys are marked as required
        ...(c.pk || (c.notnull && fieldType(c.type) !== 'string' && !/BLOB/i.test(c.type)) ? { constraints: { required: true } } : {}),
      })),
      ...(pk.length ? { primaryKey: pk } : {}),
      // accounts are exported as the "person" table: names and roles, without sign-in data
      ...(fks.length ? { foreignKeys: fks.map((f) => ({ fields: [f.from], reference: { resource: (f.table === 'auth_user' ? 'person' : f.table).replace(/_/g, '-'), fields: [f.to ?? 'id'] } })) } : {}),
    },
  };
  return { csv: toCsv(cols.map((c) => c.name), data), resource, rows: rows.length };
}

/** Every file of the export, keyed by its path inside the crate. Attachments are named by where they sit on disk, not read. */
export function buildCrate(db: DB, dataDir: string, at = new Date()): Map<string, CrateFile> {
  const files = new Map<string, CrateFile>();
  const graph: Record<string, unknown>[] = [];
  const parts: { '@id': string }[] = [];
  const put = (rel: string, content: string | Uint8Array, entity: Record<string, unknown>) => {
    const bytes = typeof content === 'string' ? strToU8(content) : content;
    files.set(rel, { bytes });
    graph.push({ '@id': rel, '@type': 'File', contentSize: String(bytes.byteLength), sha256: sha256(bytes), ...entity });
    parts.push({ '@id': rel });
  };
  const person = (id: unknown) => (id == null ? undefined : { '@id': `#person-${id}` });
  for (const p of all<{ id: number; display_name: string }>(db, 'SELECT id, display_name FROM person ORDER BY id')) graph.push({ '@id': `#person-${p.id}`, '@type': 'Person', name: p.display_name });

  /* tables */
  const resources: Record<string, unknown>[] = [];
  const people = all<Record<string, unknown>>(db, 'SELECT id, display_name, role, active FROM person ORDER BY id');
  put('tables/person.csv', toCsv(['id', 'display_name', 'role', 'active'], people.map((p) => [p.id, p.display_name, p.role, p.active])), { name: 'person', description: `People of the lab (${people.length} rows). Sign-in data is not exported.`, encodingFormat: 'text/csv' });
  resources.push({ name: 'person', path: 'tables/person.csv', profile: 'tabular-data-resource', format: 'csv', mediatype: 'text/csv', encoding: 'utf-8', schema: { fields: [{ name: 'id', type: 'integer', constraints: { required: true } }, { name: 'display_name', type: 'string' }, { name: 'role', type: 'string' }, { name: 'active', type: 'integer' }], primaryKey: ['id'] } });
  for (const t of exportableTables(db)) {
    const { csv, resource, rows } = tableCsv(db, t);
    put(`tables/${t}.csv`, csv, { name: t, description: `The ${t} table (${rows} rows).`, encodingFormat: 'text/csv' });
    resources.push(resource);
  }
  const flat = samplesTable(db, { limit: 5000 });
  put('samples-overview.csv', toCsv(flat.headers, flat.rows), { name: 'Samples, one row each with their fields as columns', description: 'A flat view for spreadsheets, up to 5000 samples. The complete data is in tables/sample.csv.', encodingFormat: 'text/csv' });

  /* documents */
  for (const e of all<Record<string, unknown>>(db, 'SELECT * FROM entry ORDER BY id')) {
    const linked = all<{ code: string }>(db, 'SELECT s.code FROM entry_sample es JOIN sample s ON s.id = es.sample_id WHERE es.entry_id = ? ORDER BY s.code', e.id);
    const head = [`# ${e.title}`, '', `- Date: ${e.entry_date}`, `- Status: ${e.status}${e.locked_at ? ` (locked ${e.locked_at})` : ''}`, ...(linked.length ? [`- Samples: ${linked.map((l) => l.code).join(', ')}`] : []), ''];
    put(`entries/${e.id}.md`, `${head.join('\n')}\n${e.body_md}\n`, { name: e.title, identifier: `entry-${e.id}`, encodingFormat: 'text/markdown', dateCreated: e.created_at, dateModified: e.updated_at, author: person(e.created_by), creativeWorkStatus: e.status, keywords: linked.map((l) => l.code).join(', ') || undefined });
  }
  for (const p of all<Record<string, unknown>>(db, 'SELECT p.id, p.name, v.version, v.body_md, v.created_at, v.created_by FROM protocol p JOIN protocol_version v ON v.protocol_id = p.id ORDER BY p.id, v.version')) {
    put(`protocols/${p.id}-v${p.version}.md`, `# ${p.name} (version ${p.version})\n\n${p.body_md}\n`, { name: `${p.name} v${p.version}`, identifier: `protocol-${p.id}-v${p.version}`, encodingFormat: 'text/markdown', dateCreated: p.created_at, author: person(p.created_by), version: String(p.version) });
  }

  /* attached files and anchor proofs, as stored */
  for (const a of all<{ id: number; filename: string; mime: string; size: number; sha256: string; owner_kind: string; owner_id: number; created_by: number | null; created_at: string }>(db, 'SELECT * FROM attachment ORDER BY id')) {
    const src = path.join(dataDir, 'attachments', a.sha256);
    if (!/^[0-9a-f]{64}$/.test(a.sha256) || !fs.existsSync(src)) continue;
    const rel = `attachments/${a.id}-${a.filename.replace(SAFE_NAME, '_').slice(-120) || 'file'}`;
    files.set(rel, { source: src, size: a.size, sha256: a.sha256 });
    graph.push({ '@id': rel, '@type': 'File', name: a.filename, encodingFormat: a.mime, contentSize: String(a.size), sha256: a.sha256, dateCreated: a.created_at, author: person(a.created_by), description: `Attached to ${a.owner_kind} ${a.owner_id}` });
    parts.push({ '@id': rel });
  }
  for (const a of all<{ id: number; audit_id: number; kind: string; proof: Uint8Array; created_at: string }>(db, 'SELECT id, audit_id, kind, proof, created_at FROM anchor ORDER BY id')) {
    put(`anchors/audit-${a.audit_id}-${a.id}.${a.kind === 'opentimestamps' ? 'ots' : 'tsr'}`, new Uint8Array(a.proof), { name: `Timestamp proof for audit entry ${a.audit_id}`, encodingFormat: a.kind === 'opentimestamps' ? 'application/vnd.opentimestamps.ots' : 'application/timestamp-reply', dateCreated: a.created_at });
  }

  put('samplestead-export.json', JSON.stringify(exportJson(db), null, 2), { name: 'Complete samplestead export', description: 'Every record as one JSON document, in the format of "samplestead export --format json".', encodingFormat: 'application/json' });
  put('datapackage.json', JSON.stringify({
    profile: 'tabular-data-package', name: 'samplestead-export', title: 'samplestead export', created: at.toISOString(),
    description: 'The tables of a samplestead lab as CSV files. Columns that hold JSON are kept as JSON text.', resources,
  }, null, 2), { name: 'Frictionless Data Package descriptor', description: 'Columns, types, primary keys and foreign keys of the CSV files in tables/.', encodingFormat: 'application/json', conformsTo: { '@id': 'https://specs.frictionlessdata.io/tabular-data-package/' } });
  put('README.md', README, { name: 'About this export', encodingFormat: 'text/markdown' });

  const clean = (g: Record<string, unknown>) => Object.fromEntries(Object.entries(g).filter(([, v]) => v !== undefined));
  const root = {
    '@id': './', '@type': 'Dataset', name: 'samplestead export', datePublished: at.toISOString(),
    description: 'A complete export of a samplestead lab in open formats: CSV tables, Markdown documents, the attached files, and the audit trail with its timestamp proofs.',
    hasPart: parts,
  };
  const metadata = {
    '@context': 'https://w3id.org/ro/crate/1.1/context',
    '@graph': [
      { '@id': 'ro-crate-metadata.json', '@type': 'CreativeWork', about: { '@id': './' }, conformsTo: { '@id': 'https://w3id.org/ro/crate/1.1' }, dateCreated: at.toISOString(), sdPublisher: { '@id': '#samplestead' } },
      root,
      { '@id': '#samplestead', '@type': 'SoftwareApplication', name: 'samplestead', url: 'https://github.com/labalmanac/samplestead', softwareVersion: VERSION },
      ...graph.map(clean),
    ],
  };
  files.set('ro-crate-metadata.json', { bytes: strToU8(JSON.stringify(metadata, null, 2)) });
  files.set('ro-crate-preview.html', { bytes: strToU8(preview(root.description, at, graph.filter((g) => g['@type'] === 'File').map(clean))) });
  return files;
}

const README = `# samplestead export

This folder holds a whole lab in formats that other programs read.

| Path | What it is |
|---|---|
| \`tables/*.csv\` | Every table as CSV (UTF-8, comma separated, one header row). \`datapackage.json\` gives the columns, types and keys. |
| \`samples-overview.csv\` | Samples with their fields as columns, for a spreadsheet. |
| \`entries/*.md\`, \`protocols/*.md\` | Notebook entries and protocol versions as Markdown. |
| \`attachments/\` | Attached files as uploaded, named by attachment id. \`tables/attachment.csv\` says what each belongs to. |
| \`anchors/\` | Timestamp proofs of the audit trail (\`.ots\` for OpenTimestamps, \`.tsr\` for RFC 3161). |
| \`tables/audit.csv\` | The audit trail. Each row carries the hash of the row before it. |
| \`samplestead-export.json\` | Everything again as one JSON document. |
| \`ro-crate-metadata.json\` | An RO-Crate 1.1 description of every file, with sizes and SHA-256 fingerprints. |

Passwords, sessions, settings and assistant conversations are not part of an export.
An export is for reading and moving data. To bring a lab back as it was, use a backup: \`samplestead backup --full\` and \`samplestead restore\`.
`;

function preview(description: string, at: Date, entities: Record<string, unknown>[]): string {
  const rows = entities.map((e) => `<tr><td><a href="${esc(encodeURI(String(e['@id'])))}">${esc(e['@id'])}</a></td><td>${esc(e.name)}</td><td>${esc(e.encodingFormat)}</td><td class="n">${esc(e.contentSize)}</td></tr>`).join('\n');
  return `<!doctype html>
<html lang="en"><head><meta charset="utf-8"><title>samplestead export</title>
<style>body{font:14px/1.5 "IBM Plex Sans",ui-sans-serif,system-ui,sans-serif;margin:2rem auto;max-width:60rem;padding:0 1rem;color:#0d0d0d;background:#fff}a{color:inherit}table{border-collapse:collapse;width:100%;border-top:2px solid #0d0d0d}td,th{text-align:left;padding:.3rem .6rem;border-bottom:1px solid #d6d6d3}.n{text-align:right;font-variant-numeric:tabular-nums}</style></head>
<body><h1>samplestead export</h1><p>${esc(description)}</p><p>Written ${esc(at.toISOString())} by samplestead ${esc(VERSION)}. The machine-readable description is <a href="ro-crate-metadata.json">ro-crate-metadata.json</a>.</p>
<table><thead><tr><th>File</th><th>Name</th><th>Format</th><th class="n">Bytes</th></tr></thead><tbody>
${rows}
</tbody></table></body></html>
`;
}

/** The export as one zip file. */
export function exportCrateZip(db: DB, dataDir: string): Uint8Array {
  const root = `samplestead-export-${new Date().toISOString().slice(0, 10)}`;
  const out: Record<string, Uint8Array> = {};
  for (const [rel, f] of buildCrate(db, dataDir)) out[`${root}/${rel}`] = 'bytes' in f ? f.bytes : new Uint8Array(fs.readFileSync(f.source));
  return zipSync(out, { level: 6 });
}

/** The export as a folder. `outDir` must not exist yet or be empty, so an older export is never mixed with a new one. */
export function writeCrateFolder(db: DB, dataDir: string, outDir: string): { files: number } {
  if (fs.existsSync(outDir) && fs.readdirSync(outDir).length) throw new Error(`${outDir} is not empty. Give a folder that does not exist yet`);
  const files = buildCrate(db, dataDir);
  for (const [rel, f] of files) {
    const to = path.join(outDir, ...rel.split('/'));
    fs.mkdirSync(path.dirname(to), { recursive: true });
    if ('bytes' in f) fs.writeFileSync(to, f.bytes); else fs.copyFileSync(f.source, to);
  }
  return { files: files.size };
}
