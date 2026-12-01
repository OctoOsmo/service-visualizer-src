// Makes a custom IntelliJ plugin repository from the built plugin: the zip, updatePlugins.xml (the IDE reads it to
// install and update the plugin) and an index.html that presents the plugin and how to install it.
// Usage: node scripts/plugin-repo.mjs <plugin.zip> <out dir> <url of the out dir>
import { copyFileSync, mkdirSync, readFileSync, writeFileSync } from 'node:fs';
import { basename, dirname, join } from 'node:path';
import { fileURLToPath } from 'node:url';

const [zip, out, base] = process.argv.slice(2);
if (!zip || !out || !base) {
  console.error('usage: node scripts/plugin-repo.mjs <plugin.zip> <out dir> <url of the out dir>');
  process.exit(2);
}
const here = dirname(fileURLToPath(import.meta.url));
const plugin = join(here, '../intellij-plugin');
const pluginXml = readFileSync(join(plugin, 'src/main/resources/META-INF/plugin.xml'), 'utf8');
const tag = (name) => pluginXml.match(new RegExp(`<${name}>([\\s\\S]*?)</${name}>`))?.[1].trim();
const sinceBuild = readFileSync(join(plugin, 'build.gradle.kts'), 'utf8').match(/sinceBuild = "(\d+)"/)?.[1];
const file = basename(zip);
const version = file.match(/-(\d[\w.]*)\.zip$/)?.[1];
const id = tag('id'), name = tag('name'), vendor = tag('vendor');
const description = tag('description')?.replace(/^<!\[CDATA\[|\]\]>$/g, '').trim();
if (!id || !name || !sinceBuild || !version) throw new Error(`cannot read the plugin id, name, since-build or version (${file})`);

