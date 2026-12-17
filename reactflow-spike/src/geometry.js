// World geometry of the service map: the service is a box; its components are
// laid out by ELK in "component units" and drawn inside the box scaled by s, so they become readable only when you zoom
// in. Externals sit in columns left (producers, outermost; queues they write to next to the box) and right (consumers) of
// the box; identity providers sit above it.
// Components may be grouped into modules, drawn as frames inside the box: each module is laid out by ELK on its own,
// then the modules are placed as single nodes (on a grid when every component has a module).
import { TYPE, clamp } from './theme.js';
import ELK from 'elkjs/lib/elk.bundled.js';

export const FONT = '-apple-system, BlinkMacSystemFont, "Segoe UI", Inter, Roboto, sans-serif';
export const CARD_W = 360, HEAD = 52, CHAIN_GAP = 64;
export const GROUP = { font: 34, head: 84, pad: 30 };
export const LABEL_MAX = 17; // px on screen
export const F = { tag: 13, title: 26, summary: 18, detail: 15, innerEdge: 15, extName: 20, extCaption: 15, edge: 15 };

const ctx = document.createElement('canvas').getContext('2d');
export const measure = (text, size, weight = 400) => {
  ctx.font = `${weight} ${size}px ${FONT}`;
  return ctx.measureText(text).width;
};
export const wrap = (text, size, max) => {
  const out = [];
  let line = '';
  for (const word of String(text).split(' ')) {
    const next = line ? `${line} ${word}` : word;
    if (line && measure(next, size) > max) {
      out.push(line);
      line = word;
    } else line = next;
  }
  if (line) out.push(line);
  return out;
};

// Polyline with rounded corners.
export const roundedPath = (pts, r = 14) => {
  let d = `M${pts[0].x},${pts[0].y}`;
  for (let i = 1; i < pts.length - 1; i++) {
    const [a, b, c] = [pts[i - 1], pts[i], pts[i + 1]];
    const l1 = Math.hypot(b.x - a.x, b.y - a.y) || 1, l2 = Math.hypot(c.x - b.x, c.y - b.y) || 1;
    const rr = Math.min(r, l1 / 2, l2 / 2);
    d += ` L${b.x - ((b.x - a.x) / l1) * rr},${b.y - ((b.y - a.y) / l1) * rr} Q${b.x},${b.y} ${b.x + ((c.x - b.x) / l2) * rr},${b.y + ((c.y - b.y) / l2) * rr}`;
  }
  const last = pts[pts.length - 1];
  return `${d} L${last.x},${last.y}`;
};

// Card content, pre-wrapped so that the HTML card has exactly the height ELK reserved for it. y = text baseline.
export function cardLayout(c) {
  const pad = 20, inner = CARD_W - pad * 2 - 8;
  const lines = [];
  let y = pad + 12;
  lines.push({ kind: 'tag', y });
  y += 34;
  lines.push({ kind: 'title', y, text: c.label });
  y += 28;
  if (c.summary) {
    lines.push({ kind: 'summary', y, text: c.summary });
    y += 10;
  }
  const details = (c.details || []).flatMap(d => wrap(d, F.detail, inner - 14).map((t, k) => ({ t, first: k === 0 })));
  if (details.length) {
    y += 14;
    lines.push({ kind: 'divider', y });
    y += 8;
    for (const d of details) {
      y += 22;
      lines.push({ kind: 'detail', y, text: d.t, bullet: d.first });
    }
  }
  return { lines, h: y + pad };
}

const labelW = l => (l.label ? measure(l.dead ? `✕ ${l.label}` : l.label, F.edge, 500) + (l.auth || l.type === 'schedule' ? 44 : 26) : 0);

