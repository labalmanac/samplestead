import { VERSION } from './version.js';

/**
 * The HTTP API described as an OpenAPI 3.1 document, and the same as a plain page for people.
 *
 * Operations are listed below in a compact form. Routes that exist in the server and are not listed yet are
 * still put into the document, marked as not described, so the document never hides a route.
 * `test/openapi.test.ts` fails when an operation listed here no longer exists in the server.
 */
type Access = 'public' | 'member' | 'admin';
type Returns = 'json' | 'file' | 'events' | 'redirect' | 'html';
interface Op {
  method: string;
  path: string;
  tag: string;
  summary: string;
  access: Access;
  /** "name:type" pairs separated by spaces. A trailing ! marks a required one. The type defaults to string */
  query?: string;
  /** the same notation for the fields of a JSON body, or "file" for a multipart upload with one field called file */
  body?: string;
  returns: Returns;
  notes?: string;
}

const OPS: Op[] = [];
function op(route: string, tag: string, summary: string, extra: Partial<Omit<Op, 'method' | 'path' | 'tag' | 'summary'>> = {}): void {
  const [method, path] = route.split(' ') as [string, string];
  OPS.push({ method, path, tag, summary, access: 'member', returns: 'json', ...extra });
}

const PAGING = 'limit:integer offset:integer';
const SAMPLE_QUERY = `type_id:integer status q location_id:integer inventory ids ${PAGING} sort`;
const SAMPLE_BODY = 'fields:object parent_id:integer location_id:integer position status quantity:number unit lot expires_on low_stock_at:number notes code';
const SIGN = 'password! comment';

/* session */
op('GET /health', 'Session', 'Whether the server is up and can read its database', { access: 'public', notes: 'For load balancers and container health checks. Says nothing about the lab.' });
op('GET /state', 'Session', 'The version, whether the lab still needs its first account, and who is signed in', { access: 'public' });
op('POST /setup', 'Session', 'Create the first account, or load the demo lab', { access: 'public', body: 'username display_name password demo:boolean', notes: 'Only works while the lab has no account.' });
op('POST /login', 'Session', 'Sign in with a username and a password', { access: 'public', body: 'username! password!', notes: 'Answers with the session cookie.' });
op('POST /logout', 'Session', 'Sign out', { access: 'public' });
op('GET /auth/oidc/login', 'Session', 'Start a single sign-on', { access: 'public', returns: 'redirect', notes: 'Sends the browser to the identity provider. Answers 404 while single sign-on is off.' });
op('GET /auth/oidc/callback', 'Session', 'Finish a single sign-on', { access: 'public', returns: 'redirect', query: 'state code error error_description', notes: 'The identity provider sends the browser here. Not meant to be called by hand.' });
op('GET /openapi.json', 'Session', 'This description of the API, as OpenAPI 3.1', { access: 'public' });
op('GET /docs', 'Session', 'This description of the API, as a page', { access: 'public', returns: 'html' });

/* people */
op('GET /people', 'People', 'Names of the people of the lab');
op('GET /users', 'People', 'Accounts with their roles', { access: 'admin' });
op('POST /users', 'People', 'Add an account', { access: 'admin', body: 'username! display_name! password! role!' });
op('PATCH /users/{id}', 'People', 'Change an account', { body: 'display_name role active:boolean password current_password', notes: 'Members can change their own name and password. Roles and other people need an admin.' });

/* samples */
op('GET /types', 'Samples', 'Sample types with their fields', { query: 'archived' });
op('POST /types', 'Samples', 'Add a sample type', { access: 'admin', body: 'name! prefix! description schema:object is_inventory:boolean' });
op('PATCH /types/{id}', 'Samples', 'Change or archive a sample type', { access: 'admin', body: 'name description schema:object is_inventory:boolean archived:boolean' });
op('GET /samples', 'Samples', 'List and search samples', { query: SAMPLE_QUERY });
op('POST /samples', 'Samples', 'Register a sample', { body: `type_id:integer! name! ${SAMPLE_BODY}` });
op('GET /samples/{id}', 'Samples', 'One sample with its type, place, children and files');
op('PATCH /samples/{id}', 'Samples', 'Change a sample', { body: `name ${SAMPLE_BODY}` });
op('GET /samples/code/{code}', 'Samples', 'Find a sample by its code, as printed on its label');
op('POST /samples/{id}/aliquot', 'Samples', 'Split a sample into aliquots', { body: 'count:integer! quantity_each:number unit location_id:integer deduct_from_parent:boolean name' });
op('GET /samples/{id}/lineage', 'Samples', 'Ancestors and descendants of a sample');
op('GET /samples/{id}/events', 'Samples', 'The use log of a sample');
op('POST /samples/{id}/events', 'Samples', 'Record a use, a thaw or a note', { body: 'kind! amount:number note' });
op('POST /samples/events', 'Samples', 'Record the same thaw or note for several samples', { body: 'ids:array! kind! note' });
op('POST /samples/move', 'Samples', 'Move samples to places and positions', { body: 'moves:array!' });
op('POST /samples/place', 'Samples', 'Put samples into the free positions of a box', { body: 'ids:array! location_id:integer' });
op('POST /samples/bulk', 'Samples', 'Set the status of several samples', { body: 'ids:array! patch:object!' });

