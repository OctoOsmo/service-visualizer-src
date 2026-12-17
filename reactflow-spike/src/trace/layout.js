// Lays out a flow trace (see Trace.kt in the plugin) with ELK: where the flow comes in on the left, the classes of the
// service in the middle inside the service frame, the database, queues and HTTP APIs it ends in on the right.
import ELK from 'elkjs/lib/elk.bundled.js';
import { KIND } from '../theme.js';

const elk = new ELK();
const ctx = document.createElement('canvas').getContext('2d');
const FONT = '-apple-system, BlinkMacSystemFont, "Segoe UI", Inter, Roboto, sans-serif';
export const measure = (text, size, weight = 400, mono = false) => {
  ctx.font = `${weight} ${size}px ${mono ? 'ui-monospace, Menlo, monospace' : FONT}`;
  return ctx.measureText(text).width;
};

/** The tag over a class's name, by its kind. */
export const TAGS = { ...KIND, component: { tag: 'COMPONENT', color: '#cbd5e1' }, class: { tag: 'CLASS', color: '#94a3b8' } };

export const CARD = { pad: 14, head: 50, row: 22, min: 190, max: 420 };
const EXT = { w: 200, h: 64 };
const FRAME = 34;

// The step numbers of a link as text: "3", "3, 7", "3–6, 9".
export function stepsText(ns) {
  const s = [...ns].sort((a, b) => a - b);
  const out = [];
  for (let i = 0; i < s.length; ) {
    let j = i;
    while (j + 1 < s.length && s[j + 1] === s[j] + 1) j++;
    out.push(j - i >= 2 ? `${s[i]}–${s[j]}` : j > i ? `${s[i]}, ${s[j]}` : `${s[i]}`);
    i = j + 1;
  }
  return out.join(', ');
}

const triggerOf = (t, entry) => {
  const label = t.entry || entry?.label || '';
  if (/^(GET|POST|PUT|DELETE|PATCH|ANY) /.test(label)) return { kind: 'http', tag: 'HTTP REQUEST', label };
  if (label.startsWith('JMS ')) return { kind: 'queue', tag: 'JMS MESSAGE', label: label.slice(4) };
  if (label.startsWith('Timer ')) return { kind: 'timer', tag: 'TIMER', label: label.slice(6) };
  if (label.startsWith('Lambda ')) return { kind: 'lambda', tag: 'LAMBDA EVENT', label: label.slice(7) };
  return { kind: 'call', tag: 'CALL', label };
};

export async function layout(t) {
  const entry = t.nodes.find(n => n.entry);
  const trigger = triggerOf(t, entry);
  const cards = t.nodes.map(n => {
    if (n.external) return { n, w: Math.max(EXT.w, measure(n.label, 15, 700) + 64), h: EXT.h };
    const rows = n.methods.map(m => ({ t: (m.from ? '↳ ' : '') + m.signature + '   ' + stepsText(m.steps), indent: 14 * (m.level || 0) }));
    // The tag is 10px bold with 1px between letters, on one line ("ENTRY · REST CONTROLLER").
    const tag = (n.entry ? 'ENTRY · ' : '') + (TAGS[n.kind] || TAGS.class).tag;
    const w = Math.min(CARD.max, Math.max(CARD.min, measure(n.label, 15, 700) + 2 * CARD.pad, measure(tag, 10, 700) + tag.length + 2 * CARD.pad + 16, ...rows.map(r => measure(r.t, 12.5, 400, true) + r.indent + 2 * CARD.pad + 16)));
    return { n, w, h: CARD.head + Math.max(1, n.methods.length) * CARD.row + 10 };
  });
  // Links: one per pair of nodes and type, with every step that goes along it.
  const links = new Map();
  const add = (from, to, type, n, returns) => {
    const key = `${from}>${to}>${type}`;
    if (!links.has(key)) links.set(key, { id: `L${links.size}`, from, to, type, steps: [], returns: false });
    const l = links.get(key);
    if (n != null) l.steps.push(n);
    if (returns) l.returns = true;
  };
  // An HTTP request is answered; a message or a timer is not.
  if (entry) add('trigger', entry.id, trigger.kind === 'queue' ? 'jms' : trigger.kind === 'timer' ? 'schedule' : trigger.kind === 'http' ? 'http' : 'call', null, trigger.kind === 'http' || trigger.kind === 'call' || trigger.kind === 'lambda');
  for (const s of t.steps) add(s.from, s.to, s.type, s.n, s.returns);

  const graph = {
    id: 'root',
    layoutOptions: {
      'elk.algorithm': 'layered', 'elk.direction': 'RIGHT', 'elk.edgeRouting': 'ORTHOGONAL',
      'elk.spacing.nodeNode': '36', 'elk.layered.spacing.nodeNodeBetweenLayers': '110',
      'elk.spacing.edgeNode': '24', 'elk.spacing.edgeEdge': '14',
      'elk.layered.spacing.edgeNodeBetweenLayers': '24', 'elk.layered.spacing.edgeEdgeBetweenLayers': '14',
      'elk.layered.considerModelOrder.strategy': 'NODES_AND_EDGES',
      // Balanced: a node reached from several rows sits between them, the links go into it without a detour.
      'elk.layered.nodePlacement.strategy': 'BRANDES_KOEPF', 'elk.layered.nodePlacement.bk.fixedAlignment': 'BALANCED',
      'elk.layered.cycleBreaking.strategy': 'MODEL_ORDER',
    },
    children: [
      { id: 'trigger', width: Math.max(170, measure(trigger.label, 15, 700) + 2 * 22 + 12, measure(trigger.tag, 10, 700) + 2 * 22 + 12), height: 58,
        layoutOptions: { 'elk.layered.layering.layerConstraint': 'FIRST_SEPARATE' } },
      // Places the flow leaves to on the right; a queue the service also listens to sends the flow back in, so it stays free.
      ...cards.map(c => ({ id: c.n.id, width: c.w, height: c.h,
        ...(c.n.external && !t.steps.some(s => s.from === c.n.id) ? { layoutOptions: { 'elk.layered.layering.layerConstraint': 'LAST_SEPARATE' } } : {}) })),
    ],
    edges: [...links.values()].map(l => ({ id: l.id, sources: [l.from], targets: [l.to] })),
  };
  const res = await elk.layout(graph);
  const pos = Object.fromEntries(res.children.map(c => [c.id, c]));
  const routes = Object.fromEntries(res.edges.map(e => {
    const s = e.sections?.[0];
    return [e.id, s ? [s.startPoint, ...(s.bendPoints || []), s.endPoint] : []];
  }));
  const inner = cards.filter(c => !c.n.external).map(c => pos[c.n.id]);
  const frame = inner.length && {
    x: Math.min(...inner.map(p => p.x)) - FRAME, y: Math.min(...inner.map(p => p.y)) - FRAME - 22,
    x2: Math.max(...inner.map(p => p.x + p.width)) + FRAME, y2: Math.max(...inner.map(p => p.y + p.height)) + FRAME,
  };
  return {
    trigger: { ...trigger, ...pos.trigger },
    cards: cards.map(c => ({ ...c, ...pos[c.n.id] })),
    links: [...links.values()].map(l => ({ ...l, points: routes[l.id] })),
    frame: frame && { x: frame.x, y: frame.y, w: frame.x2 - frame.x, h: frame.y2 - frame.y },
  };
}
