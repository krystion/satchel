// End-to-end run in a phone-sized browser: save the library, download a model,
// switch the network off, reload, then ask questions and record what happened.
// usage: node tests/e2e.mjs <chromium|webkit> <light|full|none> [questionCount]
import fs from 'node:fs';
import http from 'node:http';
import path from 'node:path';
import { chromium, webkit, devices } from 'playwright';

const [, , browserName = 'chromium', modelId = 'light', count = '8'] = process.argv;
const ROOT = path.resolve(process.env.SITE || '_site');
const OUT = path.resolve('proof');
fs.mkdirSync(OUT, { recursive: true });
const tag = `${browserName}-${modelId}`;

const QUESTIONS = [
  'Difference between heat exhaustion and heat stroke',
  'How long should water boil to be safe to drink, and does altitude change that?',
  'How did the printing press change Europe?',
  'Compare the Roman Republic and the Roman Empire',
  'What should I know before travelling around Japan by train?',
  'How do I ask for water in Spanish?',
  'Why do vaccines need booster doses?',
  'What causes the seasons on Earth?',
  'How does a snake bite get treated, and what should you not do?',
  'Why did the Bronze Age end?',
].slice(0, Number(count));

const TYPES = { '.html': 'text/html', '.js': 'text/javascript', '.mjs': 'text/javascript', '.css': 'text/css', '.json': 'application/json',
  '.wasm': 'application/wasm', '.png': 'image/png', '.webmanifest': 'application/manifest+json', '.bin': 'application/octet-stream' };
const server = http.createServer((req, res) => {
  let p = decodeURIComponent(new URL(req.url, 'http://x').pathname);
  if (p.endsWith('/')) p += 'index.html';
  const f = path.join(ROOT, p);
  if (!f.startsWith(ROOT) || !fs.existsSync(f) || fs.statSync(f).isDirectory()) { res.writeHead(404); res.end(); return; }
  res.writeHead(200, { 'content-type': TYPES[path.extname(f)] || 'application/octet-stream', 'content-length': fs.statSync(f).size });
  fs.createReadStream(f).pipe(res);
});
await new Promise((r) => server.listen(8123, r));
const BASE = 'http://localhost:8123/';

const log = { browser: browserName, model: modelId, started: new Date().toISOString(), steps: [], answers: [] };
const step = (name, data = {}) => { const s = { name, t: new Date().toISOString(), ...data }; log.steps.push(s); console.log(name, JSON.stringify(data)); };

const type = browserName === 'webkit' ? webkit : chromium;
const device = { ...devices['iPhone 15'] };
if (browserName === 'chromium') delete device.defaultBrowserType;
// A profile on disk, like an installed app. Private contexts keep storage in
// memory and refuse files the size of a model.
const profile = fs.mkdtempSync(path.join(process.env.RUNNER_TEMP || '/tmp', `satchel-${tag}-`));
const context = await type.launchPersistentContext(profile, {
  ...device, serviceWorkers: 'allow', args: browserName === 'chromium' ? ['--enable-features=SharedArrayBuffer'] : [],
});
const browser = { close: () => context.close() };
const page = context.pages()[0] || await context.newPage();
const consoleErrors = [];
page.on('console', (m) => { if (m.type() === 'error') consoleErrors.push(m.text().slice(0, 300)); });
page.on('pageerror', (e) => consoleErrors.push(String(e).slice(0, 300)));

try {
  await page.goto(BASE + '#setup');
  await page.waitForFunction(() => navigator.serviceWorker && navigator.serviceWorker.controller, null, { timeout: 60000 });
  await page.waitForTimeout(1500);
  await page.reload();
  await page.waitForFunction(() => window.satchel, null, { timeout: 60000 });
  step('opened', await page.evaluate(() => ({ isolated: self.crossOriginIsolated, ua: navigator.userAgent, gpu: 'gpu' in navigator, cores: navigator.hardwareConcurrency })));

  let t0 = Date.now();
  await page.evaluate(() => window.satchel.saveLibrary());
  step('library saved', { seconds: (Date.now() - t0) / 1000, text: await page.textContent('#lib-progress') });

  if (modelId !== 'none') {
    t0 = Date.now();
    await page.evaluate((id) => window.satchel.downloadModel(id), modelId);
    step('model downloaded', { seconds: (Date.now() - t0) / 1000, text: await page.textContent('#model-progress'), state: await page.evaluate(() => window.satchel.state().cached) });
    await page.evaluate((id) => { localStorage.setItem('satchel.model', JSON.stringify(id)); }, modelId);
  }
  await page.evaluate(() => window.satchel.refreshSetup());
  await page.screenshot({ path: path.join(OUT, `${tag}-setup.png`) });

  // Network off from here on. Every request must be answered from storage.
  await context.setOffline(true);
  const external = [];
  const failed = [];
  page.on('request', (r) => { if (!r.url().startsWith(BASE) && !r.url().startsWith('blob:') && !r.url().startsWith('data:')) external.push(r.url()); });
  page.on('requestfailed', (r) => failed.push(r.url()));
  server.close();
  step('network off and local server stopped');
  await page.reload();
  await page.waitForFunction(() => window.satchel, null, { timeout: 60000 });
  step('reopened offline', await page.evaluate(() => ({ online: navigator.onLine, isolated: self.crossOriginIsolated, state: document.querySelector('#state').textContent })));

  for (const [i, q] of QUESTIONS.entries()) {
    const t = Date.now();
    await page.evaluate((q) => { document.querySelector('#q').value = q; return window.satchel.ask(q); }, q);
    await page.waitForFunction(() => !/Searching|Writing/.test(document.querySelector('#answer-kind').textContent), null, { timeout: 900000 });
    const a = await page.evaluate(() => ({
      kind: document.querySelector('#answer-kind').textContent,
      text: window.satchel.state().current.text,
      run: document.querySelector('#answer-run').textContent,
      sources: window.satchel.state().current.hits.map((h) => `${h.title}${h.section ? ' / ' + h.section : ''}`),
    }));
    a.question = q;
    a.wallSeconds = (Date.now() - t) / 1000;
    log.answers.push(a);
    console.log(`Q${i + 1}`, q, '->', a.kind, a.run);
    if (i === 0 || i === 3) await page.screenshot({ path: path.join(OUT, `${tag}-answer-${i + 1}.png`), fullPage: false });
  }
  await page.click('#answer-sources li:first-child button');
  await page.waitForSelector('#reader h2');
  await page.screenshot({ path: path.join(OUT, `${tag}-reader.png`) });
  step('offline session done', { externalRequests: external.length, failedRequests: failed.length, failed: failed.slice(0, 10), external: external.slice(0, 10) });
} catch (e) {
  step('error', { message: String(e && e.stack || e).slice(0, 2000) });
  await page.screenshot({ path: path.join(OUT, `${tag}-error.png`) }).catch(() => {});
  process.exitCode = 1;
} finally {
  log.consoleErrors = consoleErrors.slice(0, 30);
  log.finished = new Date().toISOString();
  fs.writeFileSync(path.join(OUT, `run-${tag}.json`), JSON.stringify(log, null, 1));
  await browser.close();
  server.close();
}