/* storage */
op('GET /locations', 'Storage', 'The storage tree');
op('POST /locations', 'Storage', 'Add a place', { body: 'name! kind! parent_id:integer grid_rows:integer grid_cols:integer notes' });
op('PATCH /locations/{id}', 'Storage', 'Change, move or archive a place', { body: 'name kind parent_id:integer grid_rows:integer grid_cols:integer notes archived:boolean' });
op('GET /locations/{id}/box', 'Storage', 'What sits in each position of a box');
op('GET /locations/{id}/free', 'Storage', 'The free positions of a box');

/* notebook */
op('GET /entries', 'Notebook', 'List and search notebook entries', { query: `q sample_id:integer ${PAGING}` });
op('POST /entries', 'Notebook', 'Start an entry', { body: 'title! entry_date body_md protocol_version_id:integer sample_ids:array equipment_ids:array' });
op('GET /entries/{id}', 'Notebook', 'One entry with its samples, reviews and signatures');
op('PATCH /entries/{id}', 'Notebook', 'Change a draft entry', { body: 'title entry_date body_md protocol_version_id:integer sample_ids:array equipment_ids:array' });
op('POST /entries/{id}/lock', 'Notebook', 'Sign and lock an entry', { body: SIGN, notes: 'The password is asked again. A locked entry can no longer be changed.' });
op('POST /entries/{id}/review', 'Notebook', 'Sign a locked entry as its reviewer', { body: SIGN });
op('GET /templates', 'Notebook', 'Entry templates');
op('POST /templates', 'Notebook', 'Save an entry template', { body: 'name! body_md' });
op('DELETE /templates/{id}', 'Notebook', 'Remove an entry template');
op('GET /protocols', 'Notebook', 'Protocols');
op('POST /protocols', 'Notebook', 'Add a protocol', { body: 'name! body_md!' });
op('GET /protocols/{id}', 'Notebook', 'One protocol with all its versions and approvals');
op('PATCH /protocols/{id}', 'Notebook', 'Archive or restore a protocol', { body: 'archived:boolean' });
op('POST /protocols/{id}/versions', 'Notebook', 'Add a version to a protocol', { body: 'body_md! change_note' });
op('POST /protocols/versions/{id}/approve', 'Notebook', 'Approve a protocol version by signing it', { body: SIGN, notes: 'Only an admin can approve.' });

/* equipment */
op('GET /equipment', 'Equipment', 'Instruments with their schedules', { query: 'retired' });
op('GET /equipment/due', 'Equipment', 'Calibration, verification and maintenance that is due or overdue', { query: 'days:integer' });
op('POST /equipment', 'Equipment', 'Add an instrument', { body: 'name! code kind manufacturer model serial location_id:integer notes' });
op('GET /equipment/{id}', 'Equipment', 'One instrument with its schedules, its log and its history');
op('PATCH /equipment/{id}', 'Equipment', 'Change an instrument, or take it out of service', { body: 'name kind manufacturer model serial location_id:integer notes status', notes: 'A change of status needs a reason in the x-change-reason header.' });
op('POST /equipment/{id}/schedules', 'Equipment', 'Add a schedule to an instrument', { body: 'kind! interval_days:integer! name next_due' });
op('PATCH /equipment/schedules/{id}', 'Equipment', 'Change or stop a schedule', { body: 'name interval_days:integer next_due active:boolean' });
op('POST /equipment/{id}/events', 'Equipment', 'Write to the log of an instrument', { body: 'kind schedule_id:integer performed_on result performed_by certificate entry_id:integer note', notes: 'A log entry is never changed or removed. Work logged against a schedule moves its due date on, and a failed calibration or verification takes the instrument out of service.' });

