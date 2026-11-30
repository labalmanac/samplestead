// The demo lab with no language model, in a real browser: Ask replays recorded answers.
// Usage: npm run build && node test/e2e/demo-replay.mjs [screenshot-dir]
import { spawn } from 'node:child_process';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import puppeteer from 'puppeteer-core';

const shots = path.resolve(process.argv[2] ?? 'e2e-shots');
fs.mkdirSync(shots, { recursive: true });
const dataDir = fs.mkdtempSync(path.join(os.tmpdir(), 'samplestead-replay-e2e-'));
const PORT = 4612;
const base = `http://127.0.0.1:${PORT}`;
const chrome = process.env.CHROME_PATH ?? ['/usr/bin/google-chrome', '/usr/bin/chromium', '/usr/bin/chromium-browser'].find((p) => fs.existsSync(p));
if (!chrome) { console.error('No Chrome found. Set CHROME_PATH.'); process.exit(2); }

// no model: every variable that could connect one is taken out of the server's environment
const env = Object.fromEntries(Object.entries(process.env).filter(([k]) => !k.startsWith('SAMPLESTEAD_LLM_') && !k.startsWith('ANTHROPIC_')));
const server = spawn(process.execPath, ['dist/server/cli.js', 'demo', '--data', dataDir, '--port', String(PORT)], { env: { ...env, NODE_NO_WARNINGS: '1' }, stdio: 'pipe' });
let log = '';
await new Promise((resolve, reject) => {
  server.stdout.on('data', (d) => { log += String(d); if (log.includes('recorded answers')) resolve(); });
  server.on('exit', () => reject(new Error('server exited')));
  setTimeout(() => (log.includes('is running') ? resolve() : reject(new Error('server did not start'))), 8000);
});

const browser = await puppeteer.launch({ executablePath: chrome, headless: 'new', args: ['--no-sandbox', '--disable-gpu'] });
const page = await browser.newPage();
await page.setViewport({ width: 1360, height: 900 });
const problems = [];
page.on('console', (m) => { if (m.type() === 'error') problems.push(`console: ${m.text()}`); });
page.on('pageerror', (e) => problems.push(`page error: ${e.message}`));
page.on('response', (r) => { if (r.status() >= 400 && r.status() !== 401) problems.push(`HTTP ${r.status()} ${r.url()}`); });

const results = [];
const step = async (name, fn) => {
  try { await fn(); results.push(`ok   ${name}`); }
  catch (e) { results.push(`FAIL ${name}: ${e.message}`); await page.screenshot({ path: path.join(shots, `FAIL-replay-${name.replace(/\W+/g, '-')}.png`) }).catch(() => {}); }
};
const text = () => page.evaluate(() => document.body.innerText);
const waitText = (t, timeout = 20000) => page.waitForFunction((x) => document.body.innerText.includes(x), { timeout }, t);
const settle = async () => { await page.waitForFunction(() => !document.querySelector('.msg-bot .spinner'), { timeout: 30000 }); await new Promise((r) => setTimeout(r, 1800)); };
const shot = async (name) => {
  const h = await page.evaluate(() => document.documentElement.scrollHeight);
  await page.setViewport({ width: 1360, height: Math.min(Math.max(h, 900), 4000) });
  await new Promise((r) => setTimeout(r, 400));
  await page.screenshot({ path: path.join(shots, `${name}.png`) });
  await page.setViewport({ width: 1360, height: 900 });
};
const open = async () => { await page.goto(`${base}/#/today`); await page.goto(`${base}/#/ask`); await waitText('Demo mode.'); };
const chip = async (starts) => {
  const ok = await page.evaluate((x) => { const el = [...document.querySelectorAll('.chips .chip')].find((e) => e.textContent.trim().startsWith(x)); if (el) el.click(); return !!el; }, starts);
  if (!ok) throw new Error(`no recorded question starting "${starts}"`);
};
const type = async (q) => { await page.type('.composer textarea', q); await page.keyboard.press('Enter'); };

await step('the server says it replays recorded answers', async () => { if (!/Ask replays \d+ recorded answers/.test(log)) throw new Error(log); });
await step('sign in to the demo lab', async () => {
  await page.goto(base);
  await page.waitForSelector('input[autocomplete="username"]');
  await page.type('input[autocomplete="username"]', 'demo');
  await page.type('input[type="password"]', 'samplestead-demo');
  await page.keyboard.press('Enter');
  await waitText('What needs attention');
});
await step('ask page explains demo mode and offers the recorded questions', async () => {
  await open();
  const chips = await page.$$eval('.chips .chip', (els) => els.map((e) => e.textContent.trim()));
  if (chips.length < 7) throw new Error(`only ${chips.length} recorded questions offered`);
  if (await page.$eval('.composer textarea', (e) => e.disabled)) throw new Error('the question box is disabled');
  await shot('replay-ask');
});
await step('replay: box map of the HEK293 vials', async () => {
  await chip('Where are the HEK293 vials');
  await waitText('All HEK293 vials are in Box 1');
  await settle();
  if (!(await page.$('.msg-bot .gridbox'))) throw new Error('the box map was not drawn');
  await shot('replay-box');
});
await step('replay: dose-response fit computed by the app', async () => {
  await open();
  await chip('Fit the dose-response curves');
  await waitText('one four-parameter fit per compound');
  await settle();
  const body = await text();
  for (const c of ['Staurosporine', 'Doxorubicin', 'SW-117', 'IC50']) if (!body.includes(c)) throw new Error(`"${c}" is missing from the fit`);
  if (!(await page.$('.chart-host svg'))) throw new Error('the curve chart was not drawn');
  await shot('replay-dose-response');
});
await step('replay: lineage three levels deep', async () => {
  await open();
  await chip('Show the lineage of CL-0008');
  await waitText('passage 15 vial');
  await settle();
  if (!(await text()).includes('GFP-HEK293 stable pool')) throw new Error('the derived pool is missing from the tree');
  await shot('replay-lineage');
});
await step('replay: a typed, reworded question files a proposal that waits', async () => {
  await open();
  await type('mark CL-0003 as depleted');
  await waitText('Proposed change, waiting for you');
  await settle();
  const status = await page.evaluate(async () => (await (await fetch('/api/samples/code/CL-0003')).json()).status);
  if (status !== 'available') throw new Error(`CL-0003 became ${status} without a confirmation`);
  await shot('replay-proposal');
});
await step('replay: an unknown question gets no invented answer', async () => {
  await open();
  await type('Which zebrafish samples do we have?');
  await waitText('there is none for that question');
  await settle();
  if (await page.$('.msg-bot .view')) throw new Error('a view was shown for a question with no recording');
});

await browser.close();
server.kill();
console.log(results.join('\n'));
if (problems.length) console.log(`\nProblems seen in the browser:\n${problems.join('\n')}`);
const failed = results.filter((r) => r.startsWith('FAIL')).length + problems.length;
console.log(failed ? `\n${failed} problem(s)` : `\nAll ${results.length} steps passed with no console errors.`);
process.exit(failed ? 1 : 0);
