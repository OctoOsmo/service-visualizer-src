// Builds the static site (GitHub Pages): both viewers plus every diagram as JSON.
//   node scripts/build-site.mjs <outDir> [--cache <cacheDir>] [<repoDir>...]
// Diagrams come from the cache of collect-diagrams.mjs, then <repoDir>/docs/architecture of each repo given, then
// models/ (first match of a service name wins).
// The React Flow viewer must already be built into reactflow-spike/dist (npm run build-site does both).
import fs from 'fs';
import path from 'path';
import { fileURLToPath } from 'url';
import { loadWorkspace, listServices, toViewerModel } from '../lib/c4-model.mjs';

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
fs.cpSync(path.join(root, 'public'), out, { recursive: true });
fs.mkdirSync(path.join(out, 'models'));
const rf = path.join(root, 'reactflow-spike', 'dist');
if (fs.existsSync(rf)) fs.cpSync(rf, path.join(out, 'rf'), { recursive: true });
else console.warn('reactflow-spike/dist not found: the React Flow viewer is left out');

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
      index.push({ name: svc.name, summary: svc.summary, repo: p.repo });
    }
  }
}
for (const { repo, dir } of sources) {
  try {
    const model = await loadWorkspace(dir);
    for (const svc of listServices(model)) {
      if (index.some(d => d.name === svc.name)) continue;
      fs.writeFileSync(path.join(out, 'models', `${svc.name}.json`), JSON.stringify(toViewerModel(model, svc.name)));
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