/* training */
op('GET /training', 'Training', 'Training records', { query: 'user_id:integer protocol_id:integer' });
op('GET /training/matrix', 'Training', 'Who is trained on the current version of each protocol');
op('POST /training', 'Training', 'Record that a person was trained on a protocol, and sign it', { access: 'admin', body: 'user_id:integer! protocol_id:integer protocol_version_id:integer trained_on expires_on note password! comment' });
op('POST /training/{id}/withdraw', 'Training', 'Withdraw a training record', { access: 'admin', body: 'reason!', notes: 'The record is kept and marked as withdrawn.' });

/* deviations and change control */
op('GET /deviations', 'Deviations and changes', 'Deviations', { query: 'status' });
op('POST /deviations', 'Deviations and changes', 'Raise a deviation', { body: 'title! description occurred_on severity root_cause entry_id:integer equipment_id:integer protocol_id:integer sample_id:integer' });
op('GET /deviations/{id}', 'Deviations and changes', 'One deviation with its actions and signatures');
op('PATCH /deviations/{id}', 'Deviations and changes', 'Change an open deviation', { body: 'title description occurred_on severity root_cause entry_id:integer equipment_id:integer protocol_id:integer sample_id:integer' });
op('POST /deviations/{id}/actions', 'Deviations and changes', 'Add a correction, a corrective action or a preventive action', { body: 'description! kind owner_id:integer due_on' });
op('POST /deviations/actions/{id}/resolve', 'Deviations and changes', 'Finish or cancel an action', { body: 'status outcome' });
op('POST /deviations/{id}/close', 'Deviations and changes', 'Close a deviation by signing it', { access: 'admin', body: SIGN, notes: 'Needs a root cause and no open action. A closed deviation can no longer be changed.' });
op('GET /actions', 'Deviations and changes', 'Open actions', { query: 'mine' });
op('GET /changes', 'Deviations and changes', 'Change requests for protocols', { query: 'status protocol_id:integer' });
op('POST /changes', 'Deviations and changes', 'Ask for a change to a protocol', { body: 'protocol_id:integer! title! reason! proposed_body_md! impact retraining:boolean' });
op('GET /changes/{id}', 'Deviations and changes', 'One change request');
op('POST /changes/{id}/approve', 'Deviations and changes', 'Approve a change request by signing it', { access: 'admin', body: 'password! note', notes: 'Refused from the person who asked for the change. Writes the proposed text as the next version of the protocol, approved.' });
op('POST /changes/{id}/reject', 'Deviations and changes', 'Reject a change request', { access: 'admin', body: 'note' });
op('POST /changes/{id}/withdraw', 'Deviations and changes', 'Withdraw a change request', { notes: 'Only the person who asked, or an admin.' });

/* files */
op('GET /attachments', 'Files', 'Files attached to a record, with their signatures', { query: 'owner_kind! owner_id:integer!' });
op('POST /attachments', 'Files', 'Attach a file to an entry, a sample or a result set', { query: 'owner_kind! owner_id:integer!', body: 'file' });
op('GET /attachments/{id}', 'Files', 'Download an attached file', { query: 'download', returns: 'file' });
op('POST /attachments/{id}/sign', 'Files', 'Sign an attached file', { body: 'password! meaning! comment' });
op('POST /entries/{id}/instrument-file', 'Files', 'Attach an instrument file to an entry and read its plates into a result set', { query: 'dry_run equipment_id:integer name assay analyte unit run_date', body: 'file', notes: 'A plate layout can be sent in a second field called layout. With dry_run=1 the file is read and nothing is kept.' });

/* results */
op('GET /results', 'Results', 'Result sets');
op('POST /results', 'Results', 'Add a result set with its rows', { body: 'meta:object! rows:array!' });
op('GET /results/{id}', 'Results', 'One result set with its rows and files');
op('DELETE /results/{id}', 'Results', 'Delete a result set', { notes: 'Needs a reason in the x-change-reason header. Only the person who imported it, or an admin.' });

