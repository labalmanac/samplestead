import fs from 'node:fs';
import path from 'node:path';
import { strToU8, zipSync } from 'fflate';
import { DB, all } from './db.js';
import { SampleQuery, listSamples, listTypes, locationPath } from './samples.js';
import { VERSION } from './version.js';

/** Samples as a flat table: built-in columns first, then one column per type field. */
export function samplesTable(db: DB, query: SampleQuery = {}): { headers: string[]; rows: unknown[][] } {
  const { rows } = listSamples(db, { ...query, limit: 5000, offset: 0 });
  const fieldKeys: string[] = [];
  const titles = new Map<string, string>();
  const types = listTypes(db, true);
  const usedTypes = new Set(rows.map((r) => r.type_id));
  for (const t of types) {
    if (!usedTypes.has(t.id)) continue;
    for (const [k, def] of Object.entries(t.schema.properties)) {
      if (!fieldKeys.includes(k)) { fieldKeys.push(k); titles.set(k, def.title ?? k); }
    }
  }
  const headers = ['Code', 'Name', 'Type', 'Status', 'Location', 'Position', 'Quantity', 'Unit', 'Lot', 'Expires', 'Parent', ...fieldKeys.map((k) => titles.get(k)!), 'Created'];
  return {
    headers,
    rows: rows.map((r) => [r.code, r.name, r.type, r.status, r.location_path, r.position, r.quantity, r.unit, r.lot, r.expires_on, r.parent_code,
      ...fieldKeys.map((k) => r.fields[k] ?? null), r.created_at.slice(0, 10)]),
  };
}

const DUMP_TABLES = ['sample_type', 'location', 'sample', 'protocol', 'protocol_version', 'entry', 'entry_sample', 'attachment', 'result_set', 'result', 'dashboard', 'pinned_view', 'entry_review', 'signature',
  'equipment', 'equipment_schedule', 'equipment_event', 'entry_equipment', 'training_record', 'deviation', 'capa_action', 'change_request', 'audit'];
const JSON_COLS: Record<string, string[]> = { sample_type: ['schema'], sample: ['fields'], result: ['extra'], pinned_view: ['spec'], audit: ['before', 'after'] };

/** Everything in the database as one JSON document. Passwords, sessions and settings are left out. */
export function exportJson(db: DB): Record<string, unknown> {
  const out: Record<string, unknown> = {
    format: 'samplestead-export', format_version: 1, app_version: VERSION, exported_at: new Date().toISOString(),
    people: all(db, 'SELECT id, display_name, role, active FROM person'),
  };
  for (const t of DUMP_TABLES) {
    out[t] = all(db, `SELECT * FROM ${t}`).map((row) => {
      const r: Record<string, unknown> = { ...row };
      for (const c of JSON_COLS[t] ?? []) if (typeof r[c] === 'string') { try { r[c] = JSON.parse(r[c] as string); } catch { /* keep text */ } }
      return r;
    });
  }
  // proofs are binary, so they travel as base64
  out.anchor = all<Record<string, unknown> & { proof: Uint8Array; detail: string }>(db, 'SELECT * FROM anchor').map((r) => ({ ...r, detail: JSON.parse(r.detail), proof: Buffer.from(r.proof).toString('base64') }));
  return out;
}

/**
 * An .eln archive: a zip holding an RO-Crate (ro-crate-metadata.json) with one dataset per notebook entry
 * and per sample, following the ELN Consortium file format. Attachments are included as files.
 */
