/* Service visualizer: a zoomable map of one service.
 *
 * World layout: the service is a box; its components are laid out by ELK inside the box at a smaller scale (s), so they
 * become readable only when you zoom in (semantic zoom without re-layout: geometry never changes, text fades in when it is
 * large enough to read). External systems sit in columns left (mostly inbound) and right (mostly outbound) of the box.
 */
const params = new URLSearchParams(location.search);
// A service's model is named by its title, which may hold spaces or other characters: keep it, encode it in the URL.
const modelName = params.get('model') || 'order-service';
const esc = s => String(s).replace(/[&<>"']/g, c => `&#${c.charCodeAt(0)};`);
const SVGNS = 'http://www.w3.org/2000/svg';
const FONT = '-apple-system, BlinkMacSystemFont, "Segoe UI", Inter, Roboto, sans-serif';
const BG = '#0b1120';
const DEAD = '#f87171'; // code that exists but never runs: drawn so it can be found and deleted

// Flow order in the bar and menu (same as reactflow-spike/src/flows.jsx): A–Z, largest first (steps, then elements it
// touches) or as written in the model; unused flows go last unless kept in model order. ?sort= wins over the saved choice.
const FLOW_SORTS = { name: 'A–Z', size: 'Largest', model: 'As in .c4' };
let flowSort = [params.get('sort'), localStorage.getItem('viz.flowSort')].find(v => v in FLOW_SORTS) || 'name';
function sortFlows(flows, by) {
  if (by === 'model') return [...flows];
  const size = f => [(f.steps || []).length, new Set((f.path || []).flat()).size];
  return [...flows].sort((a, b) => {
    if (!!a.dead !== !!b.dead) return a.dead ? 1 : -1;
    if (by === 'size') {
      const [sa, ea] = size(a), [sb, eb] = size(b);
      if (sa !== sb) return sb - sa;
      if (ea !== eb) return eb - ea;
    }
    return a.label.localeCompare(b.label, undefined, { sensitivity: 'base', numeric: true });
  });
}

const TYPE = {
  http: { color: '#60a5fa', width: 2.5, label: 'HTTP / REST call', arrow: true },
  jms: { color: '#34d399', width: 2.5, dash: '10 7', label: 'JMS message (async)', arrow: true },
  sql: { color: '#a78bfa', width: 8, pipe: true, label: 'SQL / JDBC' },
  call: { color: '#7c8ba1', width: 1.8, label: 'In-process call', arrow: true },
  schedule: { color: '#fbbf24', width: 2.2, dash: '2 6', label: 'Timer', arrow: true },
  auth: { color: '#facc15', width: 3, dash: '0.1 8', label: 'Authentication', arrow: true },
};
const KIND = {
  controller: { tag: 'REST CONTROLLER', color: '#60a5fa' },
  service: { tag: 'SERVICE', color: '#cbd5e1' },
  processor: { tag: 'PROCESSOR', color: '#cbd5e1' },
  listener: { tag: 'JMS LISTENER', color: '#34d399' },
  sender: { tag: 'JMS SENDER', color: '#34d399' },
  scheduler: { tag: 'SCHEDULER', color: '#fbbf24' },
  client: { tag: 'HTTP CLIENT', color: '#60a5fa' },
  repository: { tag: 'REPOSITORY', color: '#a78bfa' },
  system: { tag: 'SYSTEM', color: '#60a5fa', fill: '#0f1b33' },
  queue: { tag: 'QUEUE', color: '#34d399', fill: '#0c2620' },
  database: { tag: 'DATABASE', color: '#a78bfa', fill: '#1b1438' },
  idp: { tag: 'IDENTITY', color: '#facc15', fill: '#262008' },
};

// Sizes. Inner sizes are in component units (scaled by s); outer ones in world units.
const CARD_W = 360, HEAD = 52, CHAIN_GAP = 64;
const GROUP = { font: 34, head: 84, pad: 30 };
const LABEL_MAX = 17; // px on screen
const F = { tag: 13, title: 26, summary: 18, detail: 15, innerEdge: 15, extName: 20, extCaption: 15, edge: 15 };

const ctx = document.createElement('canvas').getContext('2d');
const measure = (text, size, weight = 400) => { ctx.font = `${weight} ${size}px ${FONT}`; return ctx.measureText(text).width; };
const wrap = (text, size, max) => {
  const out = [];
  let line = '';
  for (const word of text.split(' ')) {
    const next = line ? `${line} ${word}` : word;
    if (line && measure(next, size) > max) { out.push(line); line = word; } else line = next;
  }
  if (line) out.push(line);
  return out;
};
const el = (tag, attrs, parent) => {
  const e = document.createElementNS(SVGNS, tag);
  for (const [k, v] of Object.entries(attrs || {})) if (v !== undefined && v !== null) e.setAttribute(k, v);
  if (parent) parent.appendChild(e);
  return e;
};
const text = (parent, x, y, str, { size, weight = 400, fill = '#e2e8f0', anchor = 'start', ls } = {}) => {
  const t = el('text', { x, y, 'font-size': size, 'font-weight': weight, fill, 'text-anchor': anchor, 'letter-spacing': ls }, parent);
  t.textContent = str;
  return t;
};
const clamp = (v, lo, hi) => Math.max(lo, Math.min(hi, v));
const smooth = (v, lo, hi) => { const t = clamp((v - lo) / (hi - lo), 0, 1); return t * t * (3 - 2 * t); };

// Icons, drawn around (0,0), ~18 units wide.
const ICON = {
  lock: (g, c) => { el('rect', { x: -5, y: -1, width: 10, height: 8, rx: 1.5, fill: c }, g); el('path', { d: 'M-3,-1 v-2.5 a3,3 0 0 1 6,0 v2.5', fill: 'none', stroke: c, 'stroke-width': 1.6 }, g); },
  clock: (g, c) => { el('circle', { r: 6.5, fill: 'none', stroke: c, 'stroke-width': 1.6 }, g); el('path', { d: 'M0,-3.8 V0 L2.6,1.8', fill: 'none', stroke: c, 'stroke-width': 1.6, 'stroke-linecap': 'round' }, g); },
  system: (g, c) => { const a = { fill: 'none', stroke: c, 'stroke-width': 1.6 }; el('circle', { r: 8, ...a }, g); el('ellipse', { rx: 3.6, ry: 8, ...a }, g); el('path', { d: 'M-8,0 H8', ...a }, g); },
  queue: (g, c) => { const a = { fill: 'none', stroke: c, 'stroke-width': 1.6, 'stroke-linejoin': 'round' }; el('rect', { x: -8, y: -6, width: 16, height: 12, rx: 2, ...a }, g); el('path', { d: 'M-8,-5 L0,1 L8,-5', ...a }, g); },
  database: (g, c) => { const a = { fill: 'none', stroke: c, 'stroke-width': 1.6 }; el('ellipse', { cy: -5, rx: 7, ry: 2.8, ...a }, g); el('path', { d: 'M-7,-5 V5 A7,2.8 0 0 0 7,5 V-5 M-7,0 A7,2.8 0 0 0 7,0', ...a }, g); },
  idp: (g, c) => { el('path', { d: 'M0,-9 L7,-6 V0 C7,5 4,8 0,10 C-4,8 -7,5 -7,0 V-6 Z', fill: 'none', stroke: c, 'stroke-width': 1.6, 'stroke-linejoin': 'round' }, g); el('circle', { cy: -1, r: 2, fill: c }, g); el('path', { d: 'M0,0 V4', stroke: c, 'stroke-width': 1.8 }, g); },
};
const icon = (parent, name, x, y, color, scale = 1) => { const g = el('g', { transform: `translate(${x},${y}) scale(${scale})` }, parent); ICON[name](g, color); return g; };

// Polyline with rounded corners.
const roundedPath = (pts, r = 14) => {
  let d = `M${pts[0].x},${pts[0].y}`;
  for (let i = 1; i < pts.length - 1; i++) {
    const [a, b, c] = [pts[i - 1], pts[i], pts[i + 1]];
    const l1 = Math.hypot(b.x - a.x, b.y - a.y), l2 = Math.hypot(c.x - b.x, c.y - b.y);
    const rr = Math.min(r, l1 / 2, l2 / 2);
    const p1 = { x: b.x - ((b.x - a.x) / l1) * rr, y: b.y - ((b.y - a.y) / l1) * rr };
    const p2 = { x: b.x + ((c.x - b.x) / l2) * rr, y: b.y + ((c.y - b.y) / l2) * rr };
    d += ` L${p1.x},${p1.y} Q${b.x},${b.y} ${p2.x},${p2.y}`;
  }
  const last = pts[pts.length - 1];
  return `${d} L${last.x},${last.y}`;
};
const arrowHead = (parent, tip, from, color, size) => {
  const a = Math.atan2(tip.y - from.y, tip.x - from.x);
  const p = (ang, len) => `${tip.x - Math.cos(a + ang) * len},${tip.y - Math.sin(a + ang) * len}`;
  return el('polygon', { points: `${tip.x},${tip.y} ${p(0.42, size)} ${p(-0.42, size)}`, fill: color }, parent);
};

// Service picker: the title opens a list of every service that has a diagram (models/index.json).
fetch('models/index.json')
  .then(r => (r.ok ? r.json() : []))
  .then(list => {
    const ok = list.filter(d => d.name);
    if (ok.length < 2 && ok.length === list.length) return;
    const titles = document.getElementById('titles'), picker = document.getElementById('picker');
    titles.classList.add('pickable');
    titles.title = 'Switch service';
    const url = name => { const p = new URLSearchParams(location.search); p.set('model', name); return `?${p}`; };
    picker.innerHTML = list.map(d => d.name
      ? `<a href="${url(d.name)}" class="${d.name === modelName ? 'current' : ''}"><div class="name">${esc(d.name)}</div>` +
        `<div class="meta">${esc([d.summary, d.repo !== d.name ? d.repo : ''].filter(Boolean).join(' · '))}</div></a>`
      : `<a class="err" title="${esc(d.error)}"><div class="name">${esc(d.repo)}: model does not build</div><div class="meta">${esc(d.error)}</div></a>`).join('');
    const toggle = open => { picker.classList.toggle('open', open); titles.classList.toggle('open', open); };
    titles.addEventListener('click', e => { e.stopPropagation(); toggle(!picker.classList.contains('open')); });
    addEventListener('pointerdown', e => { if (!picker.contains(e.target) && !titles.contains(e.target)) toggle(false); }, true);
    addEventListener('keydown', e => { if (e.key === 'Escape' && picker.classList.contains('open')) { toggle(false); e.stopImmediatePropagation(); } }, true);
  });

fetch(`models/${encodeURIComponent(modelName)}.json`)
  .then(r => (r.ok ? r.json() : r.text().then(t => Promise.reject(new Error(`models/${modelName}.json: HTTP ${r.status} ${t}`)))))
  .then(start)
  .catch(err => { document.getElementById('title').textContent = `Cannot load model: ${err.message}`; console.error(err); });

async function start(model) {
  document.getElementById('title').textContent = model.title;
  document.getElementById('subtitle').textContent = model.subtitle || '';
  document.title = `${model.title} · service map`;

  const svc = model.service;
  const nodeById = Object.fromEntries(model.nodes.map(n => [n.id, n]));
  const comps = model.nodes.filter(n => n.parent === svc.id);
  const isComp = id => nodeById[id]?.parent === svc.id;
  const externals = model.nodes.filter(n => !n.parent);
  const links = model.links.map((l, i) => ({ ...l, i, flows: l.flows || [] }));
  // Identity providers: the one with an auth link into the service checks inbound calls, the one the service links to
  // issues tokens for outbound calls (one idp may do both). A call with metadata idp names its own.
  const idps = externals.filter(n => n.kind === 'idp');
  const idpFor = dir => {
    const l = links.find(x => x.type === 'auth' && (dir === 'in' ? x.to === svc.id : x.from === svc.id));
    return nodeById[l ? (dir === 'in' ? l.from : l.to) : idps[0]?.id]?.label || 'Auth';
  };
  const idpOf = l => (nodeById[l.idp]?.kind === 'idp' ? nodeById[l.idp].label : idpFor(isComp(l.to) ? 'in' : 'out'));
  const authOf = {}; // component -> idp names on its authenticated calls
  for (const l of links.filter(x => x.auth)) for (const c of [l.from, l.to].filter(isComp)) (authOf[c] = authOf[c] || new Set()).add(idpOf(l));
  const idpNames = idps.map(n => n.label).join(', ') || 'identity provider';
  TYPE.auth.label = `Authentication · ${idpNames}`;

  // Modules: optional named groups of components, drawn as frames inside the box.
  const groups = model.groups || [];
  const groupById = Object.fromEntries(groups.map(g => [g.id, g]));
  const compsOf = gid => comps.filter(c => c.group === gid);

  // ---------- inner layout (ELK) ----------
  const cards = Object.fromEntries(comps.map(c => [c.id, cardLayout(c)]));
  const compNode = c => ({ id: c.id, width: CARD_W, height: cards[c.id].h });
  const elkNodes = comps.filter(c => !groupById[c.group]).map(compNode);
  const elkEdges = [];
  const stubOf = {};
  const innerLabel = label => (label ? [{ text: label, width: measure(label, F.innerEdge, 500) + 22, height: 24 }] : []);
  // A neighbour sits right if the service mostly calls it, left if it mostly calls the service (ties: its first link).
  // Links against that direction are laid out reversed (flipped) so they still leave the box on the neighbour's side.
  const votes = {};
  for (const l of links) {
    const a = isComp(l.from), b = isComp(l.to);
    const ext = a ? l.to : l.from;
    if (a === b || ext === svc.id) continue;
    const v = (votes[ext] = votes[ext] || { n: 0, first: a ? 1 : -1 });
    v.n += a ? 1 : -1;
  }
  const sideOf = Object.fromEntries(Object.entries(votes).map(([id, v]) => [id, Math.sign(v.n) || v.first]));
  const flipped = new Set();
  for (const l of links) {
    const a = isComp(l.from), b = isComp(l.to);
    const ext = a ? l.to : l.from;
    if (a && b) elkEdges.push({ id: `L${l.i}`, sources: [l.from], targets: [l.to], labels: innerLabel(l.dead && l.label ? `✕ ${l.label}` : l.label) });
    else if (a !== b && ext !== svc.id) {
      const comp = a ? l.from : l.to, right = sideOf[ext] > 0;
      // Links of one module to one neighbour leave the box at one port.
      const grp = groupById[nodeById[comp].group] ? nodeById[comp].group : null;
      const stub = grp ? `${right ? 'out' : 'in'}:${grp}:${ext}` : `${right ? 'out' : 'in'}${l.i}`;
      stubOf[l.i] = stub;
      if (a !== right) flipped.add(l.i);
      if (!elkNodes.some(n => n.id === stub)) elkNodes.push({ id: stub, width: 2, height: 2, layoutOptions: { 'elk.layered.layering.layerConstraint': right ? 'LAST_SEPARATE' : 'FIRST_SEPARATE' } });
      elkEdges.push({ id: `L${l.i}`, sources: [right ? comp : stub], targets: [right ? stub : comp] });
    }
  }
  const LAYERED = {
    'elk.algorithm': 'layered', 'elk.direction': 'RIGHT', 'elk.edgeRouting': 'ORTHOGONAL',
    'elk.spacing.nodeNode': '40', 'elk.layered.spacing.nodeNodeBetweenLayers': '90',
    'elk.spacing.edgeNode': '28', 'elk.spacing.edgeEdge': '18',
    'elk.layered.spacing.edgeNodeBetweenLayers': '28', 'elk.layered.spacing.edgeEdgeBetweenLayers': '18',
    'elk.spacing.edgeLabel': '4', 'elk.edgeLabels.placement': 'CENTER',
    'elk.layered.considerModelOrder.strategy': 'NODES_AND_EDGES',
    'elk.layered.nodePlacement.strategy': 'NETWORK_SIMPLEX',
  };
  // Modules are laid out on their own first, so each stays compact (as one piece: ELK would pack unconnected parts side
  // by side, pulling the frame stubs away from the frame); then they are placed as single nodes. A link that
  // crosses a module's frame is cut at the frame: inside it ends at a stub on the module's left (in) or right (out)
  // side, outside it starts at a port in the same place. The pieces are joined again afterwards.
  const modOf = id => (groupById[nodeById[id]?.group] ? nodeById[id].group : null);
  const modEdges = Object.fromEntries(groups.map(g => [g.id, []]));
  const modStubs = Object.fromEntries(groups.map(g => [g.id, []]));
  // Between modules (and from a module to one port) the links are bundled into one edge, so the layout stays compact.
  const topEdges = [];
  const bundles = {};
  const pieces = {}; // edge id -> { ms, mt, key }
  for (const e of elkEdges) {
    const [src, tgt] = [e.sources[0], e.targets[0]];
    const ms = modOf(src), mt = modOf(tgt);
    if (ms && ms === mt) { modEdges[ms].push(e); pieces[e.id] = { inside: ms }; continue; }
    const key = `${ms || src}>${mt || tgt}`;
    let b = bundles[key];
    if (!b) {
      b = bundles[key] = { id: `B${topEdges.length}`, n: 0 };
      if (ms) modStubs[ms].push({ id: `${b.id}:o`, width: 2, height: 2, layoutOptions: { 'elk.layered.layering.layerConstraint': 'LAST_SEPARATE' } });
      if (mt) modStubs[mt].push({ id: `${b.id}:i`, width: 2, height: 2, layoutOptions: { 'elk.layered.layering.layerConstraint': 'FIRST_SEPARATE' } });
      b.edge = { id: b.id, sources: [ms ? `${b.id}:o` : src], targets: [mt ? `${b.id}:i` : tgt], labels: [] };
      topEdges.push(b.edge);
    }
    b.n++;
    pieces[e.id] = { ms, mt, b: b.id };
    // The arrow label goes on the piece inside the source module (else inside the target, else on the bundle).
    if (ms) modEdges[ms].push({ id: `${e.id}:a`, sources: [src], targets: [`${b.id}:o`], labels: e.labels });
    if (mt) modEdges[mt].push({ id: `${e.id}:b`, sources: [`${b.id}:i`], targets: [tgt], labels: ms ? [] : e.labels });
    if (!ms && !mt) b.edge.labels = e.labels;
  }
  const modLayout = {};
  for (const g of groups) {
    const r = await new ELK().layout({
      id: g.id,
      layoutOptions: { ...LAYERED, 'elk.separateConnectedComponents': 'false', 'elk.padding': `[top=${GROUP.head},left=${GROUP.pad},bottom=${GROUP.pad},right=${GROUP.pad}]` },
      children: [...compsOf(g.id).map(compNode), ...modStubs[g.id]],
      edges: modEdges[g.id],
    });
    r.width = Math.max(r.width, measure(g.label, GROUP.font, 700) + 2 * GROUP.pad + 10);
    modLayout[g.id] = r;
    const pos = Object.fromEntries(r.children.map(n => [n.id, n]));
    elkNodes.push({
      id: g.id, width: r.width, height: r.height,
      layoutOptions: { 'elk.portConstraints': 'FIXED_POS' },
      ports: modStubs[g.id].map(st => {
        const out = st.id.endsWith(':o'), n = pos[st.id];
        return { id: st.id, width: 1, height: 1, x: out ? r.width : -1, y: n.y + n.height / 2, layoutOptions: { 'elk.port.side': out ? 'EAST' : 'WEST' } };
      }),
    });
  }
  // When every component sits in a module, the modules go on a grid (row by row in model order) and the bundles between
  // them run along the gutters. ELK layered would line the modules up in one long chain of layers.
  const gridLayout = () => {
    const cellOf = {};
    const pick = cols => {
      const rows = Math.ceil(groups.length / cols), cw = Array(cols).fill(0), rh = Array(rows).fill(0);
      groups.forEach((g, i) => {
        const r = modLayout[g.id], c = i % cols, w = Math.floor(i / cols);
        cw[c] = Math.max(cw[c], r.width); rh[w] = Math.max(rh[w], r.height);
      });
      const sum = a => a.reduce((x, y) => x + y, 0);
      return { cols, rows, cw, rh, score: Math.abs(Math.log((sum(cw) + (cols + 1) * 120) / (sum(rh) + (rows + 1) * 120) / 1.9)) };
    };
    let g = pick(1);
    for (let c = 2; c <= groups.length; c++) { const t = pick(c); if (t.score < g.score) g = t; }
    const { cols, rows, cw, rh } = g;
    groups.forEach((gr, i) => { cellOf[gr.id] = { c: i % cols, r: Math.floor(i / cols) }; });
    const portAt = {};
    for (const gr of groups) for (const n of modLayout[gr.id].children) if (/:[io]$/.test(n.id)) portAt[n.id] = { mod: gr.id, y: n.y + n.height / 2 };
    // Abstract routes first (which gutters, which lane), then the gutters are sized by their lanes.
    const vLanes = Array(cols + 1).fill(0), hLanes = Array(rows + 1).fill(0);
    const routes = topEdges.map(e => {
      const a = portAt[e.sources[0]], b = portAt[e.targets[0]];
      const ca = a && cellOf[a.mod], cb = b && cellOf[b.mod];
      const va = ca ? ca.c + 1 : 0, vb = cb ? cb.c : cols;
      const rt = { e, a, b, ca, cb, va, vb };
      if (va === vb) { if (a && b) rt.vl = vLanes[va]++; return rt; }
      const near = (cell, y) => (y < rh[cell.r] / 2 ? cell.r : cell.r + 1);
      rt.k = ca && cb ? (ca.r < cb.r ? ca.r + 1 : ca.r > cb.r ? ca.r : near(ca, a.y)) : ca ? near(ca, a.y) : near(cb, b.y);
      rt.hl = hLanes[rt.k]++;
      if (a) rt.al = vLanes[va]++;
      if (b) rt.bl = vLanes[vb]++;
      return rt;
    });
    const LANE = 12, gut = n => Math.max(90, n * LANE + 60);
    const vw = vLanes.map(gut), hw = hLanes.map(gut);
    const colX = [], rowY = [], vx = [], hy = [];
    let x = 0;
    for (let c = 0; c <= cols; c++) { vx.push(x); x += vw[c]; if (c < cols) { colX.push(x); x += cw[c]; } }
    let y = 0;
    for (let r = 0; r <= rows; r++) { hy.push(y); y += hw[r]; if (r < rows) { rowY.push(y); y += rh[r]; } }
    const W = x, H = y;
    const laneX = (v, j) => vx[v] + vw[v] / 2 + (j - (vLanes[v] - 1) / 2) * LANE;
    const laneY = (k, j) => hy[k] + hw[k] / 2 + (j - (hLanes[k] - 1) / 2) * LANE;
    const children = groups.map(gr => ({ id: gr.id, x: colX[cellOf[gr.id].c], y: rowY[cellOf[gr.id].r], width: modLayout[gr.id].width, height: modLayout[gr.id].height }));
    const modAt = Object.fromEntries(children.map(n => [n.id, n]));
    const edges = routes.map(({ e, a, b, va, vb, vl, k, hl, al, bl }) => {
      const pa = a && { x: modAt[a.mod].x + modAt[a.mod].width, y: modAt[a.mod].y + a.y };
      const pb = b && { x: modAt[b.mod].x, y: modAt[b.mod].y + b.y };
      let pts;
      if (va === vb) {
        if (!a) pts = [{ x: 0, y: pb.y }, pb];
        else if (!b) pts = [pa, { x: W, y: pa.y }];
        else pts = [pa, { x: laneX(va, vl), y: pa.y }, { x: laneX(va, vl), y: pb.y }, pb];
      } else {
        const ly = laneY(k, hl);
        pts = [
          ...(a ? [pa, { x: laneX(va, al), y: pa.y }, { x: laneX(va, al), y: ly }] : [{ x: 0, y: ly }]),
          ...(b ? [{ x: laneX(vb, bl), y: ly }, { x: laneX(vb, bl), y: pb.y }, pb] : [{ x: W, y: ly }]),
        ];
      }
      if (!a) children.push({ id: e.sources[0], x: 0, y: pts[0].y - 1, width: 2, height: 2 });
      if (!b) children.push({ id: e.targets[0], x: W - 2, y: pts[pts.length - 1].y - 1, width: 2, height: 2 });
      return { id: e.id, labels: [], sections: [{ startPoint: pts[0], bendPoints: pts.slice(1, -1), endPoint: pts[pts.length - 1] }] };
    });
    return { width: W, height: H, children, edges };
  };
  const inner = groups.length && comps.every(c => groupById[c.group]) ? gridLayout() : await new ELK().layout({
    id: 'root',
    layoutOptions: {
      ...LAYERED, 'elk.padding': '[top=50,left=0,bottom=50,right=0]', 'elk.json.edgeCoords': 'ROOT',
      // One graph even when parts are unconnected: packed apart, a part's frame stubs would sit mid-box.
      'elk.separateConnectedComponents': 'false',
      // Between modules the edges are bundles and the drawing is large: tighter channels.
      ...(groups.length ? {
        'elk.spacing.edgeEdge': '10', 'elk.layered.spacing.edgeEdgeBetweenLayers': '10',
        'elk.layered.spacing.nodeNodeBetweenLayers': '70', 'elk.spacing.nodeNode': '60',
      } : {}),
    },
    children: elkNodes,
    edges: topEdges,
  });
  const innerPos = Object.fromEntries(inner.children.map(n => [n.id, n]));
  const topEdge = Object.fromEntries(inner.edges.map(e => [e.id, e]));
  const modEdge = {};
  for (const g of groups) {
    const m = innerPos[g.id], r = modLayout[g.id];
    const off = p => ({ x: p.x + m.x, y: p.y + m.y });
    for (const n of r.children) innerPos[n.id] = { ...n, ...off(n) };
    for (const e of r.edges) {
      const sec = e.sections[0];
      modEdge[e.id] = { pts: [sec.startPoint, ...(sec.bendPoints || []), sec.endPoint].map(off), labels: (e.labels || []).map(lb => ({ ...lb, ...off(lb) })) };
    }
  }
  const secPts = e => { const sec = e.sections[0]; return [sec.startPoint, ...(sec.bendPoints || []), sec.endPoint]; };
  const innerEdge = {};
  const frameStubs = new Set(Object.values(stubOf));
  for (const e of elkEdges) {
    const pc = pieces[e.id];
    let pts, labels;
    if (pc.inside) ({ pts, labels } = modEdge[e.id]);
    else {
      const t = topEdge[pc.b];
      pts = [...(pc.ms ? modEdge[`${e.id}:a`].pts : []), ...secPts(t), ...(pc.mt ? modEdge[`${e.id}:b`].pts : [])];
      labels = pc.ms ? modEdge[`${e.id}:a`].labels : pc.mt ? modEdge[`${e.id}:b`].labels : t.labels;
    }
    // A link to a neighbour always reaches the box edge, wherever the layout put its stub.
    if (frameStubs.has(e.sources[0])) pts = [{ x: 0, y: pts[0].y }, ...pts];
    if (frameStubs.has(e.targets[0])) pts = [...pts, { x: inner.width, y: pts[pts.length - 1].y }];
    // Joined pieces meet at the frame: drop repeated points and the bends between collinear ones.
    const clean = [];
    for (const p of pts) {
      const q = clean[clean.length - 1], r = clean[clean.length - 2];
      if (q && Math.hypot(p.x - q.x, p.y - q.y) < 0.5) continue;
      if (q && r && ((Math.abs(r.x - q.x) < 0.5 && Math.abs(q.x - p.x) < 0.5) || (Math.abs(r.y - q.y) < 0.5 && Math.abs(q.y - p.y) < 0.5))) clean.pop();
      clean.push(p);
    }
    innerEdge[e.id] = { sections: [{ startPoint: clean[0], bendPoints: clean.slice(1, -1), endPoint: clean[clean.length - 1] }], labels };
  }

  // ---------- world geometry ----------
  const s = 900 / inner.width;
  const box = { x: 0, y: 0, w: inner.width * s, h: HEAD + inner.height * s };
  box.x2 = box.x + box.w; box.y2 = box.y + box.h; box.cx = box.x + box.w / 2;
  const toWorld = p => ({ x: box.x + p.x * s, y: box.y + HEAD + p.y * s });
  const port = {};
  for (const [i, stub] of Object.entries(stubOf)) {
    const n = innerPos[stub];
    const w = toWorld({ x: n.x, y: n.y + n.height / 2 });
    port[i] = { x: stub.startsWith('in') ? box.x : box.x2, y: w.y };
  }

  // External columns: distance from the box, left for producers, right for consumers.
  const place = {};
  const sizeOf = n => {
    const caption = n.dead ? (n.kind === 'database' ? '✕ unused' : `✕ unused${n.caption ? ` · ${n.caption}` : ''}`) : n.caption || '';
    const w = Math.max(measure(n.label, F.extName, 700), measure(caption, F.extCaption)) + (n.kind === 'database' ? 56 : 82);
    return { w: Math.max(w, 170), h: n.kind === 'database' ? 96 : 64 };
  };
  for (const l of links) {
    if (l.i in port) {
      const ext = isComp(l.from) ? l.to : l.from;
      place[ext] = place[ext] || { side: sideOf[ext], col: 1, ys: [] };
      place[ext].ys.push(port[l.i].y);
    }
  }
  for (let changed = true; changed;) {
    changed = false;
    for (const l of links) {
      for (const [a, b] of [[l.from, l.to], [l.to, l.from]]) {
        if (place[a] && !place[b] && nodeById[b] && !nodeById[b].parent && nodeById[b].kind !== 'idp') {
          place[b] = { side: place[a].side, col: place[a].col, anchor: a };
          changed = true;
        }
      }
    }
  }
  const rect = {};
  const labelW = l => (l.label ? measure(l.dead ? `✕ ${l.label}` : l.label, F.edge, 500) + (l.auth || l.type === 'schedule' ? 44 : 26) : 0);
  // Links between one neighbour and the box share the last straight piece; their distinct labels stack along it.
  const portLinksOf = {};
  for (const l of links) if (l.i in port) (portLinksOf[isComp(l.from) ? l.to : l.from] ||= []).push(l);
  const labelSlot = {};
  const stackH = {};
  for (const [ext, ls] of Object.entries(portLinksOf)) {
    const texts = [...new Set(ls.filter(l => l.label).map(l => l.label))];
    stackH[ext] = texts.length * 32;
    const seg = Math.max(0, ...ls.map(labelW)) + 40;
    for (const l of ls) labelSlot[l.i] = { seg, dy: (texts.indexOf(l.label) - (texts.length - 1) / 2) * 32 };
  }
  // Links between two neighbours (both ways) share one line; their distinct labels stack across it and the gap between
  // the nodes grows to fit the stack.
  const pairKey = (a, b) => [a, b].sort().join('\n');
  const pairTexts = {};
  for (const l of links) {
    if (!l.label || isComp(l.from) || isComp(l.to) || l.from === svc.id || l.to === svc.id) continue;
    const ts = (pairTexts[pairKey(l.from, l.to)] ||= []);
    if (!ts.includes(l.label)) ts.push(l.label);
  }
  const pairGap = (a, b) => (b && pairTexts[pairKey(a, b)]?.length > 1 ? pairTexts[pairKey(a, b)].length * 32 + 32 : 0);
  const pairDy = l => {
    const ts = pairTexts[pairKey(l.from, l.to)] || [];
    return (ts.indexOf(l.label) - (ts.length - 1) / 2) * 32;
  };
  const columns = {};
  for (const n of externals) {
    if (!place[n.id]) continue;
    const key = `${place[n.id].side}:${place[n.id].col}`;
    (columns[key] = columns[key] || []).push(n);
    rect[n.id] = sizeOf(n);
  }
  const linksBetween = (a, b) => links.filter(l => (l.from === a && l.to === b) || (l.from === b && l.to === a));
  for (const side of [1, -1]) {
    let edgeX = side > 0 ? box.x2 : box.x; // the facing edge of the previous column
    for (let col = 1; columns[`${side}:${col}`]; col++) {
      const nodes = columns[`${side}:${col}`];
      const lw = Math.max(0, ...nodes.flatMap(n => links.filter(l => (l.from === n.id || l.to === n.id) && l.i in port).map(labelW)));
      const gap = lw + 110;
      const face = edgeX + side * gap; // x of the side of these nodes that faces the box
      for (const n of nodes) {
        const r = rect[n.id];
        r.x = side > 0 ? face : face - r.w;
        const p = place[n.id];
        if (!p.anchor) r.want = p.ys.reduce((a, b) => a + b, 0) / p.ys.length;
      }
      // Nodes reached only through another external sit next to it, away from the box's middle.
      for (const n of nodes) {
        const p = place[n.id];
        if (!p.anchor) continue;
        const a = rect[p.anchor], dir = a.want < box.y + box.h / 2 ? -1 : 1;
        p.dir = dir;
        rect[n.id].want = a.want + dir * (a.h / 2 + rect[n.id].h / 2 + Math.max(CHAIN_GAP, pairGap(n.id, p.anchor))) + dir * 0.01;
      }
      nodes.sort((a, b) => rect[a.id].want - rect[b.id].want);
      let y = -Infinity;
      // A node takes the height of its label stack too, so stacks of neighbouring nodes do not meet.
      for (const n of nodes) {
        const r = rect[n.id], pad = Math.max(0, ((stackH[n.id] || 0) - r.h) / 2);
        r.y = Math.max(r.want - r.h / 2, y + pad);
        y = r.y + r.h + pad + Math.max(place[n.id].anchor || nodes[nodes.indexOf(n) + 1] && place[nodes[nodes.indexOf(n) + 1].id].anchor ? CHAIN_GAP : 30, pairGap(n.id, nodes[nodes.indexOf(n) + 1]?.id));
      }
      const shift = nodes.reduce((acc, n) => acc + (rect[n.id].want - rect[n.id].h / 2 - rect[n.id].y), 0) / nodes.length;
      nodes.forEach(n => { rect[n.id].y += shift; });
      // Keep the shifted column free of overlaps (shift can pull the first node up only).
      edgeX = side > 0 ? Math.max(...nodes.map(n => rect[n.id].x + rect[n.id].w)) : Math.min(...nodes.map(n => rect[n.id].x));
    }
  }
  // Identity providers not drawn in a column sit in a row above the box.
  const topIdps = idps.filter(n => !place[n.id]);
  if (topIdps.length) {
    const top = Math.min(box.y, ...Object.values(rect).filter(q => q.y !== undefined).map(q => q.y));
    const rs = topIdps.map(n => (rect[n.id] = sizeOf(n)));
    const gap = 260, total = rs.reduce((a, r) => a + r.w, 0) + gap * (rs.length - 1);
    let x = box.cx - total / 2;
    for (const r of rs) { r.x = x; r.y = top - 120 - r.h; x += r.w + gap; }
  }
  for (const r of Object.values(rect)) { r.x2 = r.x + r.w; r.y2 = r.y + r.h; r.cx = r.x + r.w / 2; r.cy = r.y + r.h / 2; }

  // ---------- render ----------
  const svg = document.getElementById('map');
  svg.innerHTML = '';
  const world = el('g', {}, svg);
  const layers = { boxBg: el('g', {}, world), outerEdges: el('g', {}, world), outerLabels: el('g', {}, world), nodes: el('g', {}, world), inner: null, overlay: null };
  const fades = [];
  const fade = (node, size, lo, hi, extra = {}) => fades.push({ el: node, size, lo, hi, ...extra });
  const pillRects = []; // outer link labels can sit outside every node: the overview fit includes them
  // Labels stop growing past LABEL_MAX px on screen; they shrink around their centre instead.
  const capped = [];
  const cap = (g, cx, cy, size) => capped.push({ g, cx, cy, size });
  const capLast = (g, size) => { const r = g.querySelector('rect'); cap(g, +r.getAttribute('x') + +r.getAttribute('width') / 2, +r.getAttribute('y') + +r.getAttribute('height') / 2, size); };
  const linkEls = {}; // link index -> [group]
  const nodeEls = {};
  const addLinkEl = (i, g) => { (linkEls[i] = linkEls[i] || []).push(g); g.dataset.link = i; g.classList.add('el', 'edge', `t-${links[i].type}`); if (links[i].dead) g.classList.add('dead'); };

  // Service box
  const boxG = el('g', { class: 'el box on', 'data-id': svc.id }, layers.boxBg);
  el('rect', { x: box.x, y: box.y, width: box.w, height: box.h, rx: 18, fill: '#0e1729', stroke: '#475569', 'stroke-width': 2, class: 'shape' }, boxG);
  el('path', { d: `M${box.x},${box.y + HEAD} H${box.x2}`, stroke: '#26324a', 'stroke-width': 1 }, boxG);
  const head = el('g', {}, boxG);
  text(head, box.x + 22, box.y + 33, svc.label, { size: 20, weight: 700, fill: '#f1f5f9' });
  text(head, box.x + 30 + measure(svc.label, 20, 700), box.y + 33, svc.caption || '', { size: 14, fill: '#94a3b8' });
  fade(head, 20, 6, 9, { outLo: 44, outHi: 70 });

  // Inner components
  layers.inner = el('g', { transform: `translate(${box.x},${box.y + HEAD}) scale(${s})` }, world);
  const innerGroupsG = el('g', {}, layers.inner);
  const innerEdgesG = el('g', {}, layers.inner);
  const innerNodesG = el('g', {}, layers.inner);
  const groupCovers = []; // drawn after the cards
  const coverEls = {};
  const coverNames = {}; // component id -> its line on the module cover
  // A module cover lights up with its components (flows, hover); with a flow on, so do their names on it.
  const markCovers = (cls, ids) => {
    for (const c of comps) if (c.group && ids.has(c.id)) {
      coverEls[c.group]?.classList.add(cls);
      if (cls === 'on') coverNames[c.id]?.classList.add('on');
    }
  };
  for (const gr of groups) {
    const p = innerPos[gr.id];
    const g = el('g', { class: `el node grp${gr.dead ? ' dead' : ''}`, 'data-id': gr.id, transform: `translate(${p.x},${p.y})` }, innerGroupsG);
    el('rect', { width: p.width, height: p.height, rx: 24, fill: '#101b31', style: 'fill-opacity: calc(0.55 * var(--dim, 1))', stroke: '#3b4d70', 'stroke-width': 2, 'stroke-dasharray': '10 7', class: 'shape' }, g);
    const t = el('g', {}, g);
    text(t, GROUP.pad, GROUP.pad + GROUP.font * 0.8, gr.label, { size: GROUP.font, weight: 700, fill: '#e2e8f0' });
    nodeEls[gr.id] = g;
    groupCovers.push([gr, p]);
  }
  for (const c of comps) {
    const p = innerPos[c.id];
    const g = el('g', { class: `el node${c.dead ? ' dead' : ''}`, 'data-id': c.id, transform: `translate(${p.x},${p.y})` }, innerNodesG);
    nodeEls[c.id] = g;
    drawCard(g, c, cards[c.id]);
  }
  // Module covers: while the cards are too small to read, a module shows a summary that fits its frame.
  const innerCoversG = el('g', {}, layers.inner);
  // A cover's text at title size tf: title, wrapped summary, then the members in as few columns as fit the width.
  const coverText = ([gr, p], tf) => {
    const w = p.width - 2 * GROUP.pad, h = p.height - 2 * GROUP.pad, bf = tf * 0.62, lh = bf * 1.35;
    if (measure(gr.label, tf, 700) > w) return null;
    const about = gr.summary || gr.description;
    const desc = about ? wrap(about, bf, w) : [];
    const names = compsOf(gr.id).map(c => `• ${c.label}`);
    const colW = Math.max(...names.map(t => measure(t, bf, 400)), 1) + bf * 1.5;
    for (let ncol = 1; ncol <= 3 && ncol * colW - bf * 1.5 <= w; ncol++) {
      const rows = desc.length + Math.ceil(names.length / ncol);
      if (tf * 1.35 + rows * lh <= h) return { tf, bf, lh, desc, names, ncol, colW };
    }
    return null;
  };
  // One font size for every cover: the largest at which every module's cover fits.
  let coverFont = 150;
  while (coverFont > 20 && !groupCovers.every(c => coverText(c, coverFont))) coverFont *= 0.96;
  for (const [gr, p] of groupCovers) {
    const outer = el('g', { class: 'el grp-cover', 'data-id': gr.id, transform: `translate(${p.x},${p.y})` }, innerCoversG);
    coverEls[gr.id] = outer;
    const g = el('g', {}, outer);
    el('rect', { width: p.width, height: p.height, rx: 24, fill: '#111c33', stroke: gr.dead ? DEAD : '#4b5e85', 'stroke-width': 3, 'stroke-dasharray': gr.dead ? '14 9' : null }, g);
    const ct = coverText([gr, p], coverFont);
    const { tf, bf, lh } = ct || { tf: coverFont, bf: coverFont * 0.62, lh: coverFont * 0.84 };
    let y = GROUP.pad + tf * 0.85;
    text(g, GROUP.pad, y, gr.label, { size: tf, weight: 700, fill: '#f1f5f9' });
    if (gr.dead) text(g, GROUP.pad + measure(gr.label, tf, 700) + tf * 0.4, y, '✕ UNUSED', { size: tf * 0.55, weight: 700, fill: DEAD, ls: 1.2 });
    y += tf * 0.5;
    if (ct) {
      ct.desc.forEach((t, k) => text(g, GROUP.pad, y + (k + 1) * lh, t, { size: bf, fill: '#cbd5e1' }));
      y += ct.desc.length * lh;
      const per = Math.ceil(ct.names.length / ct.ncol), members = compsOf(gr.id);
      ct.names.forEach((t, k) => {
        const n = text(g, GROUP.pad + Math.floor(k / per) * ct.colW, y + ((k % per) + 1) * lh, t, { size: bf, fill: '#7dd3fc' });
        n.classList.add('cn');
        coverNames[members[k].id] = n;
      });
    }
    // Visible until the card titles inside reach a readable size.
    fade(g, F.title * s, 0, 0.001, { outLo: 11, outHi: 16 });
  }

  for (const l of links) {
    const e = innerEdge[`L${l.i}`];
    if (!e) continue;
    const sec = e.sections[0];
    const pts = [sec.startPoint, ...(sec.bendPoints || []), sec.endPoint];
    if (flipped.has(l.i)) pts.reverse();
    const g = el('g', {}, innerEdgesG);
    addLinkEl(l.i, g);
    drawEdge(g, l, roundedPath(pts, 16), pts.slice(-2), { arrow: isComp(l.to), scale: 1 });
    if (e.labels?.[0]?.x !== undefined) {
      const lb = e.labels[0];
      const lg = el('g', {}, g);
      drawPill(lg, lb.x + lb.width / 2, lb.y + lb.height / 2, l, { size: F.innerEdge, h: 24, inner: true });
      fade(lg, F.innerEdge * s, 7, 10);
      cap(lg, lb.x + lb.width / 2, lb.y + lb.height / 2, F.innerEdge * s);
    }
  }

  // Overlay that summarises the service when zoomed out
  layers.overlay = el('g', { class: 'overlay', 'data-id': '__overlay' }, world);
  el('rect', { x: box.x + 1.5, y: box.y + HEAD, width: box.w - 3, height: box.h - HEAD - 1.5, rx: 16, fill: '#0e1729', 'fill-opacity': 0.94 }, layers.overlay);
  const ovText = el('g', {}, layers.overlay);
  const oc = box.y + HEAD + (box.h - HEAD) / 2;
  const descLines = wrap(svc.description || '', 22, box.w * 0.8);
  const oy = oc - (descLines.length * 30 + 100) / 2;
  text(ovText, box.cx, oy + 36, svc.label, { size: 48, weight: 700, anchor: 'middle', fill: '#f8fafc' });
  text(ovText, box.cx, oy + 72, svc.caption || '', { size: 22, anchor: 'middle', fill: '#94a3b8' });
  descLines.forEach((line, k) => text(ovText, box.cx, oy + 120 + k * 30, line, { size: 22, anchor: 'middle', fill: '#cbd5e1' }));
  text(ovText, box.cx, oy + 140 + descLines.length * 30, `${comps.length} components${groups.length ? ` in ${groups.length} modules` : ''} inside · zoom in to open`, { size: 19, anchor: 'middle', fill: '#7dd3fc' });

  // External nodes
  for (const n of externals) {
    const r = rect[n.id];
    if (!r || r.x === undefined) continue;
    const g = el('g', { class: `el node ext${n.dead ? ' dead' : ''}`, 'data-id': n.id }, layers.nodes);
    nodeEls[n.id] = g;
    drawExternal(g, n, r);
  }

  // Outer edges; their labels go to a layer above every line, so no other edge crosses them.
  const labelG = l => { const w = el('g', {}, layers.outerLabels); addLinkEl(l.i, w); return el('g', {}, w); };
  const inboundPortArrows = [];
  const around = [];
  for (const l of links) {
    const g = el('g', {}, layers.outerEdges);
    if (l.i in port) {
      const ext = isComp(l.from) ? l.to : l.from;
      const r = rect[ext];
      const p = port[l.i];
      const right = p.x === box.x2;
      const nodeY = r.cy;
      const faceX = right ? r.x : r.x2;
      const { seg, dy } = labelSlot[l.i];
      const S = { x: faceX + (right ? -seg : seg), y: nodeY };
      const k = Math.abs(S.x - p.x) / 2;
      const outbound = isComp(l.from);
      const dir = right ? 1 : -1; // away from the box
      const b = outbound ? { x: faceX, y: nodeY } : p;
      const d = outbound
        ? `M${p.x},${p.y} C${p.x + dir * k},${p.y} ${S.x - dir * k},${S.y} ${S.x},${S.y} L${faceX},${nodeY}`
        : `M${faceX},${nodeY} L${S.x},${S.y} C${S.x - dir * k},${S.y} ${p.x + dir * k},${p.y} ${p.x},${p.y}`;
      addLinkEl(l.i, g);
      drawEdge(g, l, d, [outbound ? S : { x: p.x + dir * 10, y: p.y }, b], { arrow: outbound, scale: 1.1 });
      if (!outbound && TYPE[l.type].arrow) {
        const ah = arrowHead(g, p, { x: p.x + dir * 10, y: p.y }, TYPE[l.type].color, 13);
        inboundPortArrows.push(ah);
      }
      if (l.label) {
        const lg = labelG(l);
        drawPill(lg, (S.x + faceX) / 2, nodeY + dy, l, { size: F.edge, h: 26 });
        fade(lg, F.edge, 6, 9);
        capLast(lg, F.edge);
      }
    } else if (!isComp(l.from) && !isComp(l.to)) {
      addLinkEl(l.i, g);
      if (l.from === svc.id || l.to === svc.id) {
        // Auth: the identity provider above the box.
        const r = rect[l.from === svc.id ? l.to : l.from];
        const toBox = l.to === svc.id;
        const off = Math.max(labelW(l) / 2 + 30, 150);
        const P = topIdps.length > 1
          ? { x: clamp(r.cx + (toBox ? -30 : 30), box.x + 40, box.x2 - 40), y: box.y }
          : { x: box.cx + (toBox ? -off : off), y: box.y };
        const A = { x: r.cx + (toBox ? -30 : 30), y: r.y2 };
        const [from, to] = toBox ? [A, P] : [P, A];
        const k = Math.abs(to.y - from.y) / 2;
        const d = `M${from.x},${from.y} C${from.x},${from.y + (toBox ? k : -k)} ${to.x},${to.y + (toBox ? -k : k)} ${to.x},${to.y}`;
        drawEdge(g, l, d, [{ x: to.x, y: to.y + (toBox ? -10 : 10) }, to], { arrow: true, scale: 1.1 });
        const lg = labelG(l);
        drawPill(lg, (from.x + to.x) / 2 + (toBox ? -labelW(l) / 2 - 10 : labelW(l) / 2 + 10), (from.y + to.y) / 2, l, { size: F.edge, h: 26 });
        fade(lg, F.edge, 6, 9);
        capLast(lg, F.edge);
      } else {
        const ra = rect[l.from], rb = rect[l.to];
        if (!(ra.x < rb.x2 && rb.x < ra.x2)) {
          // Neighbours on opposite sides: round the box above or below it, not through it.
          // Above or below, whichever line crosses fewer nodes (identity providers sit above); ties go to the nearer side.
          const crowd = y => Object.entries(rect).filter(([id, q]) => id !== l.from && id !== l.to && q.x !== undefined && q.y < y + 34 && q.y2 > y - 34).length
            + (y < box.y ? topIdps.length : 0);
          const [up, dn] = [crowd(box.y - 46), crowd(box.y2 + 46)];
          const above = up < dn || (up === dn && (ra.cy + rb.cy) / 2 < box.y + box.h / 2);
          const y = above ? box.y - 46 : box.y2 + 46;
          const ax = ra.cx < box.cx ? ra.x2 : ra.x, bx = rb.cx < box.cx ? rb.x2 : rb.x;
          const sa = ax < box.cx ? 1 : -1, sb = bx < box.cx ? 1 : -1;
          const pts = [{ x: ax, y: ra.cy }, { x: ax + sa * 34, y: ra.cy }, { x: ax + sa * 34, y }, { x: bx + sb * 34, y }, { x: bx + sb * 34, y: rb.cy }, { x: bx, y: rb.cy }];
          drawEdge(g, l, roundedPath(pts, 24), pts.slice(-2), { arrow: true, scale: 1.1 });
          if (l.label) {
            const lg = labelG(l);
            drawPill(lg, box.cx, y, l, { size: F.edge, h: 26 });
            fade(lg, F.edge, 6, 9);
            capLast(lg, F.edge);
          }
          continue;
        }
        const down = ra.y2 <= rb.y;
        const lo = down ? ra.y2 : rb.y2, hi = down ? rb.y : ra.y;
        const blocked = (ra.y2 <= rb.y || rb.y2 <= ra.y) && Object.entries(rect).some(([id, q]) => id !== l.from && id !== l.to && q.x !== undefined
          && q.x < Math.min(ra.x2, rb.x2) && q.x2 > Math.max(ra.x, rb.x) && q.y < hi && q.y2 > lo);
        if (blocked) {
          // Other nodes sit between them in the column: go round on the side away from the box.
          const out = ra.cx < box.cx ? -1 : 1;
          // Opposite links between the same pair (and any others round the same side) take their own lane.
          const lo2 = Math.min(ra.cy, rb.cy), hi2 = Math.max(ra.cy, rb.cy);
          const lane = around.filter(a => a.out === out && a.lo < hi2 && a.hi > lo2).length;
          around.push({ out, lo: lo2, hi: hi2 });
          const x = (out < 0 ? Math.min(ra.x, rb.x) - 46 : Math.max(ra.x2, rb.x2) + 46) + out * lane * 18;
          const A = { x: out < 0 ? ra.x : ra.x2, y: ra.cy + lane * 10 }, B = { x: out < 0 ? rb.x : rb.x2, y: rb.cy + lane * 10 };
          const dy = Math.sign(B.y - A.y) * 24;
          const d = `M${A.x},${A.y} H${x - out * 24} Q${x},${A.y} ${x},${A.y + dy} V${B.y - dy} Q${x},${B.y} ${x - out * 24},${B.y} H${B.x}`;
          drawEdge(g, l, d, [{ x: B.x + out * 10, y: B.y }, B], { arrow: true, scale: 1.1 });
          if (l.label) {
            const lg = labelG(l);
            drawPill(lg, x + out * (labelW(l) / 2 - 12), (A.y + B.y) / 2 + lane * 34, l, { size: F.edge, h: 26 });
            fade(lg, F.edge, 6, 9);
            capLast(lg, F.edge);
          }
          continue;
        }
        if (ra.y2 <= rb.y || rb.y2 <= ra.y) {
          const x = (Math.max(ra.x, rb.x) + Math.min(ra.x2, rb.x2)) / 2;
          const A = { x, y: down ? ra.y2 : ra.y }, B = { x, y: down ? rb.y : rb.y2 };
          drawEdge(g, l, `M${A.x},${A.y} L${B.x},${B.y}`, [{ x, y: B.y + (down ? -10 : 10) }, B], { arrow: true, scale: 1.1 });
          if (l.label) {
            const lg = labelG(l);
            drawPill(lg, x, (A.y + B.y) / 2 + pairDy(l), l, { size: F.edge, h: 26 });
            fade(lg, F.edge, 6, 9);
            capLast(lg, F.edge);
          }
          if (!g.childNodes.length) g.remove();
          continue;
        }
        const leftToRight = ra.cx < rb.cx;
        const A = { x: leftToRight ? ra.x2 : ra.x, y: ra.cy }, B = { x: leftToRight ? rb.x : rb.x2, y: rb.cy };
        const k = Math.abs(B.x - A.x) / 2 * (leftToRight ? 1 : -1);
        drawEdge(g, l, `M${A.x},${A.y} C${A.x + k},${A.y} ${B.x - k},${B.y} ${B.x},${B.y}`, [{ x: B.x - Math.sign(k) * 10, y: B.y }, B], { arrow: true, scale: 1.1 });
        if (l.label) {
          const lg = labelG(l);
          drawPill(lg, (A.x + B.x) / 2, (A.y + B.y) / 2 + pairDy(l), l, { size: F.edge, h: 26 });
          fade(lg, F.edge, 6, 9);
        capLast(lg, F.edge);
        }
      }
    }
    if (!g.childNodes.length) g.remove();
  }
  layers.outerEdges.after(layers.inner); // inner content above the box background, below the overlay
  world.appendChild(layers.overlay);
  world.appendChild(layers.nodes);

  // ---------- drawing helpers ----------
  function cardLayout(c) {
    const pad = 20, inner = CARD_W - pad * 2 - 8;
    const lines = [];
    let y = pad + 12;
    lines.push({ kind: 'tag', y });
    y += 34;
    lines.push({ kind: 'title', y, text: c.label });
    y += 28;
    if (c.summary) { lines.push({ kind: 'summary', y, text: c.summary }); y += 10; }
    const details = (c.details || []).flatMap(d => wrap(d, F.detail, inner - 14).map((t, k) => ({ t, first: k === 0 })));
    if (details.length) {
      y += 14;
      lines.push({ kind: 'divider', y });
      y += 8;
      for (const d of details) { y += 22; lines.push({ kind: 'detail', y, text: d.t, bullet: d.first }); }
    }
    return { lines, h: y + pad };
  }

  function drawCard(g, c, card) {
    const k = KIND[c.kind] || KIND.service;
    el('rect', { width: CARD_W, height: card.h, rx: 14, fill: '#121c30', stroke: '#2c3a55', 'stroke-width': 1.5, class: 'shape' }, g);
    el('rect', { x: 0, y: 14, width: 4, height: card.h - 28, rx: 2, fill: k.color }, g);
    const x = 24;
    for (const ln of card.lines) {
      if (ln.kind === 'tag') {
        const tg = el('g', {}, g);
        text(tg, x, ln.y, k.tag, { size: F.tag, weight: 700, fill: k.color, ls: 1.2 });
        let ax = x + measure(k.tag, F.tag, 700) + 14 + k.tag.length * 1.2;
        if (c.dead) {
          text(tg, ax, ln.y, '✕ UNUSED', { size: F.tag, weight: 700, fill: DEAD, ls: 1.2 });
          ax += measure('✕ UNUSED', F.tag, 700) + 22;
        }
        if (authOf[c.id]) {
          icon(tg, 'lock', ax + 6, ln.y - 5, TYPE.auth.color, 1.1);
          text(tg, ax + 16, ln.y, [...authOf[c.id]].join(' · ').toUpperCase(), { size: F.tag, weight: 700, fill: TYPE.auth.color, ls: 1.2 });
        }
        fade(tg, F.tag * s, 7, 10);
      } else if (ln.kind === 'title') {
        const size = Math.min(F.title, F.title * (CARD_W - x - 16) / measure(ln.text, F.title, 700));
        fade(text(g, x, ln.y, ln.text, { size, weight: 700, fill: '#f8fafc' }), F.title * s, 6.5, 9.5);
      }
      else if (ln.kind === 'summary') fade(text(g, x, ln.y, ln.text, { size: F.summary, fill: '#94a3b8' }), F.summary * s, 7, 10);
      else if (ln.kind === 'divider') el('path', { d: `M${x},${ln.y} H${CARD_W - 20}`, stroke: '#2c3a55' }, g);
      else if (ln.kind === 'detail') {
        const dg = el('g', {}, g);
        if (ln.bullet) el('circle', { cx: x + 3, cy: ln.y - 4.5, r: 2.2, fill: '#64748b' }, dg);
        text(dg, x + 14, ln.y, ln.text, { size: F.detail, fill: '#cbd5e1' });
        fade(dg, F.detail * s, 8, 10.5);
        const bar = el('rect', { x: x + 14, y: ln.y - 10, width: Math.max(20, measure(ln.text, F.detail) * 0.96), height: 8, rx: 4, fill: '#24324d' }, g);
        fade(bar, F.detail * s, -2, -1, { outLo: 6.3, outHi: 8 });
      }
    }
  }

  function drawExternal(g, n, r) {
    const k = KIND[n.kind] || KIND.system;
    if (n.kind === 'database') {
      const ry = 13;
      el('path', { d: `M${r.x},${r.y + ry} A${r.w / 2},${ry} 0 0 1 ${r.x2},${r.y + ry} V${r.y2 - ry} A${r.w / 2},${ry} 0 0 1 ${r.x},${r.y2 - ry} Z`, fill: k.fill, stroke: k.color, 'stroke-width': 2, class: 'shape' }, g);
      el('ellipse', { cx: r.cx, cy: r.y + ry, rx: r.w / 2, ry, fill: '#2a1f55', stroke: k.color, 'stroke-width': 2 }, g);
      fade(text(g, r.cx, r.y + 56, n.label, { size: F.extName, weight: 700, anchor: 'middle', fill: '#f5f3ff' }), F.extName, 5, 8);
      fade(text(g, r.cx, r.y + 76, n.dead ? '✕ unused' : n.caption || '', { size: F.extCaption, anchor: 'middle', fill: n.dead ? DEAD : '#c4b5fd' }), F.extCaption, 5, 8);
      return;
    }
    const rx = n.kind === 'queue' ? r.h / 2 : 12;
    el('rect', { x: r.x, y: r.y, width: r.w, height: r.h, rx, fill: k.fill, stroke: k.color, 'stroke-width': 2, 'stroke-dasharray': n.kind === 'idp' ? '6 4' : null, class: 'shape' }, g);
    const ix = r.x + (n.kind === 'queue' ? 34 : 30);
    el('circle', { cx: ix, cy: r.cy, r: 17, fill: k.color, style: 'fill-opacity: calc(0.14 * var(--dim, 1))' }, g);
    icon(g, n.kind, ix, r.cy, k.color, 1.05);
    fade(text(g, ix + 28, r.y + 28, n.label, { size: F.extName, weight: 700, fill: '#f8fafc' }), F.extName, 5, 8);
    fade(text(g, ix + 28, r.y + 48, n.dead ? `✕ unused${n.caption ? ` · ${n.caption}` : ''}` : n.caption || '', { size: F.extCaption, fill: n.dead ? DEAD : '#94a3b8' }), F.extCaption, 5, 8);
  }

  function drawEdge(g, l, d, tail, { arrow, scale }) {
    const t = TYPE[l.type];
    el('path', { d, class: 'hit', fill: 'none', stroke: 'transparent', 'stroke-width': 18 }, g);
    // A plain wide stroke, not a blur filter: a filter region scales with the zoom and Chrome drops it at deep zoom (flicker).
    el('path', { d, class: 'halo', fill: 'none', 'stroke-width': 11, 'stroke-linecap': 'round', 'vector-effect': 'non-scaling-stroke' }, g);
    if (t.pipe) {
      el('path', { d, fill: 'none', stroke: l.dead ? DEAD : t.color, 'stroke-width': t.width, 'stroke-dasharray': l.dead ? '6 8' : null }, g);
      el('path', { d, class: 'main', fill: 'none', stroke: BG, 'stroke-width': t.width - 5 }, g);
      return;
    }
    const color = l.dead ? DEAD : t.color;
    el('path', { d, class: 'main', fill: 'none', stroke: color, 'stroke-width': t.width, 'stroke-dasharray': l.dead ? '2 9' : t.dash, 'stroke-linecap': l.dead || t.dash ? 'round' : 'butt' }, g);
    if (arrow && t.arrow) arrowHead(g, tail[1], tail[0], color, 11 * scale + t.width);
  }

  function drawPill(g, cx, cy, l, { size, h, inner }) {
    const t = TYPE[l.type];
    const badge = l.auth ? 'lock' : l.type === 'schedule' ? 'clock' : null;
    const label = l.dead ? `✕ ${l.label}` : l.label;
    const tw = measure(label, size, 500);
    const w = tw + 22 + (badge ? 22 : 0);
    if (!inner) pillRects.push({ x: cx - w / 2, y: cy - h / 2, x2: cx + w / 2, y2: cy + h / 2 });
    el('rect', { x: cx - w / 2, y: cy - h / 2, width: w, height: h, rx: h / 2, fill: BG, stroke: l.dead ? DEAD : l.auth ? TYPE.auth.color : t.color, 'stroke-width': l.auth || l.dead ? 1.8 : 1.2, style: `stroke-opacity: calc(${l.auth || l.dead ? 1 : 0.7} * var(--dim, 1))`, 'stroke-dasharray': l.dead ? '4 4' : null }, g);
    if (badge) icon(g, badge, cx - w / 2 + 18, cy, badge === 'lock' ? TYPE.auth.color : t.color, 1.05);
    text(g, cx - w / 2 + 11 + (badge ? 22 : 0), cy + size * 0.36, label, { size, weight: 500, fill: l.dead ? '#fecaca' : '#e2e8f0' });
  }

  // ---------- view (pan / zoom) ----------
  const view = { x: 0, y: 0, k: 1 };
  const all = [...Object.values(rect).filter(r => r.x !== undefined), ...pillRects];
  const bounds = {
    x: Math.min(box.x, ...all.map(r => r.x)), y: Math.min(box.y, ...all.map(r => r.y)),
    x2: Math.max(box.x2, ...all.map(r => r.x2)), y2: Math.max(box.y2, ...all.map(r => r.y2)),
  };
  const viewport = () => {
    const top = document.getElementById('bar').getBoundingClientRect().bottom + 12;
    const lg = document.getElementById('legend');
    const bottom = lg.classList.contains('collapsed') ? innerHeight - 14 : lg.getBoundingClientRect().top - 8;
    return { x: 24, y: top, w: innerWidth - 48 - (panelOpen() ? 380 : 0), h: bottom - top - 12 };
  };
  const fitK = b => { const v = viewport(); return Math.min(v.w / (b.x2 - b.x), v.h / (b.y2 - b.y)); };
  const presets = () => {
    const k1 = fitK(bounds) * 0.96;
    const k2 = fitK({ x: box.x, y: box.y, x2: box.x2, y2: box.y2 }) * 0.97;
    // Details: at least readable cards (title ≥ 24px, past the module covers), at most 22px detail text.
    return { 1: k1, 2: k2, 3: Math.min(Math.max(k2 * 2.1, 14 / (F.detail * s)), 22 / (F.detail * s)) };
  };
  const kMin = () => presets()[1] * 0.5;
  const kMax = () => 40 / (F.detail * s);

  let raf = 0;
  const render = () => { if (!raf) raf = requestAnimationFrame(draw); };
  let shownLevel = 0, stillTimer = 0;
  const drawn = {};
  function draw() {
    raf = 0;
    // Read the layout before writing anything: a read after the writes forces a layout of the whole map every frame.
    const P = presets();
    if (view.k !== drawn.k || view.x !== drawn.x || view.y !== drawn.y) {
      svg.classList.add('moving');
      clearTimeout(stillTimer);
      stillTimer = setTimeout(() => svg.classList.remove('moving'), 250);
      Object.assign(drawn, view);
    }
    world.setAttribute('transform', `translate(${view.x},${view.y}) scale(${view.k})`);
    const gs = 28 * view.k;
    svg.style.backgroundSize = `${gs}px ${gs}px`;
    svg.style.backgroundPosition = `${view.x}px ${view.y}px`;
    for (const f of fades) {
      const px = f.size * view.k;
      let o = smooth(px, f.lo, f.hi);
      if (f.outLo) o *= 1 - smooth(px, f.outLo, f.outHi);
      o = Math.round(o * 50) / 50;
      if (o !== f.last) { f.el.style.opacity = o; f.el.style.visibility = o < 0.02 ? 'hidden' : ''; f.last = o; }
    }
    // Overlay progress between the overview (0) and the components level (1).
    const t = Math.log(view.k / P[1]) / Math.log(P[2] / P[1]);
    const ov = activeFlow ? 0 : 1 - smooth(t, 0.2, 0.5);
    ovText.style.opacity = 1 - smooth(t, 0.12, 0.32);
    for (const c of particles) {
      const r = clamp(4 / view.k, 1.5, 12) / c.scale;
      c.setAttribute('r', r);
      c.setAttribute('stroke-width', r * 1.5);
    }
    for (const c of capped) {
      const f = Math.round(Math.min(1, LABEL_MAX / (c.size * view.k)) * 100) / 100;
      if (f !== c.f) { c.g.setAttribute('transform', f === 1 ? '' : `translate(${c.cx},${c.cy}) scale(${f}) translate(${-c.cx},${-c.cy})`); c.f = f; }
    }
    layers.overlay.style.opacity = ov;
    layers.overlay.style.pointerEvents = ov > 0.5 ? 'auto' : 'none';
    inboundPortArrows.forEach(a => { a.style.opacity = ov; });
    drawMinimap();
    const lvl = levelOf(P);
    if (lvl !== shownLevel) document.querySelectorAll('[data-level]').forEach(b => b.classList.toggle('active', +b.dataset.level === lvl));
    shownLevel = lvl;
  }
  // Minimap: the whole map in miniature, the visible part cut out of a dark veil; click or drag it to move there.
  const mini = document.getElementById('minimap'), miniSvg = document.getElementById('minimap-svg');
  const mb = { x: bounds.x, y: bounds.y, w: bounds.x2 - bounds.x, h: bounds.y2 - bounds.y };
  const miniK = Math.min(340 / mb.w, 230 / mb.h);
  // Very wide or tall services get empty margins rather than a sliver of a map.
  for (const [pos, len, min] of [['x', 'w', 200], ['y', 'h', 150]]) {
    const extra = Math.max(0, min / miniK - mb[len]);
    mb[pos] -= extra / 2;
    mb[len] += extra;
  }
  miniSvg.setAttribute('width', Math.round(mb.w * miniK));
  miniSvg.setAttribute('height', Math.round(mb.h * miniK));
  miniSvg.setAttribute('viewBox', `${mb.x} ${mb.y} ${mb.w} ${mb.h}`);
  const miniRect = (x, y, w, h, fill, extra = {}) => el('rect', { x, y, width: w, height: h, rx: 6 / miniK, fill, ...extra }, miniSvg);
  miniRect(box.x, box.y, box.w, box.h, '#111a2e', { stroke: '#475569', 'stroke-width': 1, 'vector-effect': 'non-scaling-stroke' });
  for (const gr of groups) {
    const n = innerPos[gr.id], a = toWorld(n);
    miniRect(a.x, a.y, n.width * s, n.height * s, '#18233a');
  }
  const miniNodes = {};
  for (const c of comps) {
    const n = innerPos[c.id], a = toWorld(n);
    miniNodes[c.id] = miniRect(a.x, a.y, n.width * s, n.height * s, (KIND[c.kind] || KIND.service).color, { 'fill-opacity': 0.55, class: 'mn' });
  }
  for (const n of model.nodes) {
    const r = rect[n.id];
    if (r && r.x !== undefined && !isComp(n.id)) miniNodes[n.id] = miniRect(r.x, r.y, r.w, r.h, (KIND[n.kind] || KIND.system).color, { 'fill-opacity': 0.7, class: 'mn' });
  }
  const miniFlowG = el('g', { class: 'mini-flow' }, miniSvg);
  const miniInnerT = `translate(${box.x},${box.y + HEAD}) scale(${s})`;
  // The active flow on the minimap: its links in the flow colour, its nodes lit, everything else dimmed.
  const miniFlow = () => {
    miniFlowG.replaceChildren();
    miniSvg.classList.toggle('flowing', !!activeFlow);
    Object.values(miniNodes).forEach(n => n.classList.remove('on'));
    if (!activeFlow) return;
    const f = flowById[activeFlow];
    miniSvg.style.setProperty('--flow', f.color);
    for (const l of links.filter(x => x.flows.includes(activeFlow))) {
      for (const g of linkEls[l.i] || []) {
        const path = g.querySelector('.main');
        if (!path) continue;
        el('path', { d: path.getAttribute('d'), transform: g.closest('g[transform*="scale"]') === layers.inner ? miniInnerT : null }, miniFlowG);
      }
      [l.from, l.to].forEach(id => miniNodes[id]?.classList.add('on'));
    }
  };
  const miniVeil = el('path', { class: 'veil' }, miniSvg);
  const miniVp = el('rect', { class: 'vp', rx: 3 / miniK }, miniSvg);
  // The map and zoom buttons sit just above the legend, whose height depends on the window width.
  const placeCorner = () => {
    const lg = document.getElementById('legend');
    // A collapsed legend is a small button on the left, so the corner and the panel go down to the edge.
    const collapsed = lg.classList.contains('collapsed');
    document.getElementById('corner').style.bottom = collapsed ? '14px' : `${innerHeight - lg.getBoundingClientRect().top + 10}px`;
    document.getElementById('panel').style.bottom = collapsed ? '14px' : `${innerHeight - lg.getBoundingClientRect().top + 8}px`;
  };
  function drawMinimap() {
    if (mini.classList.contains('collapsed')) return;
    const x = -view.x / view.k, y = -view.y / view.k, w = innerWidth / view.k, h = innerHeight / view.k;
    const o = { x: Math.min(mb.x, x) - 1, y: Math.min(mb.y, y) - 1, x2: Math.max(mb.x + mb.w, x + w) + 1, y2: Math.max(mb.y + mb.h, y + h) + 1 };
    miniVeil.setAttribute('d', `M${o.x},${o.y}H${o.x2}V${o.y2}H${o.x}Z M${x},${y}h${w}v${h}h${-w}Z`);
    for (const [a, v] of Object.entries({ x, y, width: w, height: h })) miniVp.setAttribute(a, v);
  }
  const setMinimap = open => {
    mini.classList.toggle('collapsed', !open);
    localStorage.setItem('viz.minimap', open ? '1' : '0');
    render();
  };
  setMinimap(localStorage.getItem('viz.minimap') === '1');
  document.getElementById('minimap-toggle').onclick = () => setMinimap(mini.classList.contains('collapsed'));
  const miniMoveTo = e => {
    const p = new DOMPoint(e.clientX, e.clientY).matrixTransform(miniSvg.getScreenCTM().inverse());
    const v = viewport();
    cancelAnimationFrame(anim);
    setView(v.x + v.w / 2 - p.x * view.k, v.y + v.h / 2 - p.y * view.k, view.k);
  };
  miniSvg.addEventListener('pointerdown', e => { miniSvg.setPointerCapture(e.pointerId); miniMoveTo(e); });
  miniSvg.addEventListener('pointermove', e => { if (miniSvg.hasPointerCapture(e.pointerId)) miniMoveTo(e); });
  miniSvg.addEventListener('wheel', e => { e.preventDefault(); const v = viewport(); zoomAt(v.x + v.w / 2, v.y + v.h / 2, Math.exp(-clamp(e.deltaY, -120, 120) * 0.003)); }, { passive: false });

  const levelOf = p => (view.k < Math.sqrt(p[1] * p[2]) ? 1 : view.k < Math.sqrt(p[2] * p[3]) ? 2 : 3);
  const currentLevel = () => levelOf(presets());
  const setView = (x, y, k) => { view.k = clamp(k, kMin(), kMax()); view.x = x; view.y = y; render(); };
  const zoomAt = (sx, sy, factor) => {
    const k = clamp(view.k * factor, kMin(), kMax());
    setView(sx - (sx - view.x) * (k / view.k), sy - (sy - view.y) * (k / view.k), k);
  };
  let anim = 0;
  const flyTo = (cx, cy, k, ms = 750) => {
    cancelAnimationFrame(anim);
    const v = viewport();
    const sx = v.x + v.w / 2, sy = v.y + v.h / 2;
    const from = { cx: (sx - view.x) / view.k, cy: (sy - view.y) / view.k, lk: Math.log(view.k) };
    const to = { cx, cy, lk: Math.log(clamp(k, kMin(), kMax())) };
    const t0 = performance.now();
    const step = now => {
      const t = Math.min(1, (now - t0) / ms);
      const e = t < 0.5 ? 4 * t * t * t : 1 - (-2 * t + 2) ** 3 / 2;
      const kk = Math.exp(from.lk + (to.lk - from.lk) * e);
      const ccx = from.cx + (to.cx - from.cx) * e, ccy = from.cy + (to.cy - from.cy) * e;
      view.k = kk; view.x = sx - ccx * kk; view.y = sy - ccy * kk;
      draw();
      if (t < 1) anim = requestAnimationFrame(step);
    };
    anim = requestAnimationFrame(step);
  };
  const flyToLevel = lvl => {
    const p = presets();
    if (lvl === 1) flyTo((bounds.x + bounds.x2) / 2, (bounds.y + bounds.y2) / 2, p[1]);
    else if (lvl === 2) flyTo(box.cx, (box.y + box.y2) / 2, p[2]);
    else {
      const sel = selected && isComp(selected) ? innerPos[selected] : null;
      const c = sel ? toWorld({ x: sel.x + sel.width / 2, y: sel.y + sel.height / 2 }) : { x: box.cx, y: (box.y + box.y2) / 2 };
      flyTo(c.x, c.y, p[3]);
    }
  };
  const flyToNode = id => {
    if (isComp(id) || groupById[id]) {
      const n = innerPos[id];
      const a = toWorld({ x: n.x, y: n.y }), b = toWorld({ x: n.x + n.width, y: n.y + n.height });
      const fit = fitK({ x: a.x, y: a.y, x2: b.x, y2: b.y });
      flyTo((a.x + b.x) / 2, (a.y + b.y) / 2, groupById[id] ? Math.min(fit * 0.92, kMax()) : Math.max(presets()[3], Math.min(fit * 0.5, kMax())));
    } else if (rect[id]) {
      const r = rect[id];
      flyTo(r.cx, r.cy, Math.max(view.k, presets()[1] * 1.6));
    }
  };

  // Wheel zooms by default. A gesture switches to panning once it moves sideways, which a trackpad does within a few
  // frames; the zoom those frames made is undone. Fractional deltas tell nothing: a smooth-scrolling mouse wheel has
  // them too. Pinch arrives as ctrl+wheel (Chrome/Firefox) or gesture events (Safari).
  let wheelPans = false, lastWheel = 0, gestureView = null;
  const looksLikeTrackpad = e => e.deltaMode === 0 && e.deltaX !== 0;
  svg.addEventListener('wheel', e => {
    e.preventDefault();
    cancelAnimationFrame(anim);
    if (e.timeStamp - lastWheel > 250) {
      wheelPans = false;
      gestureView = { ...view };
    }
    lastWheel = e.timeStamp;
    if (!e.ctrlKey && !wheelPans && looksLikeTrackpad(e)) {
      wheelPans = true;
      if (gestureView) setView(gestureView.x, gestureView.y, gestureView.k);
    }
    const unit = e.deltaMode === 1 ? 18 : e.deltaMode === 2 ? innerHeight : 1;
    if (e.ctrlKey || e.metaKey) zoomAt(e.clientX, e.clientY, Math.exp(-clamp(e.deltaY * unit, -60, 60) * 0.01));
    else if (e.shiftKey || wheelPans) setView(view.x - e.deltaX * unit, view.y - e.deltaY * unit, view.k);
    else zoomAt(e.clientX, e.clientY, Math.exp(-clamp(e.deltaY * unit, -120, 120) * 0.003));
  }, { passive: false });
  let gestureK = 1;
  svg.addEventListener('gesturestart', e => { e.preventDefault(); gestureK = view.k; });
  svg.addEventListener('gesturechange', e => { e.preventDefault(); zoomAt(e.clientX, e.clientY, (gestureK * e.scale) / view.k); });
  document.addEventListener('gesturestart', e => e.preventDefault());

  // Mouse / touch drag pans; two touch points pinch.
  const pointers = new Map();
  let drag = null;
  svg.addEventListener('pointerdown', e => {
    cancelAnimationFrame(anim);
    pointers.set(e.pointerId, { x: e.clientX, y: e.clientY });
    svg.setPointerCapture(e.pointerId);
    drag = { x: e.clientX, y: e.clientY, vx: view.x, vy: view.y, moved: false, target: e.target };
    if (pointers.size === 2) {
      const [a, b] = [...pointers.values()];
      drag.pinch = { d: Math.hypot(a.x - b.x, a.y - b.y), k: view.k };
    }
  });
  svg.addEventListener('pointermove', e => {
    if (!pointers.has(e.pointerId) || !drag) return;
    pointers.set(e.pointerId, { x: e.clientX, y: e.clientY });
    if (pointers.size === 2 && drag.pinch) {
      const [a, b] = [...pointers.values()];
      zoomAt((a.x + b.x) / 2, (a.y + b.y) / 2, (drag.pinch.k * Math.hypot(a.x - b.x, a.y - b.y)) / drag.pinch.d / view.k);
      drag.moved = true;
      return;
    }
    const dx = e.clientX - drag.x, dy = e.clientY - drag.y;
    if (!drag.moved && Math.hypot(dx, dy) < 4) return;
    drag.moved = true;
    svg.classList.add('dragging');
    setView(drag.vx + dx, drag.vy + dy, view.k);
  });
  const endPointer = e => {
    pointers.delete(e.pointerId);
    svg.classList.remove('dragging');
    if (drag && !drag.moved && pointers.size === 0) onClick(drag.target);
    if (pointers.size === 0) drag = null;
  };
  svg.addEventListener('pointerup', endPointer);
  svg.addEventListener('pointercancel', e => { pointers.delete(e.pointerId); drag = null; });
  svg.addEventListener('dblclick', e => {
    const id = e.target.closest('[data-id]')?.dataset.id;
    if (id && id !== '__overlay' && id !== svc.id) flyToNode(id);
    else {
      const k = view.k * 2;
      flyTo((e.clientX - view.x) / view.k, (e.clientY - view.y) / view.k, k, 500);
    }
  });

  // ---------- selection, hover, panel ----------
  let selected = null;
  const panel = document.getElementById('panel');
  const panelBody = document.getElementById('panel-body');
  function panelOpen() { return panel.classList.contains('open'); }
  const openPanel = html => { panelBody.innerHTML = html; panel.classList.add('open'); };
  const closePanel = () => { panel.classList.remove('open'); };
  document.getElementById('panel-close').onclick = () => { select(null); closePanel(); };

  const typeChip = l => `<span class="chip" style="--c:${TYPE[l.type].color}">${esc(l.type.toUpperCase())}</span>${l.auth ? `<span class="chip auth">${esc(idpOf(l).toUpperCase())}</span>` : ''}${l.dead ? '<span class="chip dead">UNUSED</span>' : ''}`;
  const deadNote = what => `<p class="dead-note">✕ Unused: this ${what} exists in the code but never runs. Candidate for deletion.</p>`;
  // With a flow on, what takes part in it stands out and the rest fades.
  const flowLinks = () => (activeFlow ? links.filter(l => l.flows.includes(activeFlow)) : []);
  const flowCls = on => (activeFlow ? ` class="${on ? 'in-flow' : 'off-flow'}"` : '');
  const flowChip = f => `<span class="chip flow${f.dead ? ' dead' : ''}${f.id === activeFlow ? ' current' : ''}" data-flow="${esc(f.id)}" style="--c:${f.dead ? DEAD : f.color}">${f.dead ? '✕ ' : ''}${esc(f.label)}</span>`;
  const nameOf = id => (id === svc.id ? svc.label : nodeById[id]?.label || id);
  const linkRow = (l, dir) => `<li${flowCls(l.flows.includes(activeFlow))} data-goto="${esc(dir === 'out' ? l.to : l.from)}">${typeChip(l)} ${dir === 'out' ? '→' : '←'} <b>${esc(nameOf(dir === 'out' ? l.to : l.from))}</b>${l.label ? `<div class="muted">${esc(l.label)}</div>` : ''}</li>`;

  // Flows through a set of nodes, as chips that switch the flow on.
  const flowChips = ids => {
    const fs = model.flows.filter(f => links.some(l => l.flows.includes(f.id) && (ids.has(l.from) || ids.has(l.to))));
    return fs.length ? `<h3>Flows</h3><p class="flow-chips">${fs.map(flowChip).join(' ')}</p>` : '';
  };
  function select(id) {
    document.querySelectorAll('.sel').forEach(n => n.classList.remove('sel'));
    selected = id;
    if (!id) return;
    nodeEls[id]?.classList.add('sel');
    if (groupById[id]) {
      const gr = groupById[id], members = compsOf(id), ids = new Set(members.map(c => c.id));
      const ext = links.filter(l => ids.has(l.from) !== ids.has(l.to));
      const flowIds = new Set(flowLinks().flatMap(l => [l.from, l.to]));
      openPanel(`
        <div class="kind" style="color:#94a3b8">MODULE</div>
        <h2>${esc(gr.label)}</h2>
        ${gr.dead ? deadNote('module') : ''}
        ${gr.source ? `<div class="src">${esc(gr.source)}</div>` : ''}
        <p>${esc(gr.description || '')}</p>
        <h3>Components</h3><ul class="links">${members.map(c => `<li${flowCls(flowIds.has(c.id))} data-goto="${esc(c.id)}"><b>${esc(c.label)}</b>${c.description ? `<div class="muted">${esc(c.description.split('. ')[0])}</div>` : ''}</li>`).join('')}</ul>
        ${flowChips(ids)}
        ${ext.length ? `<h3>Connections</h3><ul class="links">${ext.map(l => linkRow(l, ids.has(l.from) ? 'out' : 'in')).join('')}</ul>` : ''}`);
      draw();
      return;
    }
    const n = id === svc.id ? svc : nodeById[id];
    const k = KIND[n.kind];
    const ins = links.filter(l => l.to === id), outs = links.filter(l => l.from === id);
    openPanel(`
      ${k ? `<div class="kind" style="color:${k.color}">${esc(k.tag)}</div>` : ''}
      <h2>${esc(n.label)}</h2>
      ${n.dead ? deadNote(id === svc.id ? 'service' : k?.tag?.toLowerCase() || 'element') : ''}
      ${n.source ? `<div class="src">${esc(n.source)}</div>` : ''}
      <p>${esc(n.description || '')}</p>
      ${n.details?.length ? `<ul class="details">${n.details.map(x => `<li>${esc(x)}</li>`).join('')}</ul>` : ''}
      ${id === svc.id ? '' : flowChips(new Set([id]))}
      ${ins.length ? `<h3>Incoming</h3><ul class="links">${ins.map(l => linkRow(l, 'in')).join('')}</ul>` : ''}
      ${outs.length ? `<h3>Outgoing</h3><ul class="links">${outs.map(l => linkRow(l, 'out')).join('')}</ul>` : ''}`);
    draw();
  }
  function showLink(i) {
    const l = links[i];
    select(null);
    openPanel(`
      <div class="kind" style="color:${TYPE[l.type].color}">${esc(TYPE[l.type].label)}</div>
      <h2>${esc(nameOf(l.from))} → ${esc(nameOf(l.to))}</h2>
      ${l.dead ? deadNote('link') : ''}
      <p>${typeChip(l)} ${esc(l.label || '')}</p>
      ${l.ops?.length ? `<h3>Operations</h3><ul class="details mono">${l.ops.map(x => `<li>${esc(x)}</li>`).join('')}</ul>` : ''}
      ${l.auth ? `<p class="muted">Authenticated with ${esc(idpOf(l))}.</p>` : ''}
      ${l.flows.length ? `<h3>Flows</h3><p class="flow-chips">${l.flows.map(f => flowChip(flowById[f])).join(' ')}</p>` : ''}`);
    draw();
  }
  panelBody.addEventListener('click', e => {
    const id = e.target.closest('[data-goto]')?.dataset.goto;
    if (id) { select(id); flyToNode(id); }
    const fl = e.target.closest('[data-flow]')?.dataset.flow;
    if (fl) { select(null); if (activeFlow !== fl) setFlow(fl); }
  });
  function onClick(target) {
    const nodeId = target.closest?.('[data-id]')?.dataset.id;
    const linkId = target.closest?.('[data-link]')?.dataset.link;
    if (nodeId === '__overlay') { flyToLevel(2); return; }
    if (groupById[nodeId]) { select(nodeId); if (target.closest('.grp-cover')) flyToNode(nodeId); return; }
    if (nodeId && nodeId !== svc.id) { select(nodeId); return; }
    if (linkId !== undefined) { showLink(+linkId); return; }
    if (nodeId === svc.id) { select(svc.id); return; }
    select(null);
    if (!activeFlow) closePanel();
  }

  // Hover: emphasise a node's connections.
  const related = id => {
    const ls = links.filter(l => l.from === id || l.to === id);
    return { ls, ns: new Set(ls.flatMap(l => [l.from, l.to])) };
  };
  for (const [id, g] of Object.entries(nodeEls)) {
    if (groupById[id]) continue;
    g.addEventListener('pointerenter', () => {
      if (drag?.moved || activeFlow) return;
      const { ls, ns } = related(id);
      svg.classList.add('hovering');
      ls.forEach(l => linkEls[l.i]?.forEach(x => x.classList.add('rel')));
      ns.forEach(n => nodeEls[n]?.classList.add('rel'));
      markCovers('rel', ns);
    });
    g.addEventListener('pointerleave', () => {
      svg.classList.remove('hovering');
      document.querySelectorAll('.rel').forEach(x => x.classList.remove('rel'));
    });
  }

  // ---------- flows ----------
  const flowById = Object.fromEntries(model.flows.map(f => [f.id, f]));
  let activeFlow = null;
  const particles = [];
  // Which ways the flow runs along a link: forward (a call), and/or back (an answer, `a <- b` in the model).
  const flowDirs = (f, l) => {
    const back = (f.returns || []).some(r => r.from === l.to && r.to === l.from);
    const fwd = !back || (f.path || []).some(([a, b]) => a === l.from && b === l.to);
    return [...(fwd ? [false] : []), ...(back ? [true] : [])];
  };
  const setFlow = id => {
    activeFlow = activeFlow === id ? null : id;
    document.querySelectorAll('#flows button[data-flow], #flow-menu [data-flow]').forEach(b => b.classList.toggle('active', b.dataset.flow === activeFlow));
    fitFlows();
    particles.splice(0).forEach(p => p.remove());
    document.querySelectorAll('.on').forEach(n => { if (!n.classList.contains('box')) n.classList.remove('on'); });
    svg.classList.toggle('flowing', !!activeFlow);
    miniFlow();
    if (!activeFlow) { closePanel(); draw(); return; }
    const f = flowById[activeFlow];
    svg.style.setProperty('--flow', f.color);
    panel.style.setProperty('--flow', f.color);
    for (const l of links.filter(x => x.flows.includes(activeFlow))) {
      for (const g of linkEls[l.i] || []) {
        g.classList.add('on');
        const path = g.querySelector('.main');
        if (!path) continue;
        const scale = g.closest('g[transform*="scale"]') === layers.inner ? s : 1;
        const len = path.getTotalLength() * scale;
        const dur = Math.max(1.2, len / 160);
        const count = Math.max(1, Math.round(len / 220));
        for (const rev of flowDirs(f, l)) for (let k = 0; k < count; k++) {
          const c = el('circle', { r: 5 / scale, class: 'particle' }, g);
          c.scale = scale;
          const back = rev ? { keyPoints: '1;0', keyTimes: '0;1', calcMode: 'linear' } : {};
          el('animateMotion', { dur: `${dur}s`, repeatCount: 'indefinite', begin: `${(-dur * (k + (rev ? 0.5 : 0))) / count}s`, path: path.getAttribute('d'), ...back }, c);
          particles.push(c);
        }
      }
      [l.from, l.to].forEach(n => nodeEls[n]?.classList.add('on'));
      markCovers('on', new Set([l.from, l.to]));
    }
    const wasOpen = panelOpen();
    openPanel(`<div class="kind" style="color:${f.dead ? DEAD : f.color}">${f.dead ? '✕ UNUSED FLOW' : 'FLOW'}</div><h2>${esc(f.label)}</h2>
      ${f.dead ? deadNote('flow') : ''}${f.description ? `<p>${esc(f.description)}</p>` : ''}
      <ol class="steps" style="--c:${f.color}">${(f.steps || []).map(x => (typeof x === 'string' ? `<li>${esc(x)}</li>` : `<li>${esc(x.text)}<div class="muted">${esc(x.note)}</div></li>`)).join('')}</ol>`);
    draw();
    if (currentLevel() === 1 || !wasOpen) {
      const ids = new Set(links.filter(x => x.flows.includes(activeFlow)).flatMap(x => [x.from, x.to]));
      const rs = [box, ...[...ids].map(n => rect[n]).filter(r => r?.x !== undefined)];
      const b = { x: Math.min(...rs.map(r => r.x)), y: Math.min(...rs.map(r => r.y)), x2: Math.max(...rs.map(r => r.x2)), y2: Math.max(...rs.map(r => r.y2)) };
      if (currentLevel() === 1) flyTo((b.x + b.x2) / 2, (b.y + b.y2) / 2, fitK(b) * 0.94);
      else flyToLevel(currentLevel());
    } else {
      // Zoomed in on another flow: when none of this one's nodes is in sight (a passing line is not enough), move to
      // its nearest node at the same zoom.
      const v = viewport();
      const seen = { x: (v.x - view.x) / view.k, y: (v.y - view.y) / view.k, x2: (v.x + v.w - view.x) / view.k, y2: (v.y + v.h - view.y) / view.k };
      const ids = new Set(links.filter(x => x.flows.includes(activeFlow)).flatMap(x => [x.from, x.to]));
      const rs = [...ids].map(id => {
        if (!isComp(id)) return rect[id]?.x !== undefined ? rect[id] : null;
        const n = innerPos[id], a = toWorld(n), b = toWorld({ x: n.x + n.width, y: n.y + n.height });
        return { x: a.x, y: a.y, x2: b.x, y2: b.y, cx: (a.x + b.x) / 2, cy: (a.y + b.y) / 2 };
      }).filter(Boolean);
      if (rs.length && !rs.some(r => r.x < seen.x2 && r.x2 > seen.x && r.y < seen.y2 && r.y2 > seen.y)) {
        const cx = (seen.x + seen.x2) / 2, cy = (seen.y + seen.y2) / 2;
        const near = rs.sort((a, b) => Math.hypot(a.cx - cx, a.cy - cy) - Math.hypot(b.cx - cx, b.cy - cy))[0];
        flyTo(near.cx, near.cy, view.k);
      }
    }
  };
  const flowBox = document.getElementById('flows');
  const flowMenu = document.getElementById('flow-menu');
  const flowKey = k => (k < 6 ? ` (${k + 4})` : '');
  // Sorted in place: the number keys and [ / ] follow model.flows.
  const authored = [...model.flows];
  const more = document.createElement('button');
  more.className = 'more';
  more.title = 'All flows and their order ([ and ] step through them)';
  let chips = [];
  let filter = null;
  function renderFlows() {
    model.flows.splice(0, model.flows.length, ...sortFlows(authored, flowSort));
    flowBox.innerHTML = '';
    chips = model.flows.map((f, k) => {
      const b = document.createElement('button');
      b.dataset.flow = f.id;
      b.style.setProperty('--c', f.color);
      if (f.dead) b.classList.add('dead');
      b.title = `Highlight the flow${flowKey(k)}`;
      b.innerHTML = `<span class="dot" style="background:${esc(f.color)}"></span>${f.dead ? '<span class="x">✕</span>' : ''}${esc(f.label)}`;
      b.onclick = () => setFlow(f.id);
      flowBox.appendChild(b);
      return b;
    });
    // Chips that do not fit the bar go to a "+N" menu; the active one is shown on the menu button.
    flowBox.appendChild(more);
    flowMenu.innerHTML = `<div class="sort">Sort ${Object.entries(FLOW_SORTS).map(([k, v]) => `<button data-sort="${k}" class="${k === flowSort ? 'active' : ''}">${v}</button>`).join('')}</div>
      ${model.flows.length > 8 ? '<input id="flow-filter" placeholder="Filter flows…" autocomplete="off">' : ''}
      ${model.flows.map((f, k) => `<a data-flow="${esc(f.id)}" class="${f.dead ? 'dead' : ''}" style="--c:${f.color}"><span class="dot" style="background:${esc(f.color)}"></span><span class="name">${f.dead ? '<span class="x">✕</span>' : ''}${esc(f.label)}</span><span class="meta">${f.dead ? 'unused · ' : ''}${(f.steps || []).length} steps${flowKey(k)}</span></a>`).join('')}`;
    filter = document.getElementById('flow-filter');
    if (filter) filter.oninput = () => {
      const q = filter.value.toLowerCase();
      flowMenu.querySelectorAll('a').forEach(a => { a.hidden = !a.textContent.toLowerCase().includes(q); });
    };
    flowMenu.querySelectorAll('a').forEach(a => a.classList.toggle('active', a.dataset.flow === activeFlow));
    chips.forEach(b => b.classList.toggle('active', b.dataset.flow === activeFlow));
  }
  renderFlows();
  const closeFlowMenu = () => flowMenu.classList.remove('open');
  more.onclick = e => {
    e.stopPropagation();
    if (flowMenu.classList.toggle('open')) {
      const r = more.getBoundingClientRect();
      flowMenu.style.left = `${Math.min(r.left, innerWidth - flowMenu.offsetWidth - 14)}px`;
      if (filter) { filter.value = ''; filter.oninput(); filter.focus(); }
    }
  };
  flowMenu.onclick = e => {
    const by = e.target.closest('[data-sort]')?.dataset.sort;
    if (by) {
      e.stopPropagation();
      flowSort = by;
      localStorage.setItem('viz.flowSort', by);
      renderFlows();
      fitFlows();
      return;
    }
    const a = e.target.closest('[data-flow]');
    if (a) { if (activeFlow !== a.dataset.flow) setFlow(a.dataset.flow); closeFlowMenu(); }
  };
  addEventListener('pointerdown', e => { if (!e.target.closest('#flow-menu, #flows .more')) closeFlowMenu(); });
  const CARET = '<svg class="flow-caret" width="14" height="14" viewBox="0 0 12 12"><path d="M2.5 4.5 6 8l3.5-3.5" fill="none" stroke="currentColor" stroke-width="1.8" stroke-linecap="round" stroke-linejoin="round"/></svg>';
  function fitFlows() {
    chips.forEach(b => { b.hidden = false; });
    // With every chip in the bar the button only opens the menu (sorting, filter).
    more.hidden = chips.length < 2;
    more.classList.remove('active');
    more.innerHTML = CARET;
    const fits = () => flowBox.scrollWidth <= flowBox.clientWidth + 1;
    if (fits()) return;
    let shown = chips.length;
    const label = () => {
      const hiddenN = chips.filter(b => b.hidden).length;
      const act = chips.find(b => b.hidden && b.dataset.flow === activeFlow);
      more.classList.toggle('active', !!act);
      if (act) more.style.setProperty('--c', flowById[activeFlow].color);
      more.innerHTML = act ? `<span class="dot" style="background:${esc(flowById[activeFlow].color)}"></span>${esc(flowById[activeFlow].label)} <span class="muted">+${hiddenN - 1}</span>${CARET}` : `+${hiddenN} flow${hiddenN > 1 ? 's' : ''}${CARET}`;
    };
    while (shown > 0) { chips[--shown].hidden = true; label(); if (fits()) break; }
  }
  fitFlows();
  addEventListener('resize', fitFlows);
  const stepFlow = d => {
    if (!model.flows.length) return;
    const k = model.flows.findIndex(f => f.id === activeFlow);
    setFlow(model.flows[(k < 0 ? (d > 0 ? -1 : 0) : k) + d < 0 ? model.flows.length - 1 : ((k < 0 ? (d > 0 ? -1 : 0) : k) + d) % model.flows.length].id);
  };

  // ---------- legend, controls ----------
  const legend = document.getElementById('legend-body');
  const sample = t => {
    const c = TYPE[t];
    if (c.pipe) return `<svg width="46" height="14"><path d="M3,7 H43" stroke="${c.color}" stroke-width="8"/><path d="M3,7 H43" stroke="${BG}" stroke-width="3"/></svg>`;
    return `<svg width="46" height="14"><path d="M3,7 H34" stroke="${c.color}" stroke-width="${Math.min(c.width, 3)}" stroke-linecap="round" ${c.dash ? `stroke-dasharray="${c.dash}" class="${t === 'jms' ? 'march' : ''}"` : ''}/>${c.arrow ? `<polygon points="44,7 34,2 34,12" fill="${c.color}"/>` : ''}</svg>`;
  };
  const nodeSample = kind => `<span class="nsample ${kind}" style="--c:${KIND[kind].color}"></span>`;
  legend.innerHTML = `
    ${['http', 'jms', 'sql', 'call', 'schedule', 'auth'].map(t => `<div>${sample(t)}<span>${esc(TYPE[t].label)}</span></div>`).join('')}
    <div><span class="lock-sample"><svg width="46" height="18"><g transform="translate(23,9)"><rect x="-5" y="-1" width="10" height="8" rx="1.5" fill="${TYPE.auth.color}"/><path d="M-3,-1 v-2.5 a3,3 0 0 1 6,0 v2.5" fill="none" stroke="${TYPE.auth.color}" stroke-width="1.6"/></g></svg></span><span>Authenticated call</span></div>
    <hr>
    ${groups.length ? `<div><svg width="46" height="18"><rect x="3" y="2" width="40" height="14" rx="4" fill="#101b31" stroke="#3b4d70" stroke-width="1.5" stroke-dasharray="4 3"/></svg><span>Module (group of components)</span></div>` : ''}
    ${model.flows.some(f => f.dead) || links.some(l => l.dead) || model.nodes.some(n => n.dead) ? `<div><svg width="46" height="14"><path d="M3,7 H34" stroke="${DEAD}" stroke-width="2.5" stroke-linecap="round" stroke-dasharray="2 7"/><polygon points="44,7 34,2 34,12" fill="${DEAD}"/></svg><span style="color:${DEAD}">✕ Unused code (never runs)</span></div><hr>` : ''}
    ${['system', 'queue', 'database', 'idp'].map(k => `<div>${nodeSample(k)}<span>${esc({ system: 'External system', queue: 'Message queue', database: 'Database', idp: 'Identity provider' }[k])}</span></div>`).join('')}
    <div class="hint">Pinch or mouse wheel to zoom · two-finger scroll or drag to pan · double-click to dive in · M map</div>`;
  placeCorner();
  document.getElementById('legend-toggle').onclick = () => { document.getElementById('legend').classList.toggle('collapsed'); placeCorner(); };
  document.querySelectorAll('[data-level]').forEach(b => { b.onclick = () => flyToLevel(+b.dataset.level); });
  document.getElementById('zoom-in').onclick = () => { const v = viewport(); flyTo((v.x + v.w / 2 - view.x) / view.k, (v.y + v.h / 2 - view.y) / view.k, view.k * 1.6, 350); };
  document.getElementById('zoom-out').onclick = () => { const v = viewport(); flyTo((v.x + v.w / 2 - view.x) / view.k, (v.y + v.h / 2 - view.y) / view.k, view.k / 1.6, 350); };
  // The site publishes the plugin next to the viewer; locally and in the plugin's own copy there is none.
  fetch('plugin/updatePlugins.xml', { method: 'HEAD' }).then((r) => {
    if (!r.ok) return;
    document.getElementById('get-plugin').hidden = false;
    fitFlows();
  }, () => {});
  document.getElementById('fullscreen').onclick = () => (document.fullscreenElement ? document.exitFullscreen() : document.documentElement.requestFullscreen());
  addEventListener('keydown', e => {
    if (e.target.closest('input, textarea')) return;
    if (e.key === '0' || e.key === '1') flyToLevel(1);
    else if (e.key === '2') flyToLevel(2);
    else if (e.key === '3') flyToLevel(3);
    else if (e.key >= '4' && e.key <= '9' && model.flows[+e.key - 4]) setFlow(model.flows[+e.key - 4].id);
    else if (e.key === ']') stepFlow(1);
    else if (e.key === '[') stepFlow(-1);
    else if (e.key === '+' || e.key === '=') document.getElementById('zoom-in').click();
    else if (e.key === '-') document.getElementById('zoom-out').click();
    else if (e.key === 'f') document.getElementById('fullscreen').click();
    else if (e.key === 'm') document.getElementById('minimap-toggle').click();
    else if (e.key === 'Escape') { if (flowMenu.classList.contains('open')) { closeFlowMenu(); return; } if (activeFlow) setFlow(activeFlow); select(null); closePanel(); }
  });
  let lastSize = [innerWidth, innerHeight];
  addEventListener('resize', () => {
    view.x += (innerWidth - lastSize[0]) / 2; view.y += (innerHeight - lastSize[1]) / 2;
    lastSize = [innerWidth, innerHeight];
    placeCorner();
    render();
  });

  // Initial view: the overview.
  const v = viewport(), k0 = presets()[1];
  setView(v.x + v.w / 2 - ((bounds.x + bounds.x2) / 2) * k0, v.y + v.h / 2 - ((bounds.y + bounds.y2) / 2) * k0, k0);
  draw();
  if (params.has('debug')) window.__viz = { view, setView, zoomAt, flyToLevel, flyToNode, presets, setFlow, select, s, box, rect, fades, draw };
}