/* import */
op('POST /import/upload', 'Import', 'Upload a CSV or Excel file to import from', { query: 'sheet', body: 'file', notes: 'Answers with an upload_id that the other import calls take. Uploads are kept for an hour.' });
op('POST /import/samples/suggest', 'Import', 'Suggest how the columns map to sample fields', { body: 'upload_id! use_model:boolean' });
op('POST /import/samples/plan', 'Import', 'Check an import of samples without writing anything', { body: 'upload_id! type_id:integer new_type:object mapping:object default_location_id:integer' });
op('POST /import/samples/apply', 'Import', 'Import the samples', { body: 'upload_id! type_id:integer new_type:object mapping:object default_location_id:integer' });
op('POST /import/results/suggest', 'Import', 'Suggest how the columns map to result fields', { body: 'upload_id!' });
op('POST /import/results/apply', 'Import', 'Import results from an instrument file', { body: 'upload_id! layout_upload_id mapping:object meta:object dry_run:boolean' });

/* export and backup */
op('GET /export/samples.csv', 'Export and backup', 'Samples as CSV', { query: SAMPLE_QUERY, returns: 'file' });
op('GET /export/samples.xlsx', 'Export and backup', 'Samples as an Excel workbook', { query: SAMPLE_QUERY, returns: 'file' });
op('GET /export/results/{id}.csv', 'Export and backup', 'The rows of a result set as CSV', { returns: 'file' });
op('GET /export/audit.csv', 'Export and backup', 'The audit trail as CSV', { access: 'admin', returns: 'file' });
op('GET /export/all.json', 'Export and backup', 'Every record as one JSON document', { access: 'admin', returns: 'file' });
op('GET /export/all.eln', 'Export and backup', 'Every record as an .eln archive (ELN Consortium format)', { access: 'admin', returns: 'file' });
op('GET /export/all.crate.zip', 'Export and backup', 'Every record in open formats: an RO-Crate with CSV tables, Markdown and the attached files', { access: 'admin', returns: 'file' });
op('GET /export/backup.db', 'Export and backup', 'A consistent copy of the database alone', { access: 'admin', returns: 'file' });
op('GET /export/backup.tar', 'Export and backup', 'A full backup: database, attached files, anchor proofs and a manifest', { access: 'admin', returns: 'file', notes: 'Check it with "samplestead backup --verify FILE" and bring it back with "samplestead restore FILE".' });
op('GET /backups', 'Export and backup', 'The automatic database copies kept next to the data', { access: 'admin' });
op('POST /backups', 'Export and backup', 'Write a database copy now', { access: 'admin' });

/* history */
op('GET /audit', 'History', 'The audit trail, newest first', { query: `${PAGING} entity via` });
op('GET /audit/verify', 'History', 'Recompute the audit chain and check signatures, files and anchors');
op('GET /history/{entity}/{id}', 'History', 'The audit trail of one record');
op('GET /audit/anchors', 'History', 'Timestamp proofs of the audit trail');
op('POST /audit/anchors', 'History', 'Take an anchor now', { access: 'admin' });
op('GET /audit/anchors/{id}/proof', 'History', 'Download a timestamp proof', { returns: 'file' });
op('GET /search', 'History', 'Search samples, entries and protocols', { query: 'q!' });

/* today and orders */
op('GET /today', 'Orders', 'What needs attention today');
op('GET /orders', 'Orders', 'The order list', { query: 'status' });
op('POST /orders', 'Orders', 'Ask for something to be ordered', { body: 'name sample_id:integer supplier catalog_number quantity:number unit note' });
op('PATCH /orders/{id}', 'Orders', 'Set the status of an order', { body: 'status!' });
op('POST /orders/{id}/receive', 'Orders', 'Receive an order into the inventory', { body: 'quantity:number lot expires_on location_id:integer type_id:integer' });

