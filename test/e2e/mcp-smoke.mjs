// Talks to the MCP server over stdio the way a host would: initialize, list tools, call them, read the view resource.
// Usage: npm run build && node test/e2e/mcp-smoke.mjs
import { spawn, spawnSync } from 'node:child_process';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';

const dataDir = fs.mkdtempSync(path.join(os.tmpdir(), 'samplestead-mcp-'));
const env = { ...process.env, NODE_NO_WARNINGS: '1' };
// seed the demo lab, then stop the web server again
const seed = spawn(process.execPath, ['dist/server/cli.js', 'demo', '--data', dataDir, '--port', '4621'], { env });
await new Promise((r) => seed.stdout.on('data', (d) => String(d).includes('is running') && r()));
seed.kill();
spawnSync('sleep', ['0.3']);

const child = spawn(process.execPath, ['dist/server/cli.js', 'mcp', '--data', dataDir], { env, stdio: ['pipe', 'pipe', 'inherit'] });
let buf = '';
const waiting = new Map();
child.stdout.on('data', (d) => {
  buf += d;
  let i;
  while ((i = buf.indexOf('\n')) >= 0) {
    const line = buf.slice(0, i).trim(); buf = buf.slice(i + 1);
    if (!line) continue;
    const msg = JSON.parse(line);
    if (msg.id != null && waiting.has(msg.id)) { waiting.get(msg.id)(msg); waiting.delete(msg.id); }
  }
});
let id = 0;
const rpc = (method, params) => new Promise((resolve, reject) => {
  const n = ++id;
  waiting.set(n, (m) => (m.error ? reject(new Error(`${method}: ${JSON.stringify(m.error)}`)) : resolve(m.result)));
  child.stdin.write(`${JSON.stringify({ jsonrpc: '2.0', id: n, method, params })}\n`);
  setTimeout(() => reject(new Error(`${method} timed out`)), 10000);
});
const check = (name, ok, detail = '') => { console.log(`${ok ? 'ok  ' : 'FAIL'} ${name}${detail ? `: ${detail}` : ''}`); if (!ok) process.exitCode = 1; };

try {
  const init = await rpc('initialize', { protocolVersion: '2025-06-18', capabilities: {}, clientInfo: { name: 'smoke', version: '0' } });
  check('initialize', init.serverInfo?.name === 'samplestead', `protocol ${init.protocolVersion}`);
  child.stdin.write(`${JSON.stringify({ jsonrpc: '2.0', method: 'notifications/initialized' })}\n`);
  const tools = (await rpc('tools/list', {})).tools;
  check('tools/list', ['lab_guide', 'run_sql', 'search_records', 'get_record', 'show_view', 'propose_change'].every((t) => tools.some((x) => x.name === t)), tools.map((t) => t.name).join(', '));
  const sv = tools.find((t) => t.name === 'show_view');
  check('show_view points at the view app', sv?._meta?.ui?.resourceUri === 'ui://samplestead/view.html');
  const guide = await rpc('tools/call', { name: 'lab_guide', arguments: {} });
  check('lab_guide', /Cell line/.test(guide.content[0].text) && /View catalog/.test(guide.content[0].text));
  const q = await rpc('tools/call', { name: 'run_sql', arguments: { sql: "SELECT count(*) AS n FROM sample WHERE name LIKE 'HEK293%'" } });
  check('run_sql', JSON.parse(q.content[0].text).rows[0][0] === 18, q.content[0].text.slice(0, 80));
  const bad = await rpc('tools/call', { name: 'run_sql', arguments: { sql: 'SELECT * FROM auth_user' } });
  check('run_sql refuses sign-in tables', bad.isError === true, bad.content[0].text.slice(0, 80));
  const wr = await rpc('tools/call', { name: 'run_sql', arguments: { sql: "DELETE FROM sample" } });
  check('run_sql refuses writes', wr.isError === true);
  const view = await rpc('tools/call', { name: 'show_view', arguments: { spec: { title: 'IC50', queries: [{ id: 'q', sql: 'SELECT compound, dose, value FROM result WHERE dose IS NOT NULL' }], blocks: [{ type: 'dose_response', query: 'q', dose: 'dose', response: 'value', group: 'compound' }] } } });
  check('show_view returns the filled view', view.structuredContent?.blocks?.[0]?.fits?.length === 3 && !view.isError);
  const broken = await rpc('tools/call', { name: 'show_view', arguments: { spec: { title: 'x', blocks: [{ type: 'table', query: 'nope' }] } } });
  check('show_view explains a bad spec', broken.isError === true, broken.content[0].text.slice(0, 90));
  const res = await rpc('resources/read', { uri: 'ui://samplestead/view.html' });
  check('view app resource', res.contents[0].mimeType.includes('mcp-app') && res.contents[0].text.length > 500_000, `${res.contents[0].mimeType}, ${Math.round(res.contents[0].text.length / 1000)} kB`);
  const prop = await rpc('tools/call', { name: 'propose_change', arguments: { kind: 'update_samples', summary: 'Mark CL-0004 depleted', payload: { updates: [{ code: 'CL-0004', status: 'depleted' }] } } });
  const after = await rpc('tools/call', { name: 'run_sql', arguments: { sql: "SELECT status FROM sample WHERE code = 'CL-0004'" } });
  check('propose_change saves nothing', !prop.isError && JSON.parse(after.content[0].text).rows[0][0] === 'available');
} catch (e) { check('run', false, e.message); }
child.kill();
fs.rmSync(dataDir, { recursive: true, force: true });
