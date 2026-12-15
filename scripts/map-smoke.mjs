// Smoke test of the Service Map (reactflow-spike/index.html), the page the IntelliJ plugin and the site show: builds it
// with the models of models/ as JSON, opens it in a headless Chrome the way the plugin does (?ide=1) and goes through it:
// every zoom level, every flow, a component's details, the service picker, a service whose name has spaces, a service
// that does not exist. Checks what has broken before: errors on the page, nothing drawn, edge labels on top of each
// other, a flow that does not dim the rest.
// Usage: node scripts/map-smoke.mjs   (set CHROME=/path/to/chrome if it is not found; exit code 1 on a failure)
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { loadWorkspace, listServices, toViewerModel } from '../lib/c4-model.mjs';
import { buildPages, checks, launch, newPage, overlaps, root, serve, sleep } from './smoke-common.mjs';

const { check, report } = checks('Service Map');

// The models as the site has them, <name>.json and index.json: the example (models/) and a test model of what it lacks
// (scripts/map-smoke/: neighbours calling each other, a name with spaces and other characters).
const out = buildPages();
fs.mkdirSync(path.join(out, 'models'));
const extra = fs.mkdtempSync(path.join(os.tmpdir(), 'map-smoke-model-'));
fs.copyFileSync(path.join(root, 'models/specification.c4'), path.join(extra, 'specification.c4'));
for (const f of fs.readdirSync(path.join(root, 'scripts/map-smoke'))) fs.copyFileSync(path.join(root, 'scripts/map-smoke', f), path.join(extra, f));
const services = [], index = [];
for (const dir of [path.join(root, 'models'), extra]) {
  const workspace = await loadWorkspace(dir);
  for (const s of listServices(workspace)) {
    fs.writeFileSync(path.join(out, 'models', `${s.name}.json`), JSON.stringify(toViewerModel(workspace, s.name)));
    index.push({ name: s.name, summary: s.summary, repo: 'service-visualizer' });
    services.push(s);
  }
}
fs.rmSync(extra, { recursive: true, force: true });
fs.writeFileSync(path.join(out, 'models', 'index.json'), JSON.stringify(index));
const first = services[0].name;
const spaced = services.find(s => /[ ()]/.test(s.name))?.name;
if (!spaced) throw new Error('scripts/map-smoke/ has no service with spaces in its name');

const { server, base } = await serve(out);
const browser = await launch();

/**
 * Opens the map of [model] as the plugin does (?ide=1, its state reported through svIdePost and kept in window.__state),
 * or as the site does ([ide] false: its own bar with the service picker, no state reported).
 */
async function open(model, { expected = [], ide = true } = {}) {
  const page = await newPage(browser, { expected });
  await page.evaluateOnNewDocument(() => { window.svIdePost = s => { window.__state = JSON.parse(s); }; });
  await page.goto(`${base}/index.html?${ide ? 'ide=1&' : ''}model=${encodeURIComponent(model)}`, { waitUntil: 'networkidle0' });
  return page;
}

const ready = (page, ide = true) => page.waitForFunction(i => (!i || window.__state?.model) && document.querySelectorAll('.react-flow__node').length > 0,
  { timeout: 15000 }, ide);
const title = page => page.$eval('.titles .title', e => e.textContent);
const command = (page, c) => page.evaluate(c => window.svCommand(c), c);

/** What is on screen: nodes, and the edge labels that are shown (not faded out), as boxes. */
const screen = page => page.evaluate(() => {
  const box = (e, id) => { const r = e.getBoundingClientRect(); return { id, left: r.left, right: r.right, top: r.top, bottom: r.bottom }; };
  const shown = e => { for (let x = e; x && x !== document.body; x = x.parentElement) if (Number(getComputedStyle(x).opacity) < 0.5) return false; return true; };
  const labels = [...document.querySelectorAll('.react-flow__edge g[data-fade]')]
    .filter(g => g.querySelector('rect') && g.querySelector('text') && shown(g))
    .map((g, i) => box(g.querySelector('rect'), `${g.querySelector('text').textContent}#${i}`))
    .filter(b => b.right > b.left);
  return {
    nodes: document.querySelectorAll('.react-flow__node').length,
    edges: document.querySelectorAll('.react-flow__edge').length,
    labels,
    flowing: !!document.querySelector('.flowing'),
    lit: document.querySelectorAll('.react-flow__node.el.on').length,
    all: document.querySelectorAll('.react-flow__node.el').length,
  };
});

function drawn(name, s) {
  if (process.env.SMOKE_DEBUG) console.log(name, s.nodes, s.edges, s.labels.length, s.lit, s.all);
  check(name, s.nodes > 0 && s.edges > 0, `nothing drawn (${s.nodes} nodes, ${s.edges} edges)`);
  const o = overlaps(s.labels, 2);
  check(name, o.length === 0, `edge labels on top of each other: ${o.map(p => p.join(' / ')).join('; ')}`);
}