/* dashboards and the assistant */
op('GET /dashboards', 'Dashboards', 'Dashboards');
op('POST /dashboards', 'Dashboards', 'Add a dashboard', { body: 'name!' });
op('GET /dashboards/{id}', 'Dashboards', 'One dashboard with its views, run on current data');
op('PATCH /dashboards/{id}', 'Dashboards', 'Rename a dashboard or reorder its views', { body: 'name order:array' });
op('DELETE /dashboards/{id}', 'Dashboards', 'Delete a dashboard');
op('POST /dashboards/{id}/pins', 'Dashboards', 'Pin a view to a dashboard', { body: 'spec:object! title' });
op('PATCH /pins/{id}', 'Dashboards', 'Change a pinned view', { body: 'spec:object title' });
op('DELETE /pins/{id}', 'Dashboards', 'Remove a pinned view');
op('POST /views/run', 'Dashboards', 'Run a view specification and get its data', { body: 'spec:object!' });
op('POST /ask', 'Assistant', 'Ask the assistant a question', { body: 'question! conversation_id:integer', returns: 'events', notes: 'Answers as server-sent events: "step" while it works, then "done" or "error".' });
op('GET /conversations', 'Assistant', 'Your conversations with the assistant');
op('GET /conversations/{id}', 'Assistant', 'One conversation, with its views run on current data');
op('DELETE /conversations/{id}', 'Assistant', 'Delete a conversation');
op('GET /proposals', 'Assistant', 'Changes the assistant has proposed', { query: 'status' });
op('POST /proposals/{id}/confirm', 'Assistant', 'Apply a proposed change');
op('POST /proposals/{id}/reject', 'Assistant', 'Turn a proposed change down');

/* settings */
op('GET /settings/llm', 'Settings', 'The language model settings, without the key', { access: 'admin' });
op('PUT /settings/llm', 'Settings', 'Change the language model settings', { access: 'admin', body: 'provider model base_url api_key effort clear_api_key:boolean' });
op('POST /settings/llm/test', 'Settings', 'Send one test message to the language model', { access: 'admin' });
op('GET /settings/security', 'Settings', 'Sign-in and approval settings', { access: 'admin' });
op('PUT /settings/security', 'Settings', 'Change sign-in and approval settings', { access: 'admin', body: 'session_idle_minutes:integer require_approved_protocols:boolean' });
op('GET /settings/anchoring', 'Settings', 'Timestamping services for the audit trail', { access: 'admin' });
op('PUT /settings/anchoring', 'Settings', 'Change the timestamping services', { access: 'admin', body: 'opentimestamps_url rfc3161_url' });
op('GET /settings/sso', 'Settings', 'Single sign-on settings, without the client secret', { access: 'admin' });
op('PUT /settings/sso', 'Settings', 'Change the single sign-on settings', { access: 'admin', body: 'enabled:boolean issuer client_id client_secret clear_client_secret:boolean label scopes auto_create:boolean allowed_domains:array public_url' });
op('POST /settings/sso/test', 'Settings', 'Ask the identity provider for its configuration', { access: 'admin' });

export const DOCUMENTED: readonly Op[] = OPS;

/* ───────── from the compact list to OpenAPI ───────── */
const TAGS: [string, string][] = [
  ['Session', 'Signing in and out, and the state of the server.'],
  ['People', 'Accounts and roles.'],
  ['Samples', 'Samples, their types, their lineage and their use log.'],
  ['Storage', 'Rooms, freezers, racks and boxes.'],
  ['Notebook', 'Entries, templates and versioned protocols, with signatures.'],
  ['Equipment', 'Instruments, their schedules and their logs.'],
  ['Training', 'Training records for protocols.'],
  ['Deviations and changes', 'Deviations with their actions, and change requests for protocols.'],
  ['Files', 'Files attached to records.'],
  ['Results', 'Result sets from instruments and assays.'],
  ['Import', 'Bringing in samples and results from CSV and Excel files.'],
  ['Export and backup', 'Getting data out in open formats, and backups.'],
  ['History', 'The audit trail, its checks and its timestamp proofs.'],
  ['Orders', 'The order list and the Today page.'],
  ['Dashboards', 'Saved views.'],
  ['Assistant', 'The data assistant.'],
  ['Settings', 'What an admin sets up.'],
  ['Other', 'Routes that exist and are not described here yet.'],
];

interface Field { name: string; type: string; required: boolean }
const fields = (spec: string | undefined): Field[] => (spec ?? '').split(/\s+/).filter(Boolean).map((f) => {
  const required = f.endsWith('!');
  const [name, type] = (required ? f.slice(0, -1) : f).split(':') as [string, string | undefined];
  return { name, type: type ?? 'string', required };
});
const schemaOf = (type: string): Record<string, unknown> => (type === 'array' ? { type: 'array', items: {} } : type === 'object' ? { type: 'object', additionalProperties: true } : { type });
const FILE_TYPES: Record<string, string> = { '.csv': 'text/csv', '.xlsx': 'application/vnd.openxmlformats-officedocument.spreadsheetml.sheet', '.json': 'application/json', '.eln': 'application/vnd.eln+zip', '.zip': 'application/zip', '.db': 'application/vnd.sqlite3', '.tar': 'application/x-tar' };

