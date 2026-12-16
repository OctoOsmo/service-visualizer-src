// The viewer (reactflow-spike, built into reactflow-spike/dist on start) with every diagram it can find as /models/*.json.
const { execFileSync } = require('child_process');
const http = require('http');
const fs = require('fs');
const path = require('path');

const port = process.env.PORT || 8080;
const types = { '.html': 'text/html; charset=utf-8', '.js': 'text/javascript; charset=utf-8', '.css': 'text/css; charset=utf-8', '.json': 'application/json; charset=utf-8', '.svg': 'image/svg+xml' };
const roots = { models: path.join(__dirname, 'models'), public: path.join(__dirname, 'reactflow-spike', 'dist') };

// Built on every start, so the page is never older than its sources (a few seconds). Its output goes to stderr: scripts
// that start this server take its first line on stdout as "ready". NO_BUILD=1 serves the last build as it is.
if (!process.env.NO_BUILD) {
  const vite = path.join(__dirname, 'reactflow-spike', 'node_modules', '.bin', 'vite');
  if (!fs.existsSync(vite)) {
    console.error('The viewer is not installed: run `npm ci` in reactflow-spike/ once.');
    process.exit(1);
  }
  execFileSync(vite, ['build', '--base', './', '--logLevel', 'warn'], { cwd: path.join(__dirname, 'reactflow-spike'), stdio: ['ignore', 2, 'inherit'] });
}
// Where diagrams come from, first match wins: MODELS_DIR (one or more folders of .c4 files, ':'-separated), then
// <repo>/docs/architecture of every repo next to this one (WORKSPACE, default: the parent folder), then models/.
const workspace = path.resolve(process.env.WORKSPACE || path.join(__dirname, '..'));
const modelDirs = () => {
  const repos = fs.readdirSync(workspace, { withFileTypes: true })
    .filter(e => e.isDirectory() && !e.name.startsWith('.'))
    .map(e => path.join(workspace, e.name, 'docs', 'architecture'))
    .filter(d => fs.existsSync(d));
  const dirs = [...(process.env.MODELS_DIR || '').split(':').filter(Boolean).map(d => path.resolve(d)), ...repos, roots.models];
  return [...new Set(dirs)].filter(d => fs.existsSync(d) && fs.readdirSync(d).some(f => f.endsWith('.c4')));
};

const resolve = url => {
  const rel = url === '/' ? '/index.html' : url;
  const [base, sub] = rel.startsWith('/models/') ? [roots.models, rel.slice('/models'.length)] : [roots.public, rel];
  const file = path.join(base, path.normalize(sub));
  return file.startsWith(base + path.sep) ? file : null;
};

const c4 = import('./lib/c4-model.mjs');

// Parsed LikeC4 workspaces, reloaded when a .c4 file in the folder changes.
const cache = new Map();
async function workspaceOf(dir) {
  const stamp = fs.readdirSync(dir).filter(f => f.endsWith('.c4')).map(f => `${f}:${fs.statSync(path.join(dir, f)).mtimeMs}`).join('|');
  const hit = cache.get(dir);
  if (hit?.stamp === stamp) return hit.model;
  const { loadWorkspace } = await c4;
  const model = loadWorkspace(dir);
  cache.set(dir, { stamp, model });
  model.catch(() => cache.delete(dir));
  return model;
}

// Every service with a diagram: [{ name, title, summary, repo }]. A folder that does not build is reported, not fatal.
async function listDiagrams() {
  const { listServices } = await c4;
  const seen = new Set(), list = [];
  for (const dir of modelDirs()) {
    const repo = dir === roots.models ? 'service-visualizer' : path.basename(path.resolve(dir, '..', '..'));
    try {
      for (const svc of listServices(await workspaceOf(dir))) {
        if (seen.has(svc.name)) continue;
        seen.add(svc.name);
        list.push({ name: svc.name, summary: svc.summary || '', repo, dir });
      }
    } catch (err) {
      list.push({ repo, dir, error: err.message.split('\n').slice(0, 3).join('\n') });
    }
  }
  return list;
}

const send = (res, status, body, type = types['.json']) =>
  res.writeHead(status, { 'Content-Type': type, 'Cache-Control': 'no-cache' }).end(typeof body === 'string' ? body : JSON.stringify(body));

// models/<service>.json that does not exist on disk is built from the LikeC4 sources of the folder that has the service;
// models/<service>.traces.json is the plugin's file next to them.
async function serveC4(name, res) {
  try {
    const { toViewerModel, withTraces } = await c4;
    if (name === 'index') return send(res, 200, (await listDiagrams()).map(({ dir, ...d }) => d));
    const traces = /^(.+)\.traces$/.exec(name);
    const found = (await listDiagrams()).find(d => d.name === (traces ? traces[1] : name));
    const dir = found ? found.dir : roots.models;
    const tracesFile = path.join(dir, `${traces ? traces[1] : name}.traces.json`);
    const saved = fs.existsSync(tracesFile) ? fs.readFileSync(tracesFile, 'utf8') : null;
    if (traces) return saved ? send(res, 200, saved) : send(res, 404, 'no saved traces', 'text/plain; charset=utf-8');
    send(res, 200, withTraces(toViewerModel(await workspaceOf(dir), name), saved));
  } catch (err) {
    console.error(err.message);
    send(res, 422, err.message, 'text/plain; charset=utf-8');
  }
}

http.createServer((req, res) => {
  let file;
  try {
    file = resolve(decodeURIComponent(new URL(req.url, 'http://x').pathname));
  } catch {
    file = null;
  }
  fs.stat(file || '', (err, st) => {
    if (err || !st.isFile()) {
      const c4Model = file && file.startsWith(roots.models + path.sep) && /^(.+)\.json$/.exec(path.basename(file));
      if (c4Model) return serveC4(c4Model[1], res);
      res.writeHead(404).end('not found');
      return;
    }
    res.writeHead(200, { 'Content-Type': types[path.extname(file)] || 'application/octet-stream', 'Cache-Control': 'no-cache' });
    fs.createReadStream(file).pipe(res);
  });
}).listen(port, '127.0.0.1', () => console.log(`http://127.0.0.1:${port}`));