try {
  for (const svc of services) {
    const page = await open(svc.name);
    await ready(page);
    const state = await page.evaluate(() => window.__state);
    check(svc.name, state.model === svc.name, `the page says it shows ${state.model}`);

    for (const level of [1, 2, 3]) {
      await command(page, { type: 'level', n: level });
      await sleep(1200);
      drawn(`${svc.name} level ${level}`, await screen(page));
    }

    // Every flow lights its own path and dims the rest, at the components level.
    await command(page, { type: 'level', n: 2 });
    await sleep(900);
    for (const f of state.flows) {
      await command(page, { type: 'flow', id: f.id });
      await sleep(1100);
      const s = await screen(page);
      const name = `${svc.name} flow ${f.id}`;
      check(name, (await page.evaluate(() => window.__state.flow)) === f.id, 'not selected');
      check(name, s.flowing && s.lit > 0 && s.lit < s.all, `does not light its path (${s.lit} of ${s.all} lit)`);
      drawn(name, s);
      await command(page, { type: 'flow', id: f.id });
      await sleep(300);
    }

    // The wheel: straight down zooms (a mouse); with a sideways part it pans and leaves the zoom (a trackpad).
    if (svc === services[0]) {
      const view = () => page.$eval('.react-flow__viewport', e => { const m = new DOMMatrix(getComputedStyle(e).transform); return { a: m.a, e: m.e, f: m.f }; });
      await command(page, { type: 'level', n: 1 });
      await sleep(1200);
      await page.mouse.move(800, 450);
      let v0 = await view();
      for (let i = 0; i < 4; i++) { await page.mouse.wheel({ deltaY: -40 }); await sleep(16); }
      await sleep(900);
      let v1 = await view();
      check(`${svc.name} wheel`, v1.a > v0.a * 1.05, `a mouse wheel did not zoom (${v0.a.toFixed(3)} → ${v1.a.toFixed(3)})`);
      await sleep(400);
      v0 = v1;
      for (let i = 0; i < 4; i++) { await page.mouse.wheel({ deltaX: 6, deltaY: 30 }); await sleep(16); }
      await sleep(600);
      v1 = await view();
      check(`${svc.name} trackpad`, Math.abs(v1.a - v0.a) < 1e-3 && Math.abs(v1.f - v0.f) > 20,
        `a trackpad did not pan (zoom ${v0.a.toFixed(3)} → ${v1.a.toFixed(3)}, y ${v0.f.toFixed(0)} → ${v1.f.toFixed(0)})`);
    }

    // A component's details: click it, the side panel opens.
    await command(page, { type: 'level', n: 2 });
    await sleep(1200);
    const comp = await page.$('.react-flow__node-comp');
    check(svc.name, !!comp, 'no component to click');
    if (comp) {
      await comp.click();
      await sleep(700);
      check(svc.name, !!(await page.$('.panel.open')), 'clicking a component opens no details');
    }
    check(svc.name, page.errors.length === 0, `errors on the page: ${page.errors.join(' | ')}`);
    await page.close();
  }

  // The site: the picker lists every service; picking one opens it, a name with spaces and other characters included.
  {
    const page = await open(first, { ide: false });
    await ready(page, false);
    const before = await title(page);
    const titles = await page.$('.titles.pickable');
    check('picker', !!titles, 'the title does not open a list of services');
    await titles?.click();
    await sleep(400);
    const names = await page.$$eval('.picker.open a .name', a => a.map(e => e.textContent));
    check('picker', index.every(d => names.includes(d.name)), `lists ${names.join(', ')}`);
    const links = await page.$$('.picker.open a');
    const target = await page.$$eval('.picker.open a', (a, n) => a.findIndex(e => e.querySelector('.name')?.textContent === n), spaced);
    check('picker', target >= 0, `no "${spaced}" to pick`);
    if (target >= 0) {
      await Promise.all([page.waitForNavigation({ waitUntil: 'networkidle0' }), links[target].click()]);
      await ready(page, false);
      check('picker', new URL(page.url()).searchParams.get('model') === spaced && (await title(page)) !== before,
        `did not open the service picked (${page.url()}, "${await title(page)}")`);
    }
    check('picker', page.errors.length === 0, `errors on the page: ${page.errors.join(' | ')}`);
    await page.close();
  }

  // A service that does not exist: said so, not a blank page.
  {
    const page = await open('no-such-service', { expected: ['no-such-service.json'] });
    await sleep(1500);
    const text = await page.evaluate(() => document.body.innerText);
    check('unknown service', text.includes('Cannot load model'), `shows: ${text.slice(0, 80) || '(nothing)'}`);
    check('unknown service', page.errors.length === 0, `errors on the page: ${page.errors.join(' | ')}`);
    await page.close();
  }
} finally {
  await browser.close();
  server.close();
  fs.rmSync(out, { recursive: true, force: true });
}
report();