/** Hono writes a parameter as ":id". OpenAPI writes "{id}". */
export const toOpenApiPath = (honoPath: string): string => honoPath.replace(/^\/api/, '').replace(/:(\w+)/g, '{$1}');
const keyOf = (method: string, path: string) => `${method.toUpperCase()} ${path}`;

const ERROR = { $ref: '#/components/responses/Error' };

function operation(o: Op): Record<string, unknown> {
  const params: Record<string, unknown>[] = [...o.path.matchAll(/\{(\w+)\}/g)].map((m) => ({ name: m[1], in: 'path', required: true, schema: { type: m[1] === 'code' || m[1] === 'entity' ? 'string' : 'integer' } }));
  for (const f of fields(o.query)) params.push({ name: f.name, in: 'query', required: f.required, schema: schemaOf(f.type) });
  const changes = !['GET', 'HEAD'].includes(o.method);
  if (changes) {
    params.push({ $ref: '#/components/parameters/ChangeHeader' });
    if (o.access !== 'public') params.push({ $ref: '#/components/parameters/ChangeReason' });
  }
  const ext = Object.keys(FILE_TYPES).find((e) => o.path.endsWith(e));
  const ok: Record<string, unknown> =
    o.returns === 'redirect' ? { description: 'A redirect.' }
    : o.returns === 'events' ? { description: 'A stream of server-sent events.', content: { 'text/event-stream': { schema: { type: 'string' } } } }
    : o.returns === 'html' ? { description: 'A page.', content: { 'text/html': { schema: { type: 'string' } } } }
    : o.returns === 'file' ? { description: 'The file.', content: { [ext ? FILE_TYPES[ext]! : 'application/octet-stream']: { schema: { type: 'string', format: 'binary' } } } }
    : { description: 'The result, as JSON.', content: { 'application/json': { schema: {} } } };
  const body = o.body === 'file'
    ? { required: true, content: { 'multipart/form-data': { schema: { type: 'object', required: ['file'], properties: { file: { type: 'string', format: 'binary' } } } } } }
    : o.body
      ? { required: true, content: { 'application/json': { schema: { type: 'object', properties: Object.fromEntries(fields(o.body).map((f) => [f.name, schemaOf(f.type)])), ...(fields(o.body).some((f) => f.required) ? { required: fields(o.body).filter((f) => f.required).map((f) => f.name) } : {}) } } } }
      : undefined;
  return {
    operationId: `${o.method.toLowerCase()}${o.path.replace(/[{}]/g, '').replace(/[^A-Za-z0-9]+(.)?/g, (_, c: string | undefined) => (c ?? '').toUpperCase())}`,
    tags: [o.tag], summary: o.summary,
    ...(o.notes || o.access === 'admin' ? { description: [o.access === 'admin' ? 'Admins only.' : '', o.notes ?? ''].filter(Boolean).join(' ') } : {}),
    ...(params.length ? { parameters: params } : {}),
    ...(body ? { requestBody: body } : {}),
    responses: {
      [o.returns === 'redirect' ? '302' : '200']: ok,
      ...(o.returns === 'redirect' ? {} : { '400': ERROR }),
      ...(o.access === 'public' ? {} : { '401': ERROR }),
      ...(o.access === 'admin' || changes ? { '403': ERROR } : {}),
    },
    security: o.access === 'public' ? [] : [{ session: [] }],
    ...(o.access === 'admin' ? { 'x-samplestead-role': 'admin' } : {}),
  };
}

/** Every operation: the described ones, then any route the server has that is not described yet. */
export function allOperations(routes: { method: string; path: string }[] = []): Op[] {
  const known = new Set(OPS.map((o) => keyOf(o.method, o.path)));
  const extra: Op[] = [];
  for (const r of routes) {
    if (r.method === 'ALL' || !r.path.startsWith('/api/') || r.path.includes('*')) continue;
    const path = toOpenApiPath(r.path), key = keyOf(r.method, path);
    if (known.has(key)) continue;
    known.add(key);
    extra.push({ method: r.method.toUpperCase(), path, tag: 'Other', summary: 'Not described yet', access: 'member', returns: 'json' });
  }
  return [...OPS, ...extra];
}