export async function buildGeometry(model) {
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
  const idpOf = l => l.scheme || (nodeById[l.idp]?.kind === 'idp' ? nodeById[l.idp].label : idpFor(isComp(l.to) ? 'in' : 'out'));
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
  // A neighbour with no clear side, linked mostly to neighbours on the other side, joins them: otherwise those links
  // would run all the way round the box.
  for (let pass = 0; pass < 3; pass++) {
    let moved = false;
    for (const [id, v] of Object.entries(votes)) {
      if (Math.abs(v.n) > 1 || nodeById[id]?.kind === 'idp') continue;
      const pull = { 1: 0, [-1]: 0 };
      for (const l of links) {
        const o = l.from === id ? l.to : l.to === id ? l.from : null;
        if (o && o !== id && sideOf[o] && !isComp(o) && o !== svc.id) pull[sideOf[o]]++;
      }
      const other = -sideOf[id];
      if (pull[other] > pull[sideOf[id]]) {
        sideOf[id] = other;
        moved = true;
      }
    }
    if (!moved) break;
  }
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
  // Modules are laid out on their own first, so each stays compact; then they are placed as single nodes. A link that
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
  box.x2 = box.x + box.w;
  box.y2 = box.y + box.h;
  box.cx = box.x + box.w / 2;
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
  // A link to the service box itself (not to a component) from anything but an identity provider: the neighbour still
  // gets a column, level with the middle of the box.
  for (const l of links) {
    const ext = l.to === svc.id ? l.from : l.from === svc.id ? l.to : null;
    if (!ext || !nodeById[ext] || nodeById[ext].kind === 'idp') continue;
    place[ext] = place[ext] || { side: sideOf[ext] || (l.to === svc.id ? -1 : 1), col: 1, ys: [], loose: true };
    place[ext].ys.push(box.y + box.h / 2);
  }
  // Left to right the map reads producers, the queues they write to, the service. So where queues feed the service,
  // the systems calling it from that side sit a column further out and their own calls pass through a gap among the queues.
  const via = {};
  for (const side of [-1]) {
    const col1 = Object.entries(place).filter(([, p]) => p.side === side);
    if (!col1.some(([id]) => nodeById[id]?.kind === 'queue')) continue;
    for (const [id, p] of col1) {
      if (['queue', 'idp', 'database'].includes(nodeById[id]?.kind)) continue;
      p.col = 2;
      place[`via:${id}`] = { side, col: 1, ys: p.ys, via: id };
    }
  }
  for (let changed = true; changed; ) {
    changed = false;
    for (const l of links) {
      for (const [a, b] of [[l.from, l.to], [l.to, l.from]]) {
        if (place[a] && !place[b] && nodeById[b] && !nodeById[b].parent && nodeById[b].kind !== 'idp') {
          if (place[a].via) continue;
          place[b] = { side: place[a].side, col: place[a].col + 1, anchor: a };
          changed = true;
        }
      }
    }
  }
  const rect = {};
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
  for (const [id, p] of Object.entries(place)) {
    if (!p.via) continue;
    columns[`${p.side}:1`].push({ id });
    rect[id] = { w: 0, h: 26 };
    stackH[id] = stackH[p.via];
    delete stackH[p.via];
  }
  for (const side of [1, -1]) {
    let edgeX = side > 0 ? box.x2 : box.x;
    for (let col = 1; columns[`${side}:${col}`]; col++) {
      const nodes = columns[`${side}:${col}`];
      // Links into the column: from the box (col 1) or from the column before it.
      const inner = (l, n) => {
        const o = l.from === n.id ? l.to : l.to === n.id ? l.from : null;
        return o !== null && (col === 1 ? l.i in port || o === svc.id : place[o]?.col === col - 1 && place[o].side === side);
      };
      // Beyond col 1 the gap also holds labels of links routed round the column before it.
      const prev = col > 1 ? (columns[`${side}:${col - 1}`] || []).map(n => n.id) : [];
      const roundW = Math.max(0, ...links.filter(l => l.label && prev.includes(l.from) && prev.includes(l.to)).map(labelW));
      const viaW = nodes.flatMap(n => (place[n.id].via ? portLinksOf[place[n.id].via].map(labelW) : []));
      const lw = Math.max(0, ...viaW, ...nodes.flatMap(n => links.filter(l => inner(l, n)).map(labelW))) + (roundW && roundW + 40);
      const face = edgeX + side * (lw + 110);
      for (const n of nodes) {
        const r = rect[n.id];
        r.x = side > 0 ? face : face - r.w;
        const p = place[n.id];
        if (!p.anchor) r.want = p.ys.reduce((a, b) => a + b, 0) / p.ys.length;
        // A system whose calls pass through the queue column sits level with that gap and the queues it writes to.
        if (via[n.id]) {
          const ys = [via[n.id].y, ...links.filter(l => inner(l, n)).map(l => rect[l.from === n.id ? l.to : l.from]).map(q => q.y + q.h / 2)];
          r.want = ys.reduce((a, b) => a + b, 0) / ys.length;
        }
      }
      // Nodes reached only through other externals sit a column further out, level with the nodes they link to.
      for (const n of nodes) {
        if (!place[n.id].anchor) continue;
        const ys = links.filter(l => inner(l, n)).map(l => rect[l.from === n.id ? l.to : l.from]).map(r => r.y + r.h / 2);
        rect[n.id].want = ys.reduce((a, b) => a + b, 0) / ys.length;
      }
      // Nodes linked only to the box itself have no port to be level with: they take the free gap nearest the box's
      // middle afterwards instead of pushing the others off their ports.
      const loose = nodes.some(n => !place[n.id].loose) ? nodes.filter(n => place[n.id].loose) : [];
      const fixed = nodes.filter(n => !loose.includes(n)).sort((a, b) => rect[a.id].want - rect[b.id].want);
      const padOf = n => Math.max(0, ((stackH[n.id] || 0) - rect[n.id].h) / 2);
      let y = -Infinity;
      // A node takes the height of its label stack too, so stacks of neighbouring nodes do not meet.
      fixed.forEach((n, k) => {
        const r = rect[n.id], pad = padOf(n);
        r.y = Math.max(r.want - r.h / 2, y + pad);
        y = r.y + r.h + pad + Math.max(30, pairGap(n.id, fixed[k + 1]?.id));
      });
      const shift = fixed.reduce((acc, n) => acc + (rect[n.id].want - rect[n.id].h / 2 - rect[n.id].y), 0) / fixed.length;
      fixed.forEach(n => {
        rect[n.id].y += shift;
      });
      const taken = fixed.map(n => [rect[n.id].y - padOf(n) - 30, rect[n.id].y + rect[n.id].h + padOf(n) + 30]);
      for (const n of loose) {
        const r = rect[n.id];
        taken.sort((a, b) => a[0] - b[0]);
        const gaps = [[-Infinity, taken[0][0]], ...taken.map((t, k) => [t[1], taken[k + 1]?.[0] ?? Infinity])];
        r.y = gaps
          .filter(([a, b]) => b - a >= r.h)
          .map(([a, b]) => clamp(r.want - r.h / 2, a, b - r.h))
          .reduce((best, v) => (Math.abs(v + r.h / 2 - r.want) < Math.abs(best + r.h / 2 - r.want) ? v : best));
        taken.push([r.y - 30, r.y + r.h + 30]);
      }
      nodes.sort((a, b) => rect[a.id].y - rect[b.id].y);
      edgeX = side > 0 ? Math.max(...nodes.map(n => rect[n.id].x + rect[n.id].w)) : Math.min(...nodes.map(n => rect[n.id].x));
      for (const n of nodes) {
        if (!place[n.id].via) continue;
        via[place[n.id].via] = { y: rect[n.id].y + rect[n.id].h / 2, inner: face, outer: edgeX };
        delete rect[n.id];
      }
    }
  }
  // A system whose gap among the queues ended up above or below them all has nothing to pass through: it moves into the
  // queue column itself, and whatever sits further out moves a column in with it.
  for (const [id, v] of Object.entries(via)) {
    const r = rect[id], side = place[id].side;
    const col2 = columns[`${side}:2`] || [];
    if (col2.length !== 1) continue;
    const col1 = (columns[`${side}:1`] || []).filter(n => rect[n.id] && !place[n.id].via);
    if (col1.some(n => rect[n.id].y < r.y + r.h + 30 && rect[n.id].y + rect[n.id].h > r.y - 30)) continue;
    const dx = side < 0 ? v.inner - (r.x + r.w) : v.inner - r.x;
    for (const [o, p] of Object.entries(place)) {
      if (p.side !== side || p.col < 2 || !rect[o]) continue;
      rect[o].x += dx;
      p.col--;
    }
    delete via[id];
  }
  // Identity providers not drawn in a column sit in a row above the box.
  const topIdps = idps.filter(n => !place[n.id]);
  if (topIdps.length) {
    const rs = topIdps.map(n => (rect[n.id] = sizeOf(n)));
    const gap = 260, total = rs.reduce((a, r) => a + r.w, 0) + gap * (rs.length - 1);
    let x = box.cx - total / 2;
    // Just above the box, unless a column reaches up under the row.
    const top = Math.min(box.y, ...Object.values(rect).filter(q => q.y !== undefined && q.x < x + total + 60 && q.x + q.w > x - 60).map(q => q.y));
    for (const r of rs) {
      r.x = x;
      r.y = top - 120 - r.h;
      x += r.w + gap;
    }
  }
  for (const r of Object.values(rect)) {
    r.x2 = r.x + r.w;
    r.y2 = r.y + r.h;
    r.cx = r.x + r.w / 2;
    r.cy = r.y + r.h / 2;
  }

  // Ports are in the layout's order, not their neighbours': lines leaving them would cross right outside the box. The
  // ports of a side swap places to the order of the neighbours, and the line inside the box takes a jog at the frame to
  // its new place; jogs whose runs along the frame overlap keep apart in lanes.
  for (const side of [1, -1]) {
    const stubs = {};
    for (const l of links) {
      if (!(l.i in port) || (port[l.i].x === box.x2) !== side > 0) continue;
      const ext = isComp(l.from) ? l.to : l.from;
      const st = (stubs[stubOf[l.i]] ||= { y: port[l.i].y, ls: [], to: via[ext]?.y ?? rect[ext]?.cy });
      st.ls.push(l);
    }
    const all = Object.values(stubs).filter(st => st.to !== undefined).sort((a, b) => a.y - b.y);
    const ys = all.map(st => st.y);
    const moves = [...all].sort((a, b) => a.to - b.to || a.y - b.y).map((st, n) => ({ st, dy: ys[n] - st.y })).filter(m => Math.abs(m.dy) >= 0.01);
    const lanes = [];
    for (const m of [...moves].sort((a, b) => Math.abs(a.dy) - Math.abs(b.dy))) {
      const lo = Math.min(m.st.y, m.st.y + m.dy) - 8, hi = Math.max(m.st.y, m.st.y + m.dy) + 8;
      m.lane = 0;
      while (lanes.some(r => r.lane === m.lane && r.lo < hi && r.hi > lo)) m.lane++;
      lanes.push({ lane: m.lane, lo, hi });
    }
    for (const { st, dy, lane } of moves) {
      for (const l of st.ls) {
        port[l.i] = { ...port[l.i], y: st.y + dy };
        const sec = innerEdge[`L${l.i}`]?.sections[0];
        if (!sec) continue;
        const pts = [sec.startPoint, ...(sec.bendPoints || []), sec.endPoint];
        if (side < 0) pts.reverse();
        const end = pts[pts.length - 1], prev = pts[pts.length - 2], jog = (14 + lane * 8) / s, y = end.y + dy / s;
        const x = Math.abs(end.x - prev.x) > jog + 14 / s ? end.x - side * jog : prev.x;
        pts.splice(pts.length - 1, 1, ...(x === prev.x ? [] : [{ x, y: end.y }]), { x, y }, { x: end.x, y });
        if (side < 0) pts.reverse();
        innerEdge[`L${l.i}`].sections = [{ startPoint: pts[0], bendPoints: pts.slice(1, -1), endPoint: pts[pts.length - 1] }];
      }
    }
  }
  // ---------- edges (world coordinates) ----------
  // Each edge: d (path), tail [from, to] for the arrow head, scale (s for inner edges), label {x, y, inner}.
  const edges = [];
  const around = [];
  const rounds = { up: 0, dn: 0 };
  // Links between neighbours on opposite sides go last: they round the box outside the lanes round each column.
  const opposite = l => !isComp(l.from) && !isComp(l.to) && place[l.from] && place[l.to] && place[l.from].side !== place[l.to].side;
  for (const l of [...links].sort((a, b) => opposite(a) - opposite(b))) {
    const e = innerEdge[`L${l.i}`];
    if (e) {
      const sec = e.sections[0];
      const pts = [sec.startPoint, ...(sec.bendPoints || []), sec.endPoint].map(toWorld);
      if (flipped.has(l.i)) pts.reverse();
      const lb = e.labels?.[0];
      edges.push({
        id: `in${l.i}`, l, inner: true, scale: s, d: roundedPath(pts, 16 * s), tail: [pts[pts.length - 2], pts[pts.length - 1]],
        arrow: isComp(l.to), source: isComp(l.from) ? l.from : svc.id, target: isComp(l.to) ? l.to : svc.id,
        label: lb?.x !== undefined && l.label ? { ...toWorld({ x: lb.x + lb.width / 2, y: lb.y + lb.height / 2 }), inner: true } : null,
      });
    }
    if (l.i in port) {
      const ext = isComp(l.from) ? l.to : l.from;
      const r = rect[ext];
      const p = port[l.i];
      const right = p.x === box.x2;
      const v = via[ext];
      const faceX = v ? v.inner : right ? r.x : r.x2;
      const cy = v ? v.y : r.cy;
      const { seg, dy } = labelSlot[l.i];
      const S = { x: faceX + (right ? -seg : seg), y: cy };
      const k = Math.abs(S.x - p.x) / 2;
      const outbound = isComp(l.from);
      const dir = right ? 1 : -1; // away from the box
      // Through the queue column: from the node to the gap, straight through it, then on as usual.
      const nx = right ? r.x : r.x2, kv = v ? Math.abs(v.outer - nx) / 2 : 0;
      const pre = v ? `M${nx},${r.cy} C${nx - dir * kv},${r.cy} ${v.outer + dir * kv},${cy} ${v.outer},${cy} L${faceX},${cy}` : `M${faceX},${cy}`;
      const post = v ? ` L${v.outer},${cy} C${v.outer + dir * kv},${cy} ${nx - dir * kv},${r.cy} ${nx},${r.cy}` : '';
      const d = outbound
        ? `M${p.x},${p.y} C${p.x + dir * k},${p.y} ${S.x - dir * k},${S.y} ${S.x},${S.y} L${faceX},${cy}${post}`
        : `${pre} L${S.x},${S.y} C${S.x - dir * k},${S.y} ${p.x + dir * k},${p.y} ${p.x},${p.y}`;
      edges.push({
        id: `out${l.i}`, l, inner: false, scale: 1.1, d, arrow: outbound,
        tail: outbound ? (v ? [{ x: nx - dir * 10, y: r.cy }, { x: nx, y: r.cy }] : [S, { x: faceX, y: cy }]) : null,
        portArrow: outbound ? null : [{ x: p.x + dir * 10, y: p.y }, p],
        source: outbound ? svc.id : ext, target: outbound ? ext : svc.id,
        label: l.label ? { x: (S.x + faceX) / 2, y: cy + dy } : null,
      });
    } else if (!isComp(l.from) && !isComp(l.to)) {
      const ext = l.from === svc.id ? l.to : l.to === svc.id ? l.from : null;
      if (ext && nodeById[ext]?.kind !== 'idp' && rect[ext]) {
        // A neighbour linked to the box itself: straight to the box's side.
        const r = rect[ext], left = r.cx < box.cx, y = clamp(r.cy, box.y + 40, box.y2 - 40);
        const A = { x: left ? r.x2 : r.x, y: r.cy }, B = { x: left ? box.x : box.x2, y };
        const [from, to] = l.to === svc.id ? [A, B] : [B, A];
        const k = (to.x - from.x) / 2;
        edges.push({
          id: `out${l.i}`, l, inner: false, scale: 1.1, arrow: true, d: `M${from.x},${from.y} C${from.x + k},${from.y} ${to.x - k},${to.y} ${to.x},${to.y}`,
          tail: [{ x: to.x - Math.sign(k) * 10, y: to.y }, to], source: l.from, target: l.to,
          label: l.label ? { x: (A.x + B.x) / 2, y: (A.y + B.y) / 2 } : null,
        });
      } else if (l.from === svc.id || l.to === svc.id) {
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
        edges.push({
          id: `out${l.i}`, l, inner: false, scale: 1.1, arrow: true,
          d: `M${from.x},${from.y} C${from.x},${from.y + (toBox ? k : -k)} ${to.x},${to.y + (toBox ? -k : k)} ${to.x},${to.y}`,
          tail: [{ x: to.x, y: to.y + (toBox ? -10 : 10) }, to], source: l.from, target: l.to,
          label: { x: (from.x + to.x) / 2 + (toBox ? -labelW(l) / 2 - 10 : labelW(l) / 2 + 10), y: (from.y + to.y) / 2 },
        });
      } else {
        const ra = rect[l.from], rb = rect[l.to];
        if (!ra || !rb) continue;
        let d, tail, label;
        if (place[l.from]?.side !== place[l.to]?.side) {
          // Neighbours on opposite sides: round the box above or below it, not through it.
          // Above or below, whichever line crosses fewer nodes (identity providers sit above); ties go to the nearer side.
          const crowd = y => Object.entries(rect).filter(([id, q]) => id !== l.from && id !== l.to && q.x !== undefined && q.y < y + 34 && q.y2 > y - 34).length
            + (y < box.y ? topIdps.length : 0);
          const [up, dn] = [crowd(box.y - 46), crowd(box.y2 + 46)];
          const above = up < dn || (up === dn && (ra.cy + rb.cy) / 2 < box.y + box.h / 2);
          // The ends leave by the outer face and turn just outside their column, clear of the labels between the
          // columns; each such link has its own lane, past every node it runs under or over.
          const lane = rounds[above ? 'up' : 'dn']++;
          const colOf = id => Object.entries(rect).filter(([o, q]) => q.x !== undefined && place[o]?.side === place[id]?.side && place[o]?.col === place[id]?.col).map(([, q]) => q);
          const sa = ra.cx < box.cx ? -1 : 1, sb = rb.cx < box.cx ? -1 : 1;
          const ax = sa < 0 ? ra.x : ra.x2, bx = sb < 0 ? rb.x : rb.x2;
          // On its way to the lane the line passes the nodes below (or above) its end and the labels stacked by them: it
          // keeps outside those too.
          const stacks = links.filter(m => m.label && rect[m.from] && rect[m.to] && place[m.from] && place[m.to] && place[m.from].side === place[m.to].side && place[m.from].col !== place[m.to].col)
            .map(m => {
              const inr = place[m.from].col < place[m.to].col ? m.from : m.to, q = rect[inr], sd = place[inr].side, w = labelW(m) + 12;
              const n = links.filter(o => o.label && (o.from === inr || o.to === inr) && place[o.from === inr ? o.to : o.from]?.col > place[inr].col).length;
              const x = sd < 0 ? q.x - 16 - w : q.x2 + 16;
              return { x, x2: x + w, y: q.cy - n * 15 - 12, y2: q.cy + n * 15 + 12, side: sd };
            });
          const vx = (id, s) => {
            const edge = s < 0 ? Math.min(...colOf(id).map(q => q.x)) : Math.max(...colOf(id).map(q => q.x2));
            const lanes = around.filter(a => a.out === s).map(a => a.x);
            let x = s < 0 ? Math.min(edge - 34, ...lanes.map(x => x - 28)) - lane * 14 : Math.max(edge + 34, ...lanes.map(x => x + 28)) + lane * 14;
            const cy = rect[id].cy, onWay = q => (above ? q.y < cy : q.y2 > cy);
            const obstacles = [...Object.entries(rect).filter(([o, q]) => q.x !== undefined && o !== id && place[o]?.side === s).map(([, q]) => q), ...stacks.filter(b => b.side === s)].filter(onWay);
            for (let moved = true; moved; ) {
              moved = false;
              for (const q of obstacles) {
                if (q.x - 14 < x && q.x2 + 14 > x) {
                  x = s < 0 ? q.x - 34 - lane * 14 : q.x2 + 34 + lane * 14;
                  moved = true;
                }
              }
            }
            return x;
          };
          const xa = vx(l.from, sa), xb = vx(l.to, sb);
          const under = Object.values(rect).filter(q => q.x !== undefined && q.x < Math.max(xa, xb) && q.x2 > Math.min(xa, xb));
          const y = above ? Math.min(box.y, ...under.map(q => q.y)) - 46 - lane * 34 : Math.max(box.y2, ...under.map(q => q.y2)) + 46 + lane * 34;
          const pts = [{ x: ax, y: ra.cy }, { x: xa, y: ra.cy }, { x: xa, y }, { x: xb, y }, { x: xb, y: rb.cy }, { x: bx, y: rb.cy }];
          edges.push({ id: `out${l.i}`, l, inner: false, scale: 1.1, arrow: true, d: roundedPath(pts, 24), tail: pts.slice(-2), source: l.from, target: l.to, label: l.label ? { x: box.cx, y } : null });
          continue;
        }
        const stacked = !(ra.x2 <= rb.x || rb.x2 <= ra.x) && (ra.y2 <= rb.y || rb.y2 <= ra.y);
        const down = ra.y2 <= rb.y;
        const lo = down ? ra.y2 : rb.y2, hi = down ? rb.y : ra.y;
        const between = !stacked ? [] : Object.entries(rect).filter(([id, q]) => id !== l.from && id !== l.to && q.x !== undefined
          && q.x < Math.min(ra.x2, rb.x2) && q.x2 > Math.max(ra.x, rb.x) && q.y < hi && q.y2 > lo).map(([, q]) => q);
        const blocked = between.length > 0;
        if (blocked) {
          // Other nodes sit between them in the column: go round on the side away from the box.
          const out = ra.cx < box.cx ? -1 : 1;
          // Opposite links between the same pair (and any others round the same side) take their own lane.
          const lo2 = Math.min(ra.cy, rb.cy), hi2 = Math.max(ra.cy, rb.cy);
          const lane = around.filter(a => a.out === out && a.lo < hi2 && a.hi > lo2).length;
          // Clear the wider of the two ends and of the nodes between them.
          const all = [ra, rb, ...between];
          const x = (out < 0 ? Math.min(...all.map(q => q.x)) - 46 : Math.max(...all.map(q => q.x2)) + 46) + out * lane * 18;
          around.push({ out, lo: lo2, hi: hi2, x });
          const A = { x: out < 0 ? ra.x : ra.x2, y: ra.cy + lane * 10 }, B = { x: out < 0 ? rb.x : rb.x2, y: rb.cy + lane * 10 };
          const dy = Math.sign(B.y - A.y) * 24;
          d = `M${A.x},${A.y} H${x - out * 24} Q${x},${A.y} ${x},${A.y + dy} V${B.y - dy} Q${x},${B.y} ${x - out * 24},${B.y} H${B.x}`;
          tail = [{ x: B.x + out * 10, y: B.y }, B];
          // The label hangs off the lane away from the column, unless a gap in the column next to the lane holds it
          // clear of the nodes and the labels already there: then it stays within the column's width.
          const w = labelW(l), mid = (A.y + B.y) / 2 + lane * 34, cx = x - out * (w / 2 - 12);
          const taken = [...Object.values(rect).filter(q => q.x !== undefined),
            ...edges.filter(e => !e.inner && e.label).map(e => ({ x: e.label.x - labelW(e.l) / 2, x2: e.label.x + labelW(e.l) / 2, y: e.label.y - 13, y2: e.label.y + 13 }))];
          const free = y => !taken.some(q => q.x < cx + w / 2 + 6 && q.x2 > cx - w / 2 - 6 && q.y < y + 19 && q.y2 > y - 19);
          const ys = [];
          for (let d = 0; d <= Math.abs(B.y - A.y) / 2 - 30; d += 4) ys.push(mid - d, mid + d);
          const y = ys.find(free);
          label = y === undefined ? { x: x + out * (w / 2 - 12), y: mid } : { x: cx, y };
        } else if (stacked) {
          const x = (Math.max(ra.x, rb.x) + Math.min(ra.x2, rb.x2)) / 2;
          const A = { x, y: down ? ra.y2 : ra.y }, B = { x, y: down ? rb.y : rb.y2 };
          d = `M${A.x},${A.y} L${B.x},${B.y}`;
          tail = [{ x, y: B.y + (down ? -10 : 10) }, B];
          label = { x, y: (A.y + B.y) / 2 + pairDy(l) };
        } else {
          const ltr = ra.cx < rb.cx;
          const A = { x: ltr ? ra.x2 : ra.x, y: ra.cy }, B = { x: ltr ? rb.x : rb.x2, y: rb.cy };
          const k = (Math.abs(B.x - A.x) / 2) * (ltr ? 1 : -1);
          d = `M${A.x},${A.y} C${A.x + k},${A.y} ${B.x - k},${B.y} ${B.x},${B.y}`;
          tail = [{ x: B.x - Math.sign(k) * 10, y: B.y }, B];
          label = { x: (A.x + B.x) / 2, y: (A.y + B.y) / 2 + pairDy(l) };
          // Between columns the label sits by the inner node (a queue has few writers, a producer may write to many).
          const pa = place[l.from], pb = place[l.to];
          if (pa && pb && pa.col !== pb.col) {
            const outer = pa.col < pb.col ? A : B, sgn = ltr === (outer === A) ? 1 : -1;
            // Labels of all such links at one node stack in the order of the nodes they lead to.
            const o = outer === A ? l.from : l.to, other = m => (m.from === o ? m.to : m.from);
            const ls = links.filter(m => m.label && (m.from === o || m.to === o) && place[other(m)] && place[other(m)].col !== place[o].col)
              .sort((m, n) => rect[other(m)].y - rect[other(n)].y);
            label = { x: outer.x + sgn * (labelW(l) / 2 + 16), y: outer.y + (ls.indexOf(l) - (ls.length - 1) / 2) * 30 };
          }
        }
        edges.push({ id: `out${l.i}`, l, inner: false, scale: 1.1, arrow: true, d, tail, source: l.from, target: l.to, label: l.label ? label : null });
      }
    }
  }

  // Outer link labels can sit beyond the nodes (links routed round a column); keep them in the overview fit.
  const pills = edges.filter(e => !e.inner && e.label).map(e => ({ x: e.label.x - labelW(e.l) / 2, y: e.label.y - 13, x2: e.label.x + labelW(e.l) / 2, y2: e.label.y + 13 }));
  const all = [...Object.values(rect).filter(r => r.x !== undefined), ...pills];
  const bounds = {
    x: Math.min(box.x, ...all.map(r => r.x)), y: Math.min(box.y, ...all.map(r => r.y)),
    x2: Math.max(box.x2, ...all.map(r => r.x2)), y2: Math.max(box.y2, ...all.map(r => r.y2)),
  };
  // World rects of components and modules (inner rects keep p, the ELK node in component units).
  const compRect = Object.fromEntries(
    [...comps, ...groups].map(c => {
      const p = innerPos[c.id];
      const a = toWorld({ x: p.x, y: p.y });
      return [c.id, { p, x: a.x, y: a.y, w: p.width * s, h: p.height * s, x2: a.x + p.width * s, y2: a.y + p.height * s, cx: a.x + (p.width * s) / 2, cy: a.y + (p.height * s) / 2 }];
    }),
  );
  // Module covers: a cover's text at title size tf: title, wrapped summary, then the members in as few columns as fit.
  const coverText = (gr, p, tf) => {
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
  while (coverFont > 20 && !groups.every(gr => coverText(gr, innerPos[gr.id], coverFont))) coverFont *= 0.96;
  const covers = Object.fromEntries(
    groups.map(gr => [gr.id, coverText(gr, innerPos[gr.id], coverFont) || { tf: coverFont, bf: coverFont * 0.62, lh: coverFont * 0.84, desc: null }]),
  );
  return { svc, comps, externals, links, nodeById, isComp, authOf, idpOf, groups, groupById, compsOf, cards, s, box, rect, compRect, covers, edges, bounds };
}
