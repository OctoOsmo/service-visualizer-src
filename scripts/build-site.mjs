// Builds the static site (GitHub Pages): the viewer (the service map at /, the Flow Trace example at /trace/) plus
// every diagram as JSON in models/.
//   node scripts/build-site.mjs <outDir> [--cache <cacheDir>] [<repoDir>...]
// Diagrams come from the cache of collect-diagrams.mjs, then <repoDir>/docs/architecture of each repo given, then
// models/ (first match of a service name wins). A diagram's <service>.traces.json (saved by the plugin's Flow Trace) goes
// with it: the model lists its flows in `traced`, and trace.html?model=<service>&flow=<id> shows them.
// The viewer must already be built into reactflow-spike/dist (npm run build-site does both).
import fs from 'fs';
import path from 'path';
import { fileURLToPath } from 'url';
import { loadWorkspace, listServices, toViewerModel, withTraces } from '../lib/c4-model.mjs';

const root = path.join(path.dirname(fileURLToPath(import.meta.url)), '..');
const args = process.argv.slice(2);
const cacheAt = args.indexOf('--cache');
const cacheDir = cacheAt >= 0 ? path.resolve(args.splice(cacheAt, 2)[1]) : null;
const [outArg, ...repoDirs] = args;
if (!outArg) {
  console.error('usage: node scripts/build-site.mjs <outDir> [--cache <cacheDir>] [<repoDir>...]');
  process.exit(2);
}
const out = path.resolve(outArg);
fs.rmSync(out, { recursive: true, force: true });
const viewer = path.join(root, 'reactflow-spike', 'dist');
if (!fs.existsSync(path.join(viewer, 'index.html'))) {
  console.error('reactflow-spike/dist not found: build the viewer first (npm run build-site)');
  process.exit(1);
}
fs.cpSync(viewer, out, { recursive: true });
fs.mkdirSync(path.join(out, 'models'));
// /trace/: a short address of the Flow Trace example.
fs.mkdirSync(path.join(out, 'trace'));
fs.writeFileSync(path.join(out, 'trace', 'index.html'), `<!doctype html><meta charset="utf-8"><title>Flow Trace</title>
<script>location.replace('../trace.html?demo=1' + location.hash)</script>
<noscript><meta http-equiv="refresh" content="0; url=../trace.html?demo=1"></noscript>
<a href="../trace.html?demo=1">Flow Trace example</a>
`);
// The viewer was at /rf/ before it became the front page: old links (with their ?model=) still arrive.
fs.mkdirSync(path.join(out, 'rf'));
fs.writeFileSync(path.join(out, 'rf', 'index.html'), `<!doctype html><meta charset="utf-8"><title>Service map</title>
<script>location.replace('../' + location.search + location.hash)</script>
<noscript><meta http-equiv="refresh" content="0; url=../"></noscript>
<a href="../">The service map has moved</a>
`);

const sources = [
  ...repoDirs.map(d => ({ repo: path.basename(path.resolve(d)), dir: path.join(path.resolve(d), 'docs', 'architecture') })),
  { repo: 'service-visualizer', dir: path.join(root, 'models') },
].filter(s => fs.existsSync(s.dir) && fs.readdirSync(s.dir).some(f => f.endsWith('.c4')));

const index = [];
let failed = 0;
const manifest = cacheDir && path.join(cacheDir, 'manifest.json');
if (manifest && fs.existsSync(manifest)) {
  for (const p of JSON.parse(fs.readFileSync(manifest, 'utf8')).projects) {
    if (p.error) {
      failed++;
      index.push({ repo: p.repo, error: p.error });
      continue;
    }
    for (const svc of p.services) {
      if (index.some(d => d.name === svc.name)) continue;
      fs.copyFileSync(path.join(cacheDir, 'json', p.path, `${svc.name}.json`), path.join(out, 'models', `${svc.name}.json`));
      const traces = path.join(cacheDir, 'json', p.path, `${svc.name}.traces.json`);
      if (fs.existsSync(traces)) fs.copyFileSync(traces, path.join(out, 'models', `${svc.name}.traces.json`));
      index.push({ name: svc.name, summary: svc.summary, repo: p.repo });
    }
  }
}
for (const { repo, dir } of sources) {
  try {
    const model = await loadWorkspace(dir);
    for (const svc of listServices(model)) {
      if (index.some(d => d.name === svc.name)) continue;
      const traces = path.join(dir, `${svc.name}.traces.json`);
      const viewer = withTraces(toViewerModel(model, svc.name), fs.existsSync(traces) ? fs.readFileSync(traces, 'utf8') : null);
      fs.writeFileSync(path.join(out, 'models', `${svc.name}.json`), JSON.stringify(viewer));
      if (viewer.traced) fs.copyFileSync(traces, path.join(out, 'models', `${svc.name}.traces.json`));
      index.push({ name: svc.name, summary: svc.summary || '', repo });
      console.log(`${svc.name} (${repo})`);
    }
  } catch (err) {
    failed++;
    console.error(`${repo}: ${err.message.split('\n').slice(0, 3).join('\n')}`);
    index.push({ repo, error: err.message.split('\n').slice(0, 3).join('\n') });
  }
}
fs.writeFileSync(path.join(out, 'models', 'index.json'), JSON.stringify(index));
console.log(`${index.length - failed} diagrams -> ${out}`);
if (!index.some(d => d.name)) process.exit(1);