export function buildOpenApi(routes: { method: string; path: string }[] = []): Record<string, unknown> {
  const ops = allOperations(routes);
  const paths: Record<string, Record<string, unknown>> = {};
  for (const o of ops) (paths[o.path] ??= {})[o.method.toLowerCase()] = operation(o);
  return {
    openapi: '3.1.0',
    info: {
      title: 'samplestead API', version: VERSION, license: { name: 'MIT', identifier: 'MIT' },
      description: [
        'The HTTP API of a samplestead server. The web app uses nothing else, so everything the app does can be done through it.',
        '',
        '**Signing in.** `POST /api/login` answers with a session cookie. Send that cookie with every other call.',
        '',
        '**Changing things.** Every call that is not a GET must carry the header `x-samplestead: 1`. Calls from a browser must come from the server\'s own origin. This keeps another website from acting for a signed-in person.',
        '',
        '**Reasons.** A change may carry `x-change-reason`, percent-encoded. It is stored with the change in the audit trail. Deleting a result set requires one.',
        '',
        '**Errors.** A failed call answers with a 4xx or 5xx status and a JSON body `{ "error": "…" }` in plain words.',
        '',
        'Request bodies name the fields the server reads. Responses are JSON objects and are not described field by field yet.',
      ].join('\n'),
    },
    servers: [{ url: '/api', description: 'This server' }],
    tags: TAGS.filter(([name]) => ops.some((o) => o.tag === name)).map(([name, description]) => ({ name, description })),
    paths,
    components: {
      securitySchemes: { session: { type: 'apiKey', in: 'cookie', name: 'samplestead_session', description: 'The session cookie set by POST /api/login, or by a single sign-on.' } },
      parameters: {
        ChangeHeader: { name: 'x-samplestead', in: 'header', required: true, schema: { type: 'string', enum: ['1'] }, description: 'Must be sent with every call that changes something.' },
        ChangeReason: { name: 'x-change-reason', in: 'header', required: false, schema: { type: 'string' }, description: 'Why the change is made, percent-encoded. The first 500 characters are kept in the audit trail.' },
      },
      responses: { Error: { description: 'The call was refused or failed.', content: { 'application/json': { schema: { $ref: '#/components/schemas/Error' } } } } },
      schemas: { Error: { type: 'object', required: ['error'], properties: { error: { type: 'string', description: 'What went wrong, in plain words.' }, details: {} } } },
    },
  };
}

