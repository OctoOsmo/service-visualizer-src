// Smoke test of the Flow Trace page (reactflow-spike/trace.html), the one the IntelliJ plugin shows: builds it, opens it in
// a headless Chrome with the traces in scripts/trace-smoke/ (and the demo, and none), and checks what has broken before:
// errors on the page (a blank tab), a flow pressed against the edges, names cut off, the caret's method not marked.
// Usage: node scripts/trace-smoke.mjs   (set CHROME=/path/to/chrome if it is not found; exit code 1 on a failure)
import { execFileSync } from 'node:child_process';
import fs from 'node:fs';
import http from 'node:http';
import os from 'node:os';
import path from 'node:path';
import { fileURLToPath } from 'node:url';
import puppeteer from 'puppeteer-core';

const root = path.join(path.dirname(fileURLToPath(import.meta.url)), '..');
const fixtures = path.join(root, 'scripts/trace-smoke');
const chrome = [
  process.env.CHROME,
  '/Applications/Google Chrome.app/Contents/MacOS/Google Chrome',
  '/Applications/Chromium.app/Contents/MacOS/Chromium',
  '/usr/bin/google-chrome',
  '/usr/bin/chromium',
  '/usr/bin/chromium-browser',
].find(p => p && fs.existsSync(p));
if (!chrome) {
  console.error('Chrome not found; set CHROME=/path/to/chrome');
  process.exit(2);
}

const out = fs.mkdtempSync(path.join(os.tmpdir(), 'trace-smoke-'));
execFileSync(path.join(root, 'reactflow-spike/node_modules/.bin/vite'), ['build', '--base', './', '--outDir', out, '--emptyOutDir', '--logLevel', 'error'], {
  cwd: path.join(root, 'reactflow-spike'), stdio: 'inherit', env: { ...process.env, VITE_CONFIG_NATIVE_IGNORE_WARNING: '1' },
});

const types = { '.html': 'text/html', '.js': 'text/javascript', '.css': 'text/css' };
const server = http.createServer((q, r) => {
  const f = path.join(out, decodeURIComponent(q.url.split('?')[0]));
  if (!f.startsWith(out) || !fs.existsSync(f) || fs.statSync(f).isDirectory()) { r.writeHead(404); return r.end(); }
  r.writeHead(200, { 'content-type': types[path.extname(f)] || 'application/octet-stream' });
  fs.createReadStream(f).pipe(r);
}).listen(0, '127.0.0.1');
await new Promise(r => server.once('listening', r));
const base = `http://127.0.0.1:${server.address().port}/trace.html`;

// GitHub's Ubuntu runners do not let Chrome make its sandbox.
const browser = await puppeteer.launch({ executablePath: chrome, headless: true, args: process.env.CI ? ['--no-sandbox'] : [] });
const failures = [];
const check = (name, ok, what) => { if (!ok) failures.push(`${name}: ${what}`); };

/** Opens the page as the plugin does (?ide=1, then svTrace(trace)); [trace] null: the page as it opens, nothing traced. */
async function open(name, trace, query = 'ide=1') {
  const page = await browser.newPage();
  await page.setViewport({ width: 1600, height: 640 });
  const errors = [];
  page.on('pageerror', e => errors.push(String(e)));
  // A missing file shows as "Failed to load resource" without its name: the responses say which (the favicon does not count).
  page.on('console', m => m.type() === 'error' && !m.text().startsWith('Failed to load resource') && errors.push(m.text()));
  page.on('response', r => r.status() >= 400 && !r.url().endsWith('/favicon.ico') && errors.push(`${r.status()} ${r.url()}`));
  await page.goto(`${base}?${query}`, { waitUntil: 'networkidle0' });
  if (trace) await page.evaluate(t => window.svTrace(t), trace);
  await new Promise(r => setTimeout(r, 1200));
  check(name, errors.length === 0, `errors on the page: ${errors.join(' | ')}`);
  return page;
}

/** The flow is drawn: a box for each class and place, inside the canvas, with a margin; names whole. */
async function drawn(name, page, trace) {
  const r = await page.evaluate(() => {
    const canvas = document.querySelector('.react-flow')?.getBoundingClientRect();
    const boxes = [...document.querySelectorAll('.react-flow__node')].filter(n => n.dataset.id !== 'frame').map(n => {
      const b = n.getBoundingClientRect();
      return { id: n.dataset.id, left: b.left, right: b.right, top: b.top, bottom: b.bottom };
    });
    // Text cut off by its box (an ellipsis): wider than shown.
    const cut = [...document.querySelectorAll('.trigger .name, .card .tag, .card .name, .ext .name')]
      .filter(e => e.scrollWidth > e.clientWidth + 1).map(e => e.textContent);
    return { canvas: canvas && { left: canvas.left, right: canvas.right, top: canvas.top, bottom: canvas.bottom }, boxes, cut };
  });
  if (trace) check(name, r.boxes.length === trace.nodes.length + 1, `${r.boxes.length} boxes for ${trace.nodes.length} nodes and the trigger`);
  check(name, !!r.canvas && r.boxes.length > 0, 'nothing drawn');
  if (!r.canvas) return;
  const margin = 20;
  const edge = r.boxes.filter(b => b.left < r.canvas.left + margin || b.right > r.canvas.right - margin
    || b.top < r.canvas.top + margin || b.bottom > r.canvas.bottom - margin);
  check(name, edge.length === 0, `pressed against the edge: ${edge.map(b => b.id).join(', ')}`);
  check(name, r.cut.length === 0, `names cut off: ${r.cut.join(', ')}`);
}

const fixture = f => JSON.parse(fs.readFileSync(path.join(fixtures, f), 'utf8'));

try {
  // Nothing traced yet: the page says what to do.
  let page = await open('empty', null);
  check('empty', (await page.evaluate(() => document.body.innerText)).includes('Trace from Caret'), 'no help text');

  page = await open('demo', null, 'demo=1');
  await drawn('demo', page);

  const two = fixture('two-repositories.json');
  page = await open('two-repositories', two);
  await drawn('two-repositories', page, two);

  // From the caret: its step picked, marked, and its method marked in its class.
  const caret = fixture('caret.json');
  page = await open('caret', caret);
  await drawn('caret', page, caret);
  const marks = await page.evaluate(() => ({
    here: document.querySelectorAll('.step .here').length,
    dot: document.querySelectorAll('.here-dot').length,
    picked: document.querySelector('.step.on .n')?.textContent,
    note: document.body.innerText.includes('+2 more implementations not shown'),
    truncated: document.body.innerText.toLowerCase().includes('stopped early'),
  }));
  check('caret', marks.here === 1 && marks.dot === 1, `you-are-here marks: ${JSON.stringify(marks)}`);
  check('caret', marks.picked === String(caret.focus.steps[0]), `step picked: ${marks.picked}`);
  check('caret', marks.note && marks.truncated, 'the note on implementations left out, or "stopped early", is missing');

  page = await open('error', fixture('error.json'));
  check('error', (await page.evaluate(() => document.body.innerText)).includes('Could not trace this flow'), 'no error shown');

  page = await open('gone', fixture('gone.json'));
  check('gone', (await page.evaluate(() => document.body.innerText)).includes('is gone'), 'no "gone" shown');
} finally {
  await browser.close();
  server.close();
  fs.rmSync(out, { recursive: true, force: true });
}

if (failures.length) {
  console.error(`Flow Trace page: ${failures.length} failed\n  ${failures.join('\n  ')}`);
  process.exit(1);
}
console.log('Flow Trace page: all checks passed');
