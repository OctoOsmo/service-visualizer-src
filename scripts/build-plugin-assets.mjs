// Builds what the IntelliJ plugin ships: the React Flow viewer (<outDir>/viewer), the converter as one Node file
// (<outDir>/convert.mjs) and the diagram skills with the tools they run (<outDir>/kit, installed into ~/.service-visualizer;
// kit/files.txt lists its files). Run by the plugin's Gradle build; needs npm ci in this folder and in reactflow-spike.
//   node scripts/build-plugin-assets.mjs <outDir>
import { execFileSync } from 'child_process';
import fs from 'fs';
import path from 'path';
import { fileURLToPath } from 'url';
import { build } from 'esbuild';
import { thirdPartyNotices } from './third-party-notices.mjs';

const root = path.join(path.dirname(fileURLToPath(import.meta.url)), '..');
const out = path.resolve(process.argv[2] || 'plugin-assets');
fs.rmSync(out, { recursive: true, force: true });
fs.mkdirSync(out, { recursive: true });

const vite = path.join(root, 'reactflow-spike', 'node_modules', '.bin', 'vite');
execFileSync(vite, ['build', '--base', './', '--outDir', path.join(out, 'viewer'), '--emptyOutDir', '--logLevel', 'warn'],
  { cwd: path.join(root, 'reactflow-spike'), stdio: 'inherit' });

const bundle = (entry, outfile) => build({
  entryPoints: [entry],
  outfile,
  bundle: true,
  platform: 'node',
  format: 'esm',
  target: 'node18',
  // Some dependencies still call require(); give the ESM bundle one.
  banner: { js: "import { createRequire as __svCreateRequire } from 'module'; const require = __svCreateRequire(import.meta.url);" },
  logLevel: 'warning',
});
await bundle(path.join(root, 'scripts', 'plugin-convert.mjs'), path.join(out, 'convert.mjs'));

// The kit: what the skills expect of VIZ (skill/, models/ with specification.c4 and the reference model, `npm run lint-model`)
// without a checkout.
const kit = path.join(out, 'kit');
fs.cpSync(path.join(root, 'skill'), path.join(kit, 'skill'), { recursive: true, dereference: true });
fs.mkdirSync(path.join(kit, 'models'), { recursive: true });
for (const f of fs.readdirSync(path.join(root, 'models')).filter(f => f.endsWith('.c4'))) {
  fs.copyFileSync(path.join(root, 'models', f), path.join(kit, 'models', f));
}
// tools/ is one level below the kit, like scripts/ in the checkout, so the lint finds ../models the same way.
await bundle(path.join(root, 'scripts', 'lint-model.mjs'), path.join(kit, 'tools', 'lint-model.mjs'));
fs.writeFileSync(path.join(kit, 'package.json'), JSON.stringify({
  name: 'service-visualizer-kit',
  private: true,
  description: 'Installed by the Service Visualizer IntelliJ plugin; overwritten on its updates.',
  type: 'module',
  scripts: { 'lint-model': 'node tools/lint-model.mjs' },
}, null, 2) + '\n');
// Licenses of the bundled npm packages: all of them for the plugin, the lint's for the kit (published on its own too).
const lintEntry = { entry: path.join(root, 'scripts', 'lint-model.mjs'), platform: 'node' };
await thirdPartyNotices([
  { entry: path.join(root, 'reactflow-spike', 'src', 'main.jsx'), platform: 'browser' },
  { entry: path.join(root, 'scripts', 'plugin-convert.mjs'), platform: 'node' },
  lintEntry,
], path.join(out, 'THIRD-PARTY-NOTICES.txt'));
await thirdPartyNotices([lintEntry], path.join(kit, 'THIRD-PARTY-NOTICES.txt'));
fs.copyFileSync(path.join(root, 'LICENSE'), path.join(kit, 'LICENSE'));

const files = [];
const walk = dir => fs.readdirSync(dir, { withFileTypes: true }).forEach(e => {
  const p = path.join(dir, e.name);
  if (e.isDirectory()) walk(p);
  else files.push(path.relative(kit, p).split(path.sep).join('/'));
});
walk(kit);
fs.writeFileSync(path.join(kit, 'files.txt'), files.sort().join('\n') + '\n');
console.log(`plugin assets -> ${out}`);