/* ───────── the same, as a page ───────── */
const esc = (s: unknown) => String(s ?? '').replace(/&/g, '&amp;').replace(/</g, '&lt;').replace(/>/g, '&gt;').replace(/"/g, '&quot;');

/** A self-contained page: no script and nothing loaded from elsewhere, so it fits the server's content security policy. */
export function renderDocs(routes: { method: string; path: string }[] = []): string {
  const ops = allOperations(routes);
  const fieldList = (label: string, spec: string | undefined) => {
    const fs = fields(spec);
    return fs.length ? `<div class="f"><span>${label}</span> ${fs.map((f) => `<code>${esc(f.name)}</code>${f.type === 'string' ? '' : ` <i>${esc(f.type)}</i>`}${f.required ? ' <b>required</b>' : ''}`).join(', ')}</div>` : '';
  };
  const sections = TAGS.filter(([name]) => ops.some((o) => o.tag === name)).map(([name, description]) => `
<section id="${esc(name.toLowerCase().replace(/\s+/g, '-'))}"><h2>${esc(name)}</h2><p>${esc(description)}</p>
${ops.filter((o) => o.tag === name).map((o) => `<article><h3><span class="m ${o.method.toLowerCase()}">${o.method}</span> <code>/api${esc(o.path)}</code>${o.access === 'admin' ? ' <span class="a">admin</span>' : o.access === 'public' ? ' <span class="a">no sign-in</span>' : ''}</h3>
<p>${esc(o.summary)}.${o.notes ? ` ${esc(o.notes)}` : ''}</p>${fieldList('Query', o.query)}${o.body === 'file' ? '<div class="f"><span>Body</span> a multipart form with one field, <code>file</code></div>' : fieldList('JSON body', o.body)}${o.returns === 'json' ? '' : `<div class="f"><span>Answers with</span> ${o.returns === 'file' ? 'a file' : o.returns === 'events' ? 'server-sent events' : o.returns === 'html' ? 'a page' : 'a redirect'}</div>`}</article>`).join('\n')}
</section>`).join('\n');
  return `<!doctype html>
<html lang="en"><head><meta charset="utf-8"><meta name="viewport" content="width=device-width, initial-scale=1"><title>samplestead API ${esc(VERSION)}</title>
<style>
/* the colours and shapes of docs/brand.md: plain neutrals, ink for text, the highlighter as the one fill */
:root{color-scheme:light dark;--ink:#0d0d0d;--soft:#4a4a48;--line:#d6d6d3;--bg:#f3f3f2;--card:#ffffff;--well:#e8e8e6;--hl:#ffe34d;--del:#a11616}
@media (prefers-color-scheme:dark){:root{--ink:#ededeb;--soft:#a3a3a0;--line:#303030;--bg:#0f0f0f;--card:#171717;--well:#232322;--del:#f08f86}}
body{font:14px/1.55 "IBM Plex Sans",ui-sans-serif,system-ui,-apple-system,"Segoe UI",sans-serif;color:var(--ink);background:var(--bg);margin:0}
main{max-width:56rem;margin:0 auto;padding:2rem 1rem 4rem}h1{font-size:19px;margin:0 0 .25rem}h2{font-size:14px;margin:2.5rem 0 .25rem;padding-top:.5rem;border-top:2px solid var(--ink)}
h3{font-size:14px;margin:0;font-weight:500;overflow-wrap:anywhere}p{margin:.3rem 0 .5rem}nav{display:flex;flex-wrap:wrap;gap:.25rem .9rem;margin:1rem 0}a{color:inherit}
code,pre{font-family:"IBM Plex Mono",ui-monospace,SFMono-Regular,Menlo,Consolas,monospace;font-size:.92em}pre{background:var(--well);padding:.6rem .8rem;border-radius:3px;overflow-x:auto}
article{background:var(--card);border:1px solid var(--line);border-radius:3px;padding:.6rem .8rem;margin:.5rem 0}
.m{display:inline-block;min-width:4.2em;font:600 11px "IBM Plex Mono",ui-monospace,monospace;letter-spacing:.04em}.delete{color:var(--del)}.post,.put,.patch{background:var(--hl);color:#0d0d0d;min-width:0;padding:0 .4em;margin-right:.6em;border-radius:2px}
.a{font-size:11px;color:var(--soft);border:1px solid var(--line);border-radius:2px;padding:0 .5em;margin-left:.3em;white-space:nowrap}.f{color:var(--soft);font-size:12.5px;margin-top:.2rem}.f span{display:inline-block;min-width:6.5em}.f b{font-weight:500;font-size:.9em}.f i{font-size:.9em}
.lead{color:var(--soft)}ul{padding-left:1.2rem}
</style></head>
<body><main>
<h1>samplestead API</h1>
<p class="lead">Version ${esc(VERSION)}. The web app uses nothing but this API, so everything the app does can be scripted. The same description for machines is at <a href="/api/openapi.json"><code>/api/openapi.json</code></a> (OpenAPI 3.1), which Swagger UI, Redoc, Postman and client generators read.</p>
<ul>
<li><b>Sign in</b> with <code>POST /api/login</code> and keep the session cookie it answers with.</li>
<li><b>Every call that changes something</b> carries the header <code>x-samplestead: 1</code>.</li>
<li><b>A reason</b> for a change can travel in <code>x-change-reason</code>, percent-encoded. It is kept in the audit trail.</li>
<li><b>Errors</b> come back as <code>{ "error": "…" }</code> with a 4xx or 5xx status.</li>
</ul>
<pre><code>curl -c jar -H 'x-samplestead: 1' -H 'content-type: application/json' \\
     -d '{"username":"ada","password":"…"}' http://localhost:4173/api/login
curl -b jar 'http://localhost:4173/api/samples?q=HeLa&amp;limit=5'</code></pre>
<nav>${TAGS.filter(([name]) => ops.some((o) => o.tag === name)).map(([name]) => `<a href="#${esc(name.toLowerCase().replace(/\s+/g, '-'))}">${esc(name)}</a>`).join('')}</nav>
${sections}
</main></body></html>
`;
}
