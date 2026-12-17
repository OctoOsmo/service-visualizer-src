// Checks a service model against the conventions that keep the diagram readable.
//   MODELS_DIR=<dir with .c4 files> node scripts/lint-model.mjs <service>
// Errors (exit 1): the model does not build or breaks a viewer convention. Warnings: things that hurt readability.
import fs from 'fs';
import path from 'path';
import { fileURLToPath } from 'url';
import { loadWorkspace, toViewerModel } from '../lib/c4-model.mjs';

const dir = process.env.MODELS_DIR ? path.resolve(process.env.MODELS_DIR) : path.join(path.dirname(fileURLToPath(import.meta.url)), '..', 'models');
const service = process.argv[2];

let m;
try {
  m = toViewerModel(await loadWorkspace(dir), service);
} catch (err) {
  console.error(`error: ${err.message}`);
  process.exit(1);
}

const errors = [];
const warnings = [];
const LINK_TYPES = ['http', 'jms', 'sql', 'call', 'schedule', 'auth'];
const NEIGHBOUR_KINDS = ['system', 'queue', 'database', 'idp'];
// The converter reports kind `component` as `service`.
const COMPONENT_KINDS = ['controller', 'component', 'service', 'processor', 'listener', 'sender', 'scheduler', 'client', 'repository'];
const ENTRY_KINDS = ['controller', 'listener', 'scheduler'];

const comps = m.nodes.filter(n => n.parent);
const neighbours = m.nodes.filter(n => !n.parent);
const byId = new Map(m.nodes.map(n => [n.id, n]));
const name = id => byId.get(id)?.label || id;

// Leftovers of shell edits: an empty .c4 (BSD `sed -i` turns a file name starting with w into a write command) and
// HTML entities written instead of arrows.
for (const f of fs.readdirSync(dir).filter(f => f.endsWith('.c4'))) {
  const text = fs.readFileSync(path.join(dir, f), 'utf8');
  if (!text.trim()) warnings.push(`${f}: empty file next to the model; delete it`);
  else if (/&(gt|lt|amp);/.test(text)) errors.push(`${f}: HTML entity (&gt; &lt; &amp;) in the model; write the character itself`);
}

if (!m.service.summary) warnings.push(`service: no summary (subtitle on the overview)`);
if (!m.service.description) warnings.push(`service: no description`);
if (comps.length < 3) warnings.push(`${comps.length} components: too few to show how data is processed`);
const groups = m.groups || [];
if (!groups.length && comps.length > 14) warnings.push(`${comps.length} components without modules: cards get too small; group them into 3-8 modules (kind module)`);
const live = ns => ns.filter(n => !n.dead); // dead code is drawn on purpose, it does not count against the limits
if (live(comps).length > 45) warnings.push(`${live(comps).length} live components: too many even with modules; merge small classes (max ~45)`);
if (groups.length > 8) warnings.push(`${groups.length} modules: hard to read; merge related modules (max ~8)`);
if (live(neighbours).length > 22) warnings.push(`${live(neighbours).length} live neighbours: columns get long; merge similar systems (max ~22)`);
for (const g of groups) {
  const members = comps.filter(c => c.group === g.id);
  if (!g.summary) warnings.push(`module ${g.label}: no summary (shown under its title when zoomed out)`);
  else if (g.summary.length > 70) warnings.push(`module ${g.label}: summary longer than 70 chars: '${g.summary}'`);
  if (members.length < 2) warnings.push(`module ${g.label}: ${members.length} components; a module groups 2-9, put a lone class in a neighbouring module`);
  if (members.length > 9) warnings.push(`module ${g.label}: ${members.length} components; split it (max ~9)`);
}
if (groups.length) for (const n of comps.filter(c => !c.group)) warnings.push(`${n.label}: outside every module; once there are modules, put each component in one`);

for (const n of comps) {
  if (!COMPONENT_KINDS.includes(n.kind)) errors.push(`${n.label}: component kind '${n.kind}' is not drawn; use ${COMPONENT_KINDS.filter(k => k !== 'service').join(' | ')}`);
  if (!n.summary) warnings.push(`${n.label}: no summary (subtitle of the card)`);
  else if (n.summary.length > 34) warnings.push(`${n.label}: summary longer than 34 chars, gets cut: '${n.summary}'`);
  if (!n.source) warnings.push(`${n.label}: no metadata { source '…' } pointing at the code`);
  if (n.label.length > 26) warnings.push(`${n.label}: title longer than 26 chars; shorten it, metadata source keeps the exact class`);
  if ((n.details || []).length > 7) warnings.push(`${n.label}: ${n.details.length} detail lines; keep it to the 7 that matter`);
  const incoming = m.links.some(l => l.to === n.id);
  const outgoing = m.links.some(l => l.from === n.id);
  if (!incoming && !outgoing) warnings.push(`${n.label}: not connected to anything`);
  else if (!incoming && !n.dead && !ENTRY_KINDS.includes(n.kind)) warnings.push(`${n.label}: nothing calls it; is it an entry point (controller/listener/scheduler)?`);
}
for (const n of neighbours) {
  if (!NEIGHBOUR_KINDS.includes(n.kind)) errors.push(`${n.label}: neighbour kind '${n.kind}' is not drawn; use ${NEIGHBOUR_KINDS.join(' | ')}`);
  if (!n.caption) warnings.push(`${n.label}: no technology (caption under the name)`);
  if (n.label.length > 34) warnings.push(`${n.label}: title longer than 34 chars`);
}

