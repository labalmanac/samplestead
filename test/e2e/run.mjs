// End-to-end check in a real browser: builds are served by the real server, a scripted model stands in for the LLM.
// Usage: npm run build && node test/e2e/run.mjs [screenshot-dir]
import { spawn } from 'node:child_process';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import puppeteer from 'puppeteer-core';
import { startFakeModel } from './fake-model.mjs';

const shots = path.resolve(process.argv[2] ?? 'e2e-shots');
fs.mkdirSync(shots, { recursive: true });
const dataDir = fs.mkdtempSync(path.join(os.tmpdir(), 'samplestead-e2e-'));
const PORT = 4611;
const base = `http://127.0.0.1:${PORT}`;
const chrome = process.env.CHROME_PATH ?? ['/usr/bin/google-chrome', '/usr/bin/chromium', '/usr/bin/chromium-browser'].find((p) => fs.existsSync(p));
if (!chrome) { console.error('No Chrome found. Set CHROME_PATH.'); process.exit(2); }

const fake = await startFakeModel();
const server = spawn(process.execPath, ['dist/server/cli.js', 'demo', '--data', dataDir, '--port', String(PORT)], {
  env: { ...process.env, SAMPLESTEAD_LLM_PROVIDER: 'openai_compatible', SAMPLESTEAD_LLM_BASE_URL: `http://127.0.0.1:${fake.port}/v1`, SAMPLESTEAD_LLM_MODEL: 'scripted-test-model', NODE_NO_WARNINGS: '1' }, stdio: 'pipe',
});
await new Promise((resolve, reject) => { server.stdout.on('data', (d) => { if (String(d).includes('is running')) resolve(); }); server.on('exit', () => reject(new Error('server exited'))); setTimeout(() => reject(new Error('server did not start')), 15000); });

const browser = await puppeteer.launch({ executablePath: chrome, headless: 'new', args: ['--no-sandbox', '--disable-gpu'] });
const page = await browser.newPage();
await page.setViewport({ width: 1360, height: 900 });
const problems = [];
page.on('console', (m) => { if (m.type() === 'error') problems.push(`console: ${m.text()} @ ${page.url().split('#')[1]} ${m.location()?.url ?? ''}`); });
page.on('pageerror', (e) => problems.push(`page error: ${e.message}`));
page.on('response', (r) => { if (r.status() >= 400 && r.status() !== 401) problems.push(`HTTP ${r.status()} ${r.url()}`); });

const results = [];
const only = process.env.E2E_ONLY ? new RegExp(process.env.E2E_ONLY) : null; // run a few steps while debugging
const step = async (name, fn) => {
  if (only && !/^sign in/.test(name) && !only.test(name)) return;
  try { await fn(); results.push(`ok   ${name}`); }
  catch (e) { results.push(`FAIL ${name}: ${e.message}`); await page.screenshot({ path: path.join(shots, `FAIL-${name.replace(/\W+/g, '-')}.png`) }).catch(() => {}); }
};
const shot = async (name, full = true) => {
  // grow the window to the page instead of stitching, so sticky parts sit where a person would see them
  if (full) { const h = await page.evaluate(() => document.documentElement.scrollHeight); await page.setViewport({ width: 1360, height: Math.min(Math.max(h, 900), 4000) }); await new Promise((r) => setTimeout(r, 400)); }
  await page.screenshot({ path: path.join(shots, `${name}.png`) });
  if (full) await page.setViewport({ width: 1360, height: 900 });
};
const text = () => page.evaluate(() => document.body.innerText);
const waitText = (t, timeout = 15000) => page.waitForFunction((x) => document.body.innerText.includes(x), { timeout }, t);
const nav = async (hash, expect) => { await page.goto(`${base}/#${hash}`); await page.evaluate((h) => { if (location.hash !== `#${h}`) location.hash = h; }, hash); if (expect) await waitText(expect); };
const clickText = async (sel, t) => { const ok = await page.evaluate((s, x) => { const all = [...document.querySelectorAll(s)]; const el = all.find((e) => e.textContent.trim() === x) ?? all.find((e) => e.textContent.trim().startsWith(x)); if (el) el.click(); return !!el; }, sel, t); if (!ok) throw new Error(`no ${sel} with text "${t}"`); };
const ask = async (q, expect, name) => {
  await nav('/ask', 'Ask about your lab');
  await page.type('.composer textarea', q);
  await page.keyboard.press('Enter');
  await waitText(expect, 30000);
  await page.waitForFunction(() => !document.querySelector('.msg-bot .spinner'), { timeout: 30000 });
  await new Promise((r) => setTimeout(r, 1800)); // charts draw after their code loads
  if (name) await shot(name);
};

