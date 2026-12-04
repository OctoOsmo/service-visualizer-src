// Lists the npm packages bundled into the plugin (the viewer, the converter and the kit's lint) with their licenses.
// esbuild resolves each entry the way the real build does; every input file under node_modules is traced to its
// package.json, and the package's license file is copied in full.
//   import { thirdPartyNotices } from './third-party-notices.mjs'; await thirdPartyNotices([{ entry, platform }], outFile)
import fs from 'fs';
import path from 'path';
import { build } from 'esbuild';

const packageRoot = file => {
  const parts = file.split(path.sep);
  const i = parts.lastIndexOf('node_modules');
  if (i < 0) return null;
  const n = parts[i + 1]?.startsWith('@') ? 2 : 1;
  return parts.slice(0, i + 1 + n).join(path.sep);
};

const licenseText = dir => {
  const f = fs.readdirSync(dir).find(f => /^(licen[cs]e|copying)(\.|-|$)/i.test(f));
  return f ? fs.readFileSync(path.join(dir, f), 'utf8').trim() : null;
};

export async function thirdPartyNotices(entries, outFile) {
  const dirs = new Set();
  for (const { entry, platform } of entries) {
    const r = await build({
      entryPoints: [entry], bundle: true, write: false, metafile: true, platform, format: 'esm',
      outdir: '/tmp/unused', loader: { '.js': 'jsx', '.svg': 'empty', '.png': 'empty', '.woff2': 'empty' }, logLevel: 'silent',
    });
    for (const input of Object.keys(r.metafile.inputs)) {
      const dir = packageRoot(path.resolve(input));
      if (dir) dirs.add(dir);
    }
  }
  const pkgs = new Map();
  for (const dir of dirs) {
    const pkg = JSON.parse(fs.readFileSync(path.join(dir, 'package.json'), 'utf8'));
    const license = typeof pkg.license === 'string' ? pkg.license : pkg.license?.type ?? (pkg.licenses || []).map(l => l.type).join(' OR ');
    const key = `${pkg.name}@${pkg.version}`;
    if (!pkgs.has(key)) pkgs.set(key, { name: pkg.name, version: pkg.version, license: license || 'UNKNOWN', text: licenseText(dir) });
  }
  const list = [...pkgs.values()].sort((a, b) => a.name.localeCompare(b.name));
  const unknown = list.filter(p => p.license === 'UNKNOWN');
  if (unknown.length) throw new Error(`no license in package.json: ${unknown.map(p => p.name).join(', ')}`);
  const out = [
    'Service Visualizer bundles the following open-source packages. Their licenses follow.',
    '',
    ...list.map(p => `- ${p.name} ${p.version} (${p.license})`),
    '',
    ...list.flatMap(p => ['', '='.repeat(80), `${p.name} ${p.version}: ${p.license}`, '='.repeat(80), '', p.text ?? `Licensed under ${p.license}; the package ships no license file.`]),
  ].join('\n') + '\n';
  fs.mkdirSync(path.dirname(outFile), { recursive: true });
  fs.writeFileSync(outFile, out);
  return list;
}