export function exportEln(db: DB, dataDir: string): Uint8Array {
  const root = `samplestead-export-${new Date().toISOString().slice(0, 10)}`;
  const files: Record<string, Uint8Array> = {};
  const graph: Record<string, unknown>[] = [];
  const people = all<{ id: number; display_name: string }>(db, 'SELECT id, display_name FROM person');
  const personId = (id: number | null) => (id == null ? undefined : { '@id': `#person-${id}` });
  for (const p of people) graph.push({ '@id': `#person-${p.id}`, '@type': 'Person', name: p.display_name });

  const attachments = all<{ id: number; filename: string; mime: string; size: number; sha256: string; owner_kind: string; owner_id: number }>(db, 'SELECT * FROM attachment');
  const addFiles = (folder: string, kind: string, id: number): { '@id': string }[] => {
    const parts: { '@id': string }[] = [];
    for (const a of attachments.filter((x) => x.owner_kind === kind && x.owner_id === id)) {
      const src = path.join(dataDir, 'attachments', a.sha256);
      if (!/^[0-9a-f]{64}$/.test(a.sha256) || !fs.existsSync(src)) continue;
      const rel = `${folder}${a.id}-${a.filename}`;
      files[`${root}/${rel}`] = new Uint8Array(fs.readFileSync(src));
      graph.push({ '@id': `./${rel}`, '@type': 'File', name: a.filename, encodingFormat: a.mime, contentSize: String(a.size), sha256: a.sha256 });
      parts.push({ '@id': `./${rel}` });
    }
    return parts;
  };

  const rootParts: { '@id': string }[] = [];
  const samples = all<Record<string, unknown>>(db, `SELECT s.*, t.name type_name, p.code parent_code FROM sample s JOIN sample_type t ON t.id = s.type_id LEFT JOIN sample p ON p.id = s.parent_id ORDER BY s.id`);
  for (const s of samples) {
    const folder = `samples/${s.code}/`;
    const fields = JSON.parse(s.fields as string) as Record<string, unknown>;
    const props = { ...fields, status: s.status, location: locationPath(db, s.location_id as number | null) || undefined, position: s.position ?? undefined, quantity: s.quantity ?? undefined, unit: s.unit ?? undefined, lot: s.lot ?? undefined, expires_on: s.expires_on ?? undefined, parent: s.parent_code ?? undefined };
    const variables = Object.entries(props).filter(([, v]) => v !== undefined && v !== null && v !== '').map(([k, v]) => {
      const pid = `#sample-${s.id}-${k}`;
      graph.push({ '@id': pid, '@type': 'PropertyValue', propertyID: k, name: k, value: v });
      return { '@id': pid };
    });
    graph.push({
      '@id': `./${folder}`, '@type': 'Dataset', name: `${s.code} ${s.name}`, identifier: s.code, genre: 'resource', category: s.type_name,
      dateCreated: s.created_at, dateModified: s.updated_at, author: personId(s.created_by as number | null), text: s.notes || undefined,
      variableMeasured: variables, hasPart: addFiles(folder, 'sample', s.id as number),
      isBasedOn: s.parent_code ? { '@id': `./samples/${s.parent_code}/` } : undefined,
    });
    rootParts.push({ '@id': `./${folder}` });
  }
  const entries = all<Record<string, unknown>>(db, 'SELECT * FROM entry ORDER BY id');
  for (const e of entries) {
    const folder = `entries/${e.id}/`;
    const linked = all<{ code: string }>(db, 'SELECT s.code FROM entry_sample es JOIN sample s ON s.id = es.sample_id WHERE es.entry_id = ?', e.id);
    files[`${root}/${folder}entry.md`] = strToU8(`# ${e.title}\n\n${e.body_md}\n`);
    graph.push({ '@id': `./${folder}entry.md`, '@type': 'File', name: 'entry.md', encodingFormat: 'text/markdown' });
    graph.push({
      '@id': `./${folder}`, '@type': 'Dataset', name: e.title, identifier: `entry-${e.id}`, genre: 'experiment',
      dateCreated: e.created_at, dateModified: e.updated_at, temporal: e.entry_date, author: personId(e.created_by as number | null),
      text: e.body_md, encodingFormat: 'text/markdown', creativeWorkStatus: e.status,
      mentions: linked.map((l) => ({ '@id': `./samples/${l.code}/` })),
      hasPart: [{ '@id': `./${folder}entry.md` }, ...addFiles(folder, 'entry', e.id as number)],
    });
    rootParts.push({ '@id': `./${folder}` });
  }
  const protocols = all<{ id: number; name: string; version: number; body_md: string; created_at: string }>(db, `
    SELECT p.id, p.name, v.version, v.body_md, v.created_at FROM protocol p JOIN protocol_version v ON v.protocol_id = p.id ORDER BY p.id, v.version`);
  for (const p of protocols) {
    const rel = `protocols/${p.id}-v${p.version}.md`;
    files[`${root}/${rel}`] = strToU8(`# ${p.name} (version ${p.version})\n\n${p.body_md}\n`);
    graph.push({ '@id': `./${rel}`, '@type': 'File', name: `${p.name} v${p.version}`, encodingFormat: 'text/markdown', dateCreated: p.created_at, version: String(p.version) });
    rootParts.push({ '@id': `./${rel}` });
  }
  // the complete machine-readable dump travels with the archive, so nothing is lost on the way out
  files[`${root}/samplestead-export.json`] = strToU8(JSON.stringify(exportJson(db), null, 2));
  graph.push({ '@id': './samplestead-export.json', '@type': 'File', name: 'Complete samplestead export', encodingFormat: 'application/json' });
  rootParts.push({ '@id': './samplestead-export.json' });

  const metadata = {
    '@context': 'https://w3id.org/ro/crate/1.1/context',
    '@graph': [
      {
        '@id': 'ro-crate-metadata.json', '@type': 'CreativeWork', about: { '@id': './' },
        conformsTo: { '@id': 'https://w3id.org/ro/crate/1.1' }, dateCreated: new Date().toISOString(),
        sdPublisher: { '@id': '#samplestead' }, version: '1.0',
      },
      { '@id': '#samplestead', '@type': 'Organization', name: 'samplestead', slogan: 'A sample-first ELN-LIMS', url: 'https://github.com/labalmanac/samplestead', softwareVersion: VERSION },
      { '@id': './', '@type': 'Dataset', name: 'samplestead export', datePublished: new Date().toISOString(), hasPart: rootParts },
      ...graph.map((g) => Object.fromEntries(Object.entries(g).filter(([, v]) => v !== undefined))),
    ],
  };
  files[`${root}/ro-crate-metadata.json`] = strToU8(JSON.stringify(metadata, null, 2));
  return zipSync(files, { level: 6 });
}