await step('sign in to the demo lab', async () => {
  await page.goto(base);
  await page.waitForSelector('input[autocomplete=username]');
  await page.type('input[autocomplete=username]', 'demo');
  await page.type('input[type=password]', 'samplestead-demo');
  await page.keyboard.press('Enter');
  await waitText('What needs attention');
});
await step('ask: where are the HEK293 vials (box + table)', async () => {
  await ask('Where are the HEK293 vials, and which ones are still available?', 'All HEK293 vials are in Box 1', 'ask-box');
  if (!(await page.$('.slot.hl'))) throw new Error('no highlighted slots');
  if (!(await page.$('.msg-text a[href="#/samples/CL-0001"]'))) throw new Error('record link missing');
});
await step('ask: dose-response fit and plate map', async () => {
  await ask('Fit the dose-response curves from the latest viability screen', 'fitted by the app', 'ask-dose-response');
  if (!(await page.$('.chart-host svg'))) throw new Error('chart was not drawn');
  const t = await text();
  if (!/Staurosporine/.test(t) || !/fitted/.test(t)) throw new Error('fit table missing');
  if ((await page.$$('.well:not(.none)')).length !== 80) throw new Error('expected 80 filled wells');
});
await step('pin the view to a dashboard', async () => {
  await clickText('.view-head button', 'Pin');
  await waitText('Pin this view to a dashboard');
  await page.waitForFunction(() => [...document.querySelectorAll('.modal button')].some((b) => b.textContent.trim() === 'Lab overview')); // the list of dashboards loads after the dialog opens
  await clickText('.modal button', 'Lab overview');
  await waitText('Pinned.');
});
await step('ask: expiring reagents (stats + table)', async () => { await ask('Which reagents have expired or expire in the next 30 days?', 'earliest expiry first', 'ask-reagents'); if (!(await page.$('.tile .value'))) throw new Error('no tiles'); });
await step('ask: lineage (record + tree + timeline)', async () => { await ask('Show the lineage of CL-0008 and what it was used for', 'passage 15 vial', 'ask-lineage'); if (!(await page.$('.tree .node.focus'))) throw new Error('no lineage tree'); });
await step('ask: viability by passage (chart with error bars)', async () => { await ask('How has HEK293 viability changed with passage number?', 'mean viability', 'ask-chart'); if (!(await page.$('.chart-host svg'))) throw new Error('chart was not drawn'); });
await step('ask: activity (timeline + horizontal bars)', async () => { await ask('What happened in the lab in the last two weeks?', 'last two weeks', 'ask-activity'); });
await step('ask: a change becomes a proposal, and saves only on confirm', async () => {
  await ask('CL-0003 is used up, mark it depleted', 'Nothing is saved until you confirm', null);
  await waitText('Proposed change, waiting for you');
  await shot('ask-proposal');
  const before = await page.evaluate(() => fetch('/api/samples/code/CL-0003').then((r) => r.json()).then((s) => s.status));
  if (before !== 'available') throw new Error(`sample changed before confirmation: ${before}`);
  await clickText('.proposal button', 'Confirm and save');
  await waitText('Saved');
  const after = await page.evaluate(() => fetch('/api/samples/code/CL-0003').then((r) => r.json()).then((s) => s.status));
  if (after !== 'depleted') throw new Error(`status after confirm: ${after}`);
});
await step('dashboards run pinned views', async () => { await nav('/dashboards', 'At a glance'); await waitText('Samples by type'); await new Promise((r) => setTimeout(r, 2500)); await shot('dashboard'); if ((await page.$$('.view')).length < 5) throw new Error('expected 5 pinned views'); });
await step('samples list, filter, and new sample', async () => {
  await nav('/samples', 'CL-0001');
  await shot('samples', false);
  await clickText('button', 'New sample');
  await page.waitForSelector('.modal');
  const inputs = await page.$$('.modal .form-grid input');
  await inputs[0].type('anti-Tubulin test');
  await inputs[1].type('tubulin'); // Target is a required field of the Antibody type
  await clickText('.modal-foot button', 'Create sample');
  await waitText('anti-Tubulin test');
  await waitText('Lineage');
  await shot('sample-new', false);
});
await step('sample page: lineage, history, aliquot', async () => {
  await nav('/samples/CL-0001', 'Master stock');
  await clickText('.page-head button', 'Aliquot');
  await page.waitForSelector('.modal');
  await clickText('.modal-foot button', 'Create aliquots');
  await waitText('4 aliquots created');
  await clickText('.tabs button', 'History');
  await waitText('Maria Okafor');
  await shot('sample-detail');
});
await step('storage: box grid and move by clicking', async () => {
  await nav('/storage/4', 'Box 1 - HEK293');
  await page.waitForSelector('.slot.full');
  await page.click('.slot.full');
  await waitText('Click an empty slot to move it there');
  await shot('storage', false);
  await page.click('.slot.target');
  await waitText('moved to');
});
await step('inventory flags', async () => { await nav('/inventory', 'Needs attention'); const t = await text(); if (!/expired/.test(t) || !/low stock/.test(t)) throw new Error('flags missing'); await shot('inventory', false); });
await step('notebook: write, preview, save, lock', async () => {
  await nav('/notebook', 'Stock check, week 47');
  await nav('/notebook/new', 'New entry');
  await page.type('.form-grid input', 'E2E entry');
  await page.type('textarea', '## Observed\n\nUsed CL-0005 today. <script>window.__xss = 1</script> <img src=x onerror="window.__xss=1">');
  await clickText('.tabs button', 'Preview');
  await waitText('Observed');
  if (await page.evaluate(() => window.__xss)) throw new Error('script ran from notebook text');
  if (!(await page.$('.md a[href="#/samples/CL-0005"]'))) throw new Error('sample code was not linked');
  await clickText('.page-head button', 'Save');
  await waitText('Saved');
  await page.waitForFunction(() => /notebook\/\d+/.test(location.hash));
  await clickText('.page-head button', 'Lock');
  await waitText('locking it is your signature');
  await page.type('.modal input[type=password]', 'samplestead-demo');
  await shot('entry-sign', false);
  await clickText('.modal-foot button', 'Lock and sign');
  await waitText('Back to the notebook');
  await waitText('Author');
  await shot('entry-locked', false);
});
await step('protocol versions', async () => { await nav('/protocols/1', 'Thawing cryopreserved cells'); await waitText('Version 2'); await waitText('Approver'); await shot('protocol', false); });
await step('protocols: an admin approves a version by signing it', async () => {
  await nav('/protocols/3', 'has not been approved');
  await clickText('button', 'Approve version 1');
  await waitText('An approval cannot be withdrawn');
  await page.type('.modal input[type=password]', 'samplestead-demo');
  await clickText('.modal-foot button', 'Approve and sign');
  await waitText('Approver');
  if ((await text()).includes('has not been approved')) throw new Error('still shown as not approved');
  await shot('protocol-approved', false);
});
await step('result set page builds its own view', async () => { await nav('/results/2', 'Viability screen plate 1'); await waitText('Four-parameter logistic fit'); await new Promise((r) => setTimeout(r, 1500)); await shot('result'); });
await step('import wizard: samples from CSV', async () => {
  await nav('/import', 'Bring in a sample list');
  const csv = path.join(dataDir, 'primers.csv');
  fs.writeFileSync(csv, 'Name,Sequence,Tm,Ordered\nGAPDH-F,ACCACAGTCCATGCCATCAC,60.1,2026-01-12\nGAPDH-R,TCCACCACCCTGTTGCTGTA,60.4,2026-01-12\nACTB-F,CATGTACGTTGCTATCCAGGC,59.8,2026-02-03\n');
  await (await page.$('input[type=file]')).uploadFile(csv);
  await waitText('2. Which column is what?');
  await waitText('a new one is proposed');
  await clickText('button', 'Check the file');
  await waitText('3 of 3 rows are ready');
  await shot('import');
  await clickText('button', 'Import 3 samples');
  await waitText('3 samples imported');
});
await step('import wizard: plate reader grid', async () => {
  await nav('/import/results', 'Bring in measurements');
  const grid = path.join(dataDir, 'plate.csv');
  const rows = ['<>,1,2,3,4,5,6,7,8,9,10,11,12', ...'ABCDEFGH'.split('').map((r, i) => `${r},${Array.from({ length: 12 }, (_, c) => 1000 + i * 137 + c * 911).join(',')}`)];
  fs.writeFileSync(grid, rows.join('\n'));
  await (await page.$('input[type=file]')).uploadFile(grid);
  await waitText('Plate grid, 96 wells');
  await clickText('button', 'Check the file');
  await waitText('96 values are ready');
  await clickText('button', 'Import 96 values');
  await waitText('Plate map');
  if ((await page.$$('.well:not(.none)')).length !== 96) throw new Error('expected 96 wells');
  await shot('import-plate');
});
await step('sample types editor', async () => { await nav('/types', 'Cell line'); await clickText('button', 'New type'); await waitText('Code prefix'); await shot('types', false); await page.keyboard.press('Escape'); });
await step('history page and chain check', async () => { await nav('/audit', 'Verify the log'); await clickText('button', 'Verify the log'); await waitText('entries are intact'); await shot('history', false); });
await step('settings: model test, people, exports', async () => {
  await nav('/settings', 'Language model');
  await clickText('button', 'Test the connection');
  await waitText('answered in');
  await shot('settings', false);
  const r = await page.evaluate(async () => { const out = {}; for (const u of ['/api/export/all.json', '/api/export/all.eln', '/api/export/backup.db', '/api/export/samples.xlsx']) { const x = await fetch(u); out[u] = [x.status, (await x.arrayBuffer()).byteLength]; } return out; });
  for (const [u, [status, size]] of Object.entries(r)) if (status !== 200 || size < 500) throw new Error(`${u} gave ${status}, ${size} bytes`);
});
await step('labels with QR codes', async () => { await nav('/samples/labels?ids=1,2,3', 'Labels'); await page.waitForSelector('.qr-label svg'); await shot('labels', false); });
await step('global search', async () => { await nav('/samples', 'CL-0001'); await page.type('.side input[type=search]', 'staurosporine'); await page.waitForSelector('.search-pop a'); });
await step('dark mode renders', async () => { await page.emulateMediaFeatures([{ name: 'prefers-color-scheme', value: 'dark' }]); await nav('/dashboards', 'At a glance'); await new Promise((r) => setTimeout(r, 2500)); await shot('dashboard-dark'); await page.emulateMediaFeatures([{ name: 'prefers-color-scheme', value: 'light' }]); });
await step('narrow screen', async () => { await page.setViewport({ width: 420, height: 800 }); await nav('/samples', 'CL-0001'); await shot('samples-narrow', false); await page.setViewport({ width: 1360, height: 900 }); });
/* ───────── second round: daily lab work ───────── */
await step('today: what needs attention', async () => {
  await page.reload();
  await nav('/today', 'What needs attention');
  await waitText('Low on stock');
  const t = await text();
  for (const want of ['Expired', 'Lipofectamine 3000', 'On the order list', 'Recent activity', 'Waiting for a reviewer']) if (!t.includes(want)) throw new Error(`missing "${want}"`);
  await shot('today');
});
await step('scan: build a list, record a thaw, set status', async () => {
  await nav('/scan', 'Scan labels with');
  await page.evaluate(() => sessionStorage.clear());
  for (const code of ['CL-0002', 'cl-0003']) { await page.type('input[aria-label="Sample code"]', code); await page.keyboard.press('Enter'); await waitText(code.toUpperCase()); }
  await waitText('2 samples');
  await clickText('button', 'Record a thaw');
  await page.waitForSelector('.modal');
  await page.click('.modal-foot button.primary');
  await waitText('Thaw recorded');
  await clickText('button', 'Set status');
  await page.waitForSelector('.modal select');
  await page.select('.modal select', 'in_use');
  await page.click('.modal-foot button.primary');
  await waitText('Status changed');
  await page.waitForFunction(() => document.querySelectorAll('td .badge.in_use').length === 2);
  await shot('scan');
  await clickText('button', 'Set status');
  await page.waitForSelector('.modal select');
  await page.select('.modal select', 'available');
  await page.click('.modal-foot button.primary');
  await page.waitForFunction(() => document.querySelectorAll('td .badge.available').length === 2);
});
await step('sample: the use log shows the thaw', async () => {
  await nav('/samples/CL-0002', 'Freeze-thaw cycles');
  await clickText('.tabs button', 'Use log');
  await waitText('thaw');
  await clickText('button', 'Record use');
  await page.waitForSelector('.modal');
  await clickText('.modal .tabs button', 'Note');
  await page.type('.modal-body input', 'Checked the label, still readable');
  await page.click('.modal-foot button.primary');
  await waitText('Checked the label, still readable');
});
await step('inventory: use goes into the log, order more', async () => {
  await nav('/inventory', 'Reagents and consumables');
  await waitText('requested');
  await clickText('tbody button', 'Use');
  await page.waitForSelector('.modal input[type=number]');
  await page.click('.modal-foot button.primary');
  await waitText('left');
});
await step('orders: receive a delivery', async () => {
  await nav('/orders', 'What the lab needs to buy');
  await waitText('Cryovials');
  await shot('orders');
  const n = await page.$$eval('tbody tr', (r) => r.length);
  await page.evaluate(() => [...document.querySelectorAll('tbody tr')].find((r) => r.textContent.includes('Lipofectamine')).querySelector('button.primary').click());
  await page.waitForSelector('.modal input[type=date]');
  await page.type('.modal input[type=date]', '01012030');
  await page.click('.modal-foot button.primary');
  await waitText('Booked in as');
  await page.waitForFunction((k) => document.querySelectorAll('tbody tr').length === k - 1, {}, n);
});
await step('notebook: start from a template and paste an image', async () => {
  await nav('/notebook', 'Dated entries');
  await clickText('button', 'Templates');
  await waitText('Cell thaw record');
  await clickText('.modal a', 'Use');
  await page.waitForFunction(() => document.querySelector('textarea')?.value.includes('## Vial'));
  await page.evaluate(() => {
    const png = Uint8Array.from(atob('iVBORw0KGgoAAAANSUhEUgAAAAEAAAABCAYAAAAfFcSJAAAADUlEQVR42mNkYPhfDwAChwGA60e6kgAAAABJRU5ErkJggg=='), (c) => c.charCodeAt(0));
    const dt = new DataTransfer();
    dt.items.add(new File([png], 'image.png', { type: 'image/png' }));
    document.querySelector('textarea').dispatchEvent(new ClipboardEvent('paste', { clipboardData: dt, bubbles: true, cancelable: true }));
  });
  await page.waitForFunction(() => /notebook\/\d+/.test(location.hash));
  await page.waitForFunction(() => document.querySelector('textarea')?.value.includes('](/api/attachments/'));
  await clickText('.tabs button', 'Preview');
  await page.waitForFunction(() => { const i = document.querySelector('.md img'); return i && i.complete && i.naturalWidth > 0; });
});
await step('notebook: a second person signs a locked entry', async () => {
  await nav('/notebook/1', 'Not reviewed yet');
  await clickText('button', 'Sign as reviewed');
  await waitText('A review cannot be withdrawn');
  await page.type('.modal input[type=password]', 'samplestead-demo');
  await page.type('.modal input[maxlength]', 'Read and agreed');
  await clickText('.modal-foot button', 'Sign as reviewed');
  await waitText('Read and agreed');
  await waitText('Reviewer');
  await shot('entry-review');
});
await step('notebook: sign an attached file', async () => {
  await nav('/notebook', 'Dated entries');
  await clickText('td a', 'Cell thaw record');
  await page.waitForSelector('button[aria-label^="Sign pasted-"]');
  await page.click('button[aria-label^="Sign pasted-"]');
  await waitText('A signature cannot be withdrawn');
  await page.type('.modal input[type=password]', 'samplestead-demo');
  await page.select('.modal select', 'approval');
  await clickText('.modal-foot button', 'Sign');
  await waitText('File signed');
  await page.waitForFunction(() => [...document.querySelectorAll('.badge.plain')].some((b) => b.textContent === 'Approver'));
  await shot('file-signed', false);
});
await step('dashboards: write a view by hand and pin it', async () => {
  await nav('/dashboards', 'Lab overview');
  await page.waitForFunction(() => [...document.querySelectorAll('button')].some((b) => b.textContent.trim() === 'Write a view')); // the button comes with the dashboard, after the list
  await clickText('button', 'Write a view');
  await page.waitForSelector('.modal textarea');
  await clickText('.modal-foot button', 'Run');
  await page.waitForSelector('.modal .view .chart-host svg', { timeout: 20000 });
  await shot('view-editor', false);
  await clickText('.modal-foot button', 'Pin to this dashboard');
  await waitText('Pinned');
  await page.waitForFunction(() => !document.querySelector('.modal') && [...document.querySelectorAll('.view-head h2')].some((h) => h.textContent === 'Samples by status'));
});
await step('settings: back up now', async () => {
  await nav('/settings', 'Language model');
  await clickText('.tabs button', 'Export and backup');
  await waitText('Automatic backups');
  await clickText('button', 'Back up now');
  await waitText('Backup written');
  await page.waitForFunction(() => /lab-\d{4}-\d{2}-\d{2}-\d{6}\.db/.test(document.body.innerText));
});
await step('messages go away on their own', async () => { await new Promise((r) => setTimeout(r, 4500)); if (await page.$('.toast')) throw new Error('a message stayed on screen'); });