// With several identity providers in one direction, each authenticated call names its own (metadata idp).
const svcId = m.service.id;
const idpsBy = { in: new Set(), out: new Set() };
for (const l of m.links.filter(x => x.type === 'auth')) {
  if (l.to === svcId) idpsBy.in.add(l.from);
  if (l.from === svcId) idpsBy.out.add(l.to);
}
for (const l of m.links.filter(x => x.auth)) {
  const what = `${name(l.from)} → ${name(l.to)}`;
  const dir = byId.get(l.to)?.parent ? 'in' : 'out';
  if (l.scheme && l.idp) errors.push(`${what}: metadata auth '${l.scheme}' and idp '${l.idp}' both set; keep one`);
  else if (l.scheme) continue;
  else if (l.idp && byId.get(l.idp)?.kind !== 'idp') errors.push(`${what}: metadata idp '${l.idp}' is not an idp element`);
  else if (l.idp && !idpsBy[dir].has(l.idp)) warnings.push(`${what}: idp '${l.idp}' has no ${dir === 'in' ? `'${l.idp} -[auth]-> service'` : `'service -[auth]-> ${l.idp}'`} link`);
  else if (!l.idp && idpsBy[dir].size > 1) warnings.push(`${what}: ${idpsBy[dir].size} identity providers ${dir === 'in' ? 'check callers' : 'issue tokens'}; name this call's one with metadata { idp '<id>' }`);
}
for (const l of m.links.filter(x => x.scheme && !x.auth)) warnings.push(`${name(l.from)} → ${name(l.to)}: metadata auth '${l.scheme}' without #authenticated shows no lock`);

const seen = new Set();
for (const l of m.links) {
  const what = `${name(l.from)} → ${name(l.to)}`;
  const other = l.from === svcId ? l.to : l.to === svcId ? l.from : null;
  if (other && byId.get(other)?.kind !== 'idp') warnings.push(`${what}: links to the service box itself; if a component in the code handles it, point the link at that component`);
  if (!LINK_TYPES.includes(l.type)) errors.push(`${what}: link kind '${l.type}' is not drawn; use -[${LINK_TYPES.join('|')}]->`);
  if (!l.label) warnings.push(`${what}: no title (the arrow label)`);
  else if (l.label.length > 40) warnings.push(`${what}: title longer than 40 chars: '${l.label}'`);
  if (l.from === l.to) errors.push(`${what}: link to itself`);
  const key = `${l.from}>${l.to}`;
  if (seen.has(key)) warnings.push(`${what}: two links in the same direction; merge them (labels overlap)`);
  seen.add(key);
  const inner = byId.get(l.from)?.parent && byId.get(l.to)?.parent;
  if (inner && ['http', 'sql'].includes(l.type)) warnings.push(`${what}: '${l.type}' between two components; inside the service use 'call' (or 'jms' for a queue between them)`);
  if (!inner && l.type === 'call') warnings.push(`${what}: 'call' crosses the service boundary; use http / jms / sql`);
}

// Links between components and one neighbour share its last segment on the overview; their labels stack there.
const perNeighbour = {};
for (const l of m.links) {
  const fromComp = !!byId.get(l.from)?.parent, toComp = !!byId.get(l.to)?.parent;
  if (fromComp === toComp) continue;
  const ext = fromComp ? l.to : l.from;
  (perNeighbour[ext] = perNeighbour[ext] || new Set()).add(l.label || '');
}
for (const [id, labels] of Object.entries(perNeighbour)) {
  if (labels.size > 6) warnings.push(`${name(id)}: ${labels.size} distinct labels stack next to it on the overview; merge or shorten them`);
}