const url = base.replace(/\/+$/, '');
const repoXml = `${url}/updatePlugins.xml`;
const built = new Date().toISOString().slice(0, 10);
const lead = description?.split(/<br\s*\/?>/)[0].trim() ?? '';
const esc = (s) => s.replace(/&/g, '&amp;').replace(/</g, '&lt;').replace(/>/g, '&gt;').replace(/"/g, '&quot;');
const readme = 'https://github.com/OctoOsmo/service-visualizer#intellij-plugin';
mkdirSync(out, { recursive: true });
copyFileSync(zip, join(out, file));
copyFileSync(join(here, 'plugin-page/screenshot.png'), join(out, 'screenshot.png'));
copyFileSync(join(here, '../intellij-plugin/src/main/resources/META-INF/pluginIcon.svg'), join(out, 'icon.svg'));
writeFileSync(join(out, 'updatePlugins.xml'), `<?xml version="1.0" encoding="UTF-8"?>
<plugins>
  <plugin id="${esc(id)}" url="${esc(`${url}/${file}`)}" version="${esc(version)}">
    <idea-version since-build="${sinceBuild}"/>
    <name>${esc(name)}</name>
    <vendor>${esc(vendor ?? '')}</vendor>
    <description><![CDATA[${description ?? ''}]]></description>
  </plugin>
</plugins>
`);
writeFileSync(join(out, 'index.html'), `<!doctype html>
<html lang="en">
<meta charset="utf-8">
<meta name="viewport" content="width=device-width, initial-scale=1">
<title>${esc(name)} for IntelliJ IDEA</title>
<link rel="icon" href="icon.svg">
<style>
  :root { --bg: #0b1120; --panel: #111a2e; --line: #23304a; --text: #e2e8f0; --dim: #94a3b8; --accent: #60a5fa; --accent-bg: #1d4ed8; }
  * { box-sizing: border-box; }
  body { margin: 0; background: var(--bg); color: var(--text); font: 15px/1.6 Inter, system-ui, -apple-system, sans-serif; }
  main { max-width: 1040px; margin: 0 auto; padding: 48px 24px 32px; }
  a { color: var(--accent); text-decoration: none; }
  a:hover { text-decoration: underline; }
  code { font: 13px/1.4 ui-monospace, SFMono-Regular, Menlo, monospace; background: #0b1325; border: 1px solid var(--line); border-radius: 4px; padding: 1px 5px; }
  h1 { font-size: 36px; line-height: 1.2; margin: 0; letter-spacing: -0.02em; display: flex; align-items: center; gap: 16px; }
  h1 img { width: 56px; height: 56px; }
  h1 small { color: var(--dim); font-weight: 400; font-size: 22px; }
  h2 { font-size: 20px; margin: 48px 0 16px; }
  h3 { font-size: 16px; margin: 0 0 8px; }
  .meta { color: var(--dim); font-size: 13px; margin-top: 8px; }
  .pill { display: inline-block; border: 1px solid var(--line); border-radius: 999px; padding: 0 10px; margin-right: 8px; color: var(--text); }
  .lead { font-size: 18px; color: #cbd5e1; max-width: 46em; margin: 20px 0 24px; }
  .actions { display: flex; flex-wrap: wrap; gap: 12px; }
  .btn { display: inline-flex; align-items: center; gap: 8px; border: 1px solid var(--line); border-radius: 8px; padding: 9px 16px; color: var(--text); background: var(--panel); font: inherit; cursor: pointer; }
  .btn:hover { text-decoration: none; border-color: var(--accent); }
  .btn.primary { background: var(--accent-bg); border-color: var(--accent-bg); color: #fff; }
  .shot { margin: 40px 0 0; border: 1px solid var(--line); border-radius: 12px; overflow: hidden; box-shadow: 0 24px 64px rgba(0, 0, 0, .5); }
  .shot img { display: block; width: 100%; height: auto; }
  .caption { color: var(--dim); font-size: 13px; text-align: center; margin-top: 10px; }
  .grid { display: grid; grid-template-columns: repeat(auto-fit, minmax(280px, 1fr)); gap: 16px; }
  .card { background: var(--panel); border: 1px solid var(--line); border-radius: 12px; padding: 20px; }
  .card p { margin: 0; color: #cbd5e1; }
  .card ol { margin: 0; padding-left: 20px; color: #cbd5e1; }
  .card li + li { margin-top: 8px; }
  .tag { display: inline-block; font-size: 11px; font-weight: 600; letter-spacing: .08em; text-transform: uppercase; color: var(--accent); margin-bottom: 6px; }
  .copy { display: flex; gap: 8px; margin: 8px 0 0; }
  .copy code { flex: 1; padding: 8px 10px; overflow-x: auto; white-space: nowrap; }
  .copy .btn { padding: 6px 12px; font-size: 13px; }
  table { width: 100%; border-collapse: collapse; }
  td { padding: 10px 12px; border-top: 1px solid var(--line); vertical-align: top; }
  td:first-child { white-space: nowrap; }
  td:last-child { color: var(--dim); }
  footer { color: var(--dim); font-size: 13px; border-top: 1px solid var(--line); margin-top: 56px; padding-top: 16px; display: flex; flex-wrap: wrap; gap: 8px 20px; }
</style>
<main>
  <h1><img src="icon.svg" alt="">${esc(name)} <small>for IntelliJ IDEA</small></h1>
  <div class="meta"><span class="pill">v${esc(version)}</span>built ${built} · ${esc(vendor ?? '')}</div>
  <p class="lead">${lead}</p>
  <div class="actions">
    <a class="btn primary" href="#install">Install</a>
    <a class="btn" href="${esc(file)}">Download zip</a>
    <a class="btn" href="../">Browse the diagrams</a>
  </div>

  <figure class="shot"><img src="screenshot.png" alt="A service diagram with a flow highlighted" width="1600" height="1000"></figure>
  <div class="caption">order-service, the <i>Place an order</i> flow highlighted.</div>

  <h2>What it does</h2>
  <div class="grid">
    <div class="card"><span class="tag">Service Diagram</span><h3>A live, zoomable map</h3>
      <p>Draws the LikeC4 files in <code>docs/architecture/*.c4</code> in a tool window, and redraws as you type. Zoom from the
      overview to modules and the details of each component; click a source path to open the code.</p></div>
    <div class="card"><span class="tag">Code Check</span><h3>What the diagram misses</h3>
      <p>Compares the diagram with the IDE's analysis of the Java code: classes that talk to the outside or run on a
      timer, endpoints the diagram never mentions, and <code>source</code> paths that no longer exist.</p></div>
    <div class="card"><span class="tag">Update with Agent</span><h3>Let an AI agent redo it</h3>
      <p>Runs Claude Code, Copilot CLI, Codex or Junie with the bundled diagram skills to create the diagram or bring it
      up to date with the code. Prompts are in <i>Settings → Tools → ${esc(name)}</i>.</p></div>
  </div>

  <h2 id="install">Install</h2>
  <div class="grid">
    <div class="card"><span class="tag">Recommended</span><h3>From the plugin repository</h3>
      <ol>
        <li><i>Settings → Plugins → ⚙ → Manage Plugin Repositories…</i>, add
          <div class="copy"><code id="repo">${esc(repoXml)}</code><button class="btn" onclick="copyRepo(this)">Copy</button></div></li>
        <li>Search <i>Marketplace</i> for <b>${esc(name)}</b> and install it.</li>
      </ol>
      <p style="margin-top:12px;color:var(--dim)">The IDE then offers new versions itself (or <i>Help → Check for Updates…</i>).</p></div>
    <div class="card"><span class="tag">Offline</span><h3>From a file</h3>
      <ol>
        <li>Download <a href="${esc(file)}">${esc(file)}</a>.</li>
        <li><i>Settings → Plugins → ⚙ → Install Plugin from Disk…</i></li>
      </ol>
      <p style="margin-top:12px;color:var(--dim)">No updates: repeat for each new version.</p></div>
  </div>

  <h2>Requirements</h2>
  <div class="card" style="padding:4px 8px">
    <table>
      <tr><td>IntelliJ IDEA 2025.2 or newer</td><td>with JCEF (the bundled JetBrains Runtime has it)</td></tr>
      <tr><td>Node.js 18 or newer</td><td>converts the diagrams; on the <code>PATH</code></td></tr>
      <tr><td>Java plugin</td><td>optional, for Code Check (bundled in IntelliJ IDEA)</td></tr>
      <tr><td>claude, copilot, codex or junie</td><td>optional, for Update with Agent; the plugin installs its skills</td></tr>
    </table>
  </div>

  <footer>
    <span>${esc(name)} ${esc(version)} · built ${built}</span>
    <a href="${readme}">README</a>
    <a href="../">Diagrams</a>
    <a href="updatePlugins.xml">updatePlugins.xml</a>
    <a href="https://osmosoft.app/">osmosoft</a>
  </footer>
</main>
<script>
  function copyRepo(button) {
    navigator.clipboard.writeText(document.getElementById('repo').textContent).then(() => {
      button.textContent = 'Copied';
      setTimeout(() => (button.textContent = 'Copy'), 1500);
    });
  }
</script>
</html>
`);
console.log(`${out}: ${name} ${version}`);