/* equipment, training, deviations, change control and instrument files */
// window.prompt asks for reasons and outcomes: answer with the text a step has queued
const answers = [];
page.on('dialog', (d) => { void (d.type() === 'prompt' ? d.accept(answers.shift() ?? 'Recorded by the browser test') : d.accept()); });
const signIn = async (action) => {
  await page.waitForSelector('.modal input[type=password]');
  await page.type('.modal input[type=password]', 'samplestead-demo');
  await clickText('.modal-foot button', action);
};
await step('today lists equipment that is due and the open actions', async () => {
  await nav('/today', 'Equipment due');
  await waitText('overdue since');
  await waitText('Your actions');
  await waitText('Changes waiting for a decision');
  await shot('today-quality');
});
await step('equipment: log a calibration and the due date moves on', async () => {
  await nav('/equipment', 'Pipette P200');
  await shot('equipment');
  await clickText('td a', 'Pipette P200');
  await waitText('Gravimetric calibration');
  if (!(await text()).includes('overdue since')) throw new Error('the overdue calibration is not flagged');
  await clickText('button', 'Log');
  await waitText('Add to the log');
  await page.type('.modal input[placeholder="A person or a service provider"]', 'Pipette service');
  await clickText('.modal-foot button', 'Add to the log');
  await waitText('Logged');
  await page.waitForFunction(() => !document.body.innerText.includes('overdue since'));
  if (!(await text()).includes('Pipette service')) throw new Error('the log does not show the work');
  await shot('equipment-detail');
});
await step('equipment: a status change asks for a reason', async () => {
  answers.push('Display flickers');
  await clickText('button', 'Take out of service');
  await waitText('This instrument is out of service');
  answers.push('Display replaced and checked');
  await clickText('button', 'Return to service');
  await page.waitForFunction(() => !document.body.innerText.includes('This instrument is out of service'));
});
await step('notebook: an instrument file becomes an attachment and a result set', async () => {
  const id = await page.evaluate(() => fetch('/api/entries', { method: 'POST', headers: { 'x-samplestead': '1', 'content-type': 'application/json' }, body: JSON.stringify({ title: 'Reader run from the browser test' }) }).then((r) => r.json()).then((e) => e.id));
  await nav(`/notebook/${id}`, 'Equipment used');
  await clickText('button', 'Add instrument file');
  await waitText('Add an instrument file');
  const file = path.join(dataDir, 'reader-export.csv');
  fs.writeFileSync(file, ['Instrument: CLARIOstar', 'Gain: 3600', '', 'Luminescence,,,,', ',1,2,3,4', 'A,1200,1180,1215,40', 'B,900,880,910,38', 'C,410,395,420,41'].join('\n'));
  await (await page.$('.modal input[type=file]')).uploadFile(file);
  await waitText('12 values');
  await waitText('Gain: 3600');
  await page.evaluate(() => { const sel = [...document.querySelectorAll('.modal select')][0]; const opt = [...sel.options].find((o) => o.textContent.includes('Plate reader')); sel.value = opt.value; sel.dispatchEvent(new Event('change', { bubbles: true })); });
  await shot('instrument-file', false);
  await clickText('.modal-foot button', 'Attach and read');
  await waitText('12 values read into');
  await waitText('reader-export.csv');
  await page.waitForFunction(() => [...document.querySelectorAll('.card')].some((c) => c.innerText.startsWith('Equipment used') && c.innerText.includes('Plate reader')));
  if (!(await text()).includes('Results')) throw new Error('the result set is not listed with the entry');
});
await step('training: an admin records training by signing', async () => {
  await nav('/training', 'Who is trained');
  await shot('training');
  await clickText('button', 'Record training');
  await waitText('Record and sign');
  await page.evaluate(() => {
    const pick = (sel, t) => { const opt = [...sel.options].find((o) => o.textContent.includes(t)); sel.value = opt.value; sel.dispatchEvent(new Event('change', { bubbles: true })); };
    const [person, protocol] = document.querySelectorAll('.modal select');
    pick(person, 'Maria Okafor'); pick(protocol, 'Passaging adherent cells');
  });
  await signIn('Record and sign');
  await waitText('Training recorded');
  await page.waitForFunction(() => [...document.querySelectorAll('tr')].some((r) => r.innerText.includes('Passaging adherent cells') && r.innerText.includes('trained')));
});
await step('deviations: actions are finished, then an admin closes by signing', async () => {
  await nav('/deviations', 'DEV-0001');
  await shot('deviations');
  await clickText('td a', 'Pipette P200 used after its calibration date');
  await waitText('Root cause');
  if (await page.evaluate(() => ![...document.querySelectorAll('button')].some((b) => b.textContent.trim() === 'Close and sign'))) throw new Error('an admin has no way to close');
  await page.evaluate(() => { const t = document.querySelectorAll('.main textarea')[1]; t.focus(); });
  await page.keyboard.type('Nobody looked at the due dates. The pipette had no label.');
  await clickText('button', 'Save');
  await waitText('Saved');
  await waitText('2 actions are still open');
  for (const outcome of ['Calibrated, within tolerance. Dilutions stand.', 'Agreed at the Monday meeting.']) {
    answers.push(outcome);
    await clickText('button', 'Finish');
    await waitText(outcome);
  }
  await shot('deviation-detail');
  await clickText('button', 'Close and sign');
  await signIn('Close and sign');
  await waitText('Closed and signed');
  await page.waitForFunction(() => !document.querySelector('.main textarea'));
  if (!(await text()).includes('Approver')) throw new Error('the closing signature is not shown');
});
await step('change control: approving a change writes the new protocol version', async () => {
  await nav('/changes', 'CHG-0001');
  await clickText('td a', 'Count cells before seeding');
  await waitText('Why');
  await shot('change-request');
  await clickText('button', 'Approve and sign');
  await signIn('Approve and sign');
  await waitText('Approved. The new version is written');
  await waitText('Written as');
  await nav('/protocols', 'Thawing cryopreserved cells');
  await clickText('.loc-tree a', 'Thawing cryopreserved cells');
  await waitText('CHG-0001: Count cells before seeding');
  await waitText('trypan blue');
});
await step('settings: the three rules are offered to an admin', async () => {
  await nav('/settings', 'Language model');
  await clickText('.tabs button', 'People');
  await waitText('A protocol changes only through a change request');
  await waitText('current training on it');
  await waitText('calibration is not overdue');
});

await step('signed-out requests are refused', async () => {
  await page.evaluate(() => fetch('/api/logout', { method: 'POST', headers: { 'x-samplestead': '1', 'content-type': 'application/json' }, body: '{}' }));
  const s = await page.evaluate(() => fetch('/api/samples').then((r) => r.status));
  if (s !== 401) throw new Error(`expected 401, got ${s}`);
});

await browser.close();
server.kill();
fake.server.close();
fs.rmSync(dataDir, { recursive: true, force: true });
console.log(results.join('\n'));
// The sanitiser parses notebook HTML in an inert document. Chrome still logs that it would have blocked the
// inline handler in the test payload. Nothing runs (the step above asserts that), so the message is expected.
const real = problems.filter((p) => !/401 \(Unauthorized\)|favicon|Executing inline event handler/.test(p));
if (real.length) console.log(`\nBrowser problems:\n${[...new Set(real)].join('\n')}`);
const failed = results.filter((r) => r.startsWith('FAIL')).length;
console.log(`\n${results.length - failed} of ${results.length} steps passed. Screenshots in ${shots}`);
process.exit(failed || real.length ? 1 : 0);
