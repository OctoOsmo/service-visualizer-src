// Screenshots of a service diagram for review: every zoom level and every flow.
//   MODELS_DIR=<dir with .c4 files> node scripts/snapshot.mjs <service> [outDir]
//   ONLY=overview,components,details,flows,<flowId> limits the images (default: all).
// Starts its own viewer server on a free port and drives a headless Chrome (puppeteer-core; set CHROME to override).
// Exits 1 if the model does not build or the page logs errors.
import { spawn } from 'child_process';
import fs from 'fs';
import net from 'net';
import path from 'path';
import { fileURLToPath } from 'url';
import puppeteer from 'puppeteer-core';

const root = path.join(path.dirname(fileURLToPath(import.meta.url)), '..');
const [service, outArg] = process.argv.slice(2);
if (!service) {
  console.error('usage: MODELS_DIR=<dir> node scripts/snapshot.mjs <service> [outDir]');
  process.exit(2);
}
const out = path.resolve(outArg || path.join('snapshots', service));
const only = process.env.ONLY && process.env.ONLY.split(',').map(t => t.trim()).filter(Boolean);
const PREFIX = { overview: '1-overview', components: '2-components', details: '3-details', flows: 'flow' };
const want = name => !only || only.some(t => {
  const p = PREFIX[t] || `flow-${t}`;
  return name === p || name.startsWith(`${p}-`);
});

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

const port = await new Promise(res => {
  const s = net.createServer().listen(0, '127.0.0.1', () => {
    const { port: free } = s.address();
    s.close(() => res(free));
  });
});
const server = spawn(process.execPath, [path.join(root, 'serve.js')], { env: { ...process.env, PORT: String(port) }, stdio: ['ignore', 'pipe', 'inherit'] });
await new Promise((res, rej) => {
  server.stdout.once('data', res);
  server.once('exit', code => rej(new Error(`server exited (${code})`)));
});

const base = `http://127.0.0.1:${port}`;
const sleep = ms => new Promise(r => setTimeout(r, ms));
let browser;
let failed = false;
try {
  const res = await fetch(`${base}/models/${encodeURIComponent(service)}.json`);
  if (!res.ok) throw new Error(`model does not build (${res.status}):\n${await res.text()}`);
  const model = await res.json();

  fs.mkdirSync(out, { recursive: true });
  browser = await puppeteer.launch({ executablePath: chrome, args: ['--window-size=1600,1000'] });
  const page = await browser.newPage();
  await page.setViewport({ width: 1600, height: 1000 });
  const errors = [];
  page.on('console', m => m.type() === 'error' && errors.push(m.text()));
  page.on('pageerror', e => errors.push(e.message));
  await page.goto(`${base}/?model=${encodeURIComponent(service)}&debug`, { waitUntil: 'networkidle0' });
  await page.waitForFunction('window.__viz', { timeout: 15000 });
  await sleep(800);

  const files = [];
  const shot = async (name, wait = 1300) => {
    await sleep(wait);
    const file = path.join(out, `${name}.png`);
    await page.screenshot({ path: file });
    files.push(file);
  };
  for (const [level, name] of [[1, '1-overview'], [2, '2-components']]) {
    if (!want(name)) continue;
    await page.evaluate(l => window.__viz.flyToLevel(l), level);
    await shot(name);
  }
  // Each flow twice: from the overview (it fits the whole path, neighbours included) and at the components zoom.
  for (const flow of model.flows) {
    for (const [level, suffix] of [[1, '-overview'], [2, '']]) {
      if (!want(`flow-${flow.id}${suffix}`)) continue;
      await page.evaluate(l => window.__viz.flyToLevel(l), level);
      await sleep(900);
      await page.evaluate(id => window.__viz.setFlow(id), flow.id);
      await shot(`flow-${flow.id}${suffix}`);
      await page.evaluate(id => window.__viz.setFlow(id), flow.id);
    }
  }
  // Details: the service box at the details zoom, cut into overlapping tiles without the chrome, so every card is legible.
  // visibility, not display: the zoom presets are measured from the chrome.
  if (want('3-details-r1c1')) {
    const k3 = await page.evaluate(() => window.__viz.presets()[3]);
    await page.addStyleTag({ content: '.bar, .legend, .corner, .panel { visibility: hidden !important; }' });
    const tiles = await page.evaluate(k => {
      const { box } = window.__viz;
      const w = innerWidth / k, h = innerHeight / k, pad = 30;
      const step = (len, size) => Math.max(1, Math.ceil((len + 2 * pad - size) / (size * 0.9)) + 1);
      const cols = step(box.x2 - box.x, w), rows = step(box.y2 - box.y, h);
      const at = (lo, len, size, i, n) => (n === 1 ? lo + len / 2 - size / 2 : lo - pad + ((len + 2 * pad - size) * i) / (n - 1));
      const out = [];
      for (let r = 0; r < rows; r++) for (let c = 0; c < cols; c++) out.push({ r, c, k, x: at(box.x, box.x2 - box.x, w, c, cols), y: at(box.y, box.y2 - box.y, h, r, rows) });
      return out;
    }, k3);
    for (const t of tiles) {
      await page.evaluate(({ x, y, k }) => window.__viz.setView(-x * k, -y * k, k), t);
      await shot(`3-details-r${t.r + 1}c${t.c + 1}`, 300);
    }
  }

  console.log(`${model.nodes.filter(n => n.parent).length} components, ${model.nodes.filter(n => !n.parent).length} neighbours, ` +
    `${model.links.length} links, ${model.flows.length} flows`);
  console.log(files.join('\n'));
  if (errors.length) {
    failed = true;
    console.error(`page errors:\n${errors.join('\n')}`);
  }
} catch (err) {
  failed = true;
  console.error(err.message);
} finally {
  await browser?.close();
  server.kill();
}
process.exit(failed ? 1 : 0);
