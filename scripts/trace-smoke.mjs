// Smoke test of the Flow Trace page (reactflow-spike/trace.html), the one the IntelliJ plugin shows: builds it, opens it in
// a headless Chrome with the traces in scripts/trace-smoke/ (and the demo, and none), and checks what has broken before:
// errors on the page (a blank tab), a flow pressed against the edges, names cut off, the caret's method not marked.
// Usage: node scripts/trace-smoke.mjs   (set CHROME=/path/to/chrome if it is not found; exit code 1 on a failure)
import fs from 'node:fs';
import path from 'node:path';
import { buildPages, checks, launch, newPage, root, serve, sleep } from './smoke-common.mjs';

const fixtures = path.join(root, 'scripts/trace-smoke');
const out = buildPages();
const { server, base } = await serve(out);
const browser = await launch();
const { check, report } = checks('Flow Trace page');

/** Opens the page as the plugin does (?ide=1, then svTrace(trace)); [trace] null: the page as it opens, nothing traced. */
async function open(name, trace, query = 'ide=1') {
  const page = await newPage(browser, { height: 640 });
  await page.goto(`${base}/trace.html?${query}`, { waitUntil: 'networkidle0' });
  if (trace) await page.evaluate(t => window.svTrace(t), trace);
  await sleep(1200);
  check(name, page.errors.length === 0, `errors on the page: ${page.errors.join(' | ')}`);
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

report();