// In a service repo (MODELS_DIR=<repo>/docs/architecture) every source path must still point at a file.
const repo = process.env.MODELS_DIR && path.resolve(dir, '..', '..');
if (repo && fs.existsSync(path.join(repo, '.git'))) {
  const files = [];
  const walk = d => {
    for (const e of fs.readdirSync(d, { withFileTypes: true })) {
      if (e.name.startsWith('.') || ['node_modules', 'build', 'target', 'out', 'dist'].includes(e.name)) continue;
      const p = path.join(d, e.name);
      if (e.isDirectory()) walk(p); else files.push(p.split(path.sep).join('/'));
    }
  };
  walk(repo);
  for (const n of comps) {
    // A source may be a file, a folder ('converter/') or a pattern ('*Processor.java'), several separated by commas.
    const found = src => {
      const glob = src.trim().replace(/^\/+/, '').replace(/[.+?^${}()|[\]\\]/g, '\\$&').replace(/\*/g, '[^/]*');
      const re = new RegExp('/' + glob + (src.trim().endsWith('/') ? '' : '$'));
      return files.some(f => re.test(f));
    };
    if (n.source && !n.source.split(',').every(found))
      warnings.push(`${n.label}: source '${n.source}' not found in ${path.basename(repo)}; moved or deleted?`);
  }
}

if (!m.flows.length) warnings.push('no dynamic views: add a flow for every end-to-end path of data');
for (const f of m.flows) {
  if (f.steps.length < 2 && !f.dead) warnings.push(`flow '${f.label}': fewer than 2 steps`);
  if (f.label.length > 24) warnings.push(`flow '${f.label}': title longer than 24 chars (top bar chip)`);
}
for (const f of m.flows) if (f.dead && !f.description) warnings.push(`flow '${f.label}': #dead flow without a description saying why it never runs`);
for (const n of [...m.nodes, ...m.groups]) if (n.dead && !n.description) warnings.push(`${n.label}: #dead without a description saying why it never runs`);
for (const l of m.links) if (l.dead && !l.description && !m.nodes.find(n => n.dead && [l.from, l.to].includes(n.id)))
  warnings.push(`${l.from} -> ${l.to}: #dead link without a description saying why it never fires`);
// A flow that reaches the data-access layer should go on into the database, or the path looks like it stops there.
const isDb = id => m.nodes.find(n => n.id === id)?.kind === 'database';
for (const f of m.flows) {
  const inFlow = m.links.filter(l => l.flows.includes(f.id));
  for (const id of new Set(inFlow.map(l => l.to))) {
    const toDb = m.links.filter(l => l.from === id && isDb(l.to) && !l.dead);
    if (toDb.length && !toDb.some(l => l.flows.includes(f.id)))
      warnings.push(`flow '${f.label}': reaches ${id} but never steps on into ${toDb.map(l => l.to).join(', ')}`);
  }
}
// Every component a flow enters must hand the data on (or answer back with `a <- b`), unless it has nowhere to send it.
const compIds = new Set(comps.map(n => n.id));
for (const f of m.flows) {
  if (f.dead) continue;
  const inFlow = m.links.filter(l => l.flows.includes(f.id));
  for (const id of new Set(inFlow.map(l => l.to))) {
    if (!compIds.has(id) || inFlow.some(l => l.from === id) || (f.returns || []).some(r => r.from === id)) continue;
    const out = m.links.filter(l => l.from === id && !l.dead);
    if (out.length) warnings.push(`flow '${f.label}': dead-ends at ${id}, which goes on to ${[...new Set(out.map(l => l.to))].join(', ')}`);
  }
}
// ...and must get the data from somewhere: a component that starts a flow has to be a real origin (a timer, a UI).
for (const f of m.flows) {
  if (f.dead) continue;
  const inFlow = m.links.filter(l => l.flows.includes(f.id));
  for (const id of new Set(inFlow.map(l => l.from))) {
    if (!compIds.has(id)) continue;
    // Read in step order: something must flow into the component before it sends anything on.
    const firstOut = f.path.findIndex(([a]) => a === id), firstIn = f.path.findIndex(([, b]) => b === id);
    if (firstIn >= 0 && firstIn < firstOut) continue;
    if (firstIn >= 0) { warnings.push(`flow '${f.label}': step ${firstOut + 1} leaves ${id} before anything reaches it (step ${firstIn + 1})`); continue; }
    const src = m.links.filter(l => l.to === id && !l.dead);
    if (src.length) warnings.push(`flow '${f.label}': starts out of nowhere at ${id}, which is fed by ${[...new Set(src.map(l => l.from))].join(', ')}`);
  }
}
const covered = new Set(m.links.filter(l => l.flows.length).flatMap(l => [l.from, l.to]));
for (const n of comps) if (!covered.has(n.id)) warnings.push(`${n.label}: not in any flow`);

console.log(`${m.title}: ${comps.length} components, ${neighbours.length} neighbours, ${m.links.length} links, ${m.flows.length} flows`
  + (m.flows.some(f => f.dead) || m.links.some(l => l.dead) ? ` (unused: ${m.flows.filter(f => f.dead).length} flows, ${m.links.filter(l => l.dead).length} links, ${[...m.nodes, ...m.groups].filter(n => n.dead).length} elements)` : ''));
for (const e of errors) console.log(`error: ${e}`);
for (const w of warnings) console.log(`warning: ${w}`);
if (!errors.length && !warnings.length) console.log('ok');
process.exit(errors.length ? 1 : 0);
