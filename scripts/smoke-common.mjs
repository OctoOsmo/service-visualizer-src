// What the smoke tests of the viewer's pages share (scripts/map-smoke.mjs, scripts/trace-smoke.mjs): build the pages,
// serve a folder, open a headless Chrome, collect the page's errors and the checks that failed.
import { execFileSync } from 'node:child_process';
import fs from 'node:fs';
import http from 'node:http';
import os from 'node:os';
import path from 'node:path';
import { fileURLToPath } from 'node:url';
import puppeteer from 'puppeteer-core';

export const root = path.join(path.dirname(fileURLToPath(import.meta.url)), '..');

export function findChrome() {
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
  return chrome;
}

/** Builds reactflow-spike (both pages) into a new temporary folder; [env] for the build. */
export function buildPages(env = {}) {
  const out = fs.mkdtempSync(path.join(os.tmpdir(), 'viewer-smoke-'));
  execFileSync(path.join(root, 'reactflow-spike/node_modules/.bin/vite'), ['build', '--base', './', '--outDir', out, '--emptyOutDir', '--logLevel', 'error'], {
    cwd: path.join(root, 'reactflow-spike'), stdio: 'inherit', env: { ...process.env, VITE_CONFIG_NATIVE_IGNORE_WARNING: '1', ...env },
  });
  return out;
}

/** Serves [dir] on a free port of 127.0.0.1, folders as their index.html; nothing outside it. */
export async function serve(dir) {
  const types = { '.html': 'text/html', '.js': 'text/javascript', '.css': 'text/css', '.json': 'application/json' };
  const server = http.createServer((q, r) => {
    let f = path.join(dir, decodeURIComponent(q.url.split('?')[0]));
    // A folder is its index.html, as on GitHub Pages.
    if (f.startsWith(dir) && fs.existsSync(f) && fs.statSync(f).isDirectory()) f = path.join(f, 'index.html');
    if (!f.startsWith(dir) || !fs.existsSync(f) || fs.statSync(f).isDirectory()) { r.writeHead(404); return r.end(); }
    r.writeHead(200, { 'content-type': types[path.extname(f)] || 'application/octet-stream' });
    fs.createReadStream(f).pipe(r);
  }).listen(0, '127.0.0.1');
  await new Promise(r => server.once('listening', r));
  return { server, base: `http://127.0.0.1:${server.address().port}` };
}

/** A headless Chrome; GitHub's Ubuntu runners do not let it make its sandbox. */
export const launch = () => puppeteer.launch({ executablePath: findChrome(), headless: true, args: process.env.CI ? ['--no-sandbox'] : [] });

export const sleep = ms => new Promise(r => setTimeout(r, ms));

/** The checks that failed; [report] prints them and sets the exit code. */
export function checks(title) {
  const failures = [];
  return {
    check: (name, ok, what) => { if (!ok) failures.push(`${name}: ${what}`); },
    report() {
      if (failures.length) {
        console.error(`${title}: ${failures.length} failed\n  ${failures.join('\n  ')}`);
        process.exitCode = 1;
      } else console.log(`${title}: all checks passed`);
    },
  };
}

/**
 * A new page whose errors are collected in its `errors`: script errors, console errors, and responses of 400 and up
 * (a missing file logs "Failed to load resource" without its name; the favicon does not count). [expected]: URLs whose
 * error response is the point of the test.
 */
export async function newPage(browser, { width = 1600, height = 900, expected = [] } = {}) {
  const page = await browser.newPage();
  await page.setViewport({ width, height });
  page.errors = [];
  page.on('pageerror', e => page.errors.push(String(e)));
  page.on('console', m => m.type() === 'error' && !m.text().startsWith('Failed to load resource') && page.errors.push(m.text()));
  page.on('response', r => r.status() >= 400 && !r.url().endsWith('/favicon.ico') && !expected.some(u => r.url().includes(u))
    && page.errors.push(`${r.status()} ${r.url()}`));
  return page;
}

/** Boxes (in page pixels) that overlap by more than [slack] px each way: [[a, b], …] by their ids. */
export function overlaps(boxes, slack = 1) {
  const out = [];
  for (let i = 0; i < boxes.length; i++) for (let j = i + 1; j < boxes.length; j++) {
    const a = boxes[i], b = boxes[j];
    const w = Math.min(a.right, b.right) - Math.max(a.left, b.left), h = Math.min(a.bottom, b.bottom) - Math.max(a.top, b.top);
    if (w > slack && h > slack) out.push([a.id, b.id]);
  }
  return out;
}
