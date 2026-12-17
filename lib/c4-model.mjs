// Reads a LikeC4 workspace (*.c4) and builds the viewer model for one service.
//
// Conventions (see models/order-service.c4):
//   element of kind `service`  the service box; its children are the components
//   element of kind `module`   (optional, child of the service) a named group of components, drawn as a frame
//   technology                 caption; summary is the one-line subtitle
//   description                first paragraph is the text, '- ' lines become details (ops for relationships)
//   tag #authenticated         the call carries a token; metadata { idp '<id>' } names the identity provider that
//                              issued or checks it, when the service has more than one in that direction
//   tag #dead                  (element, relationship or dynamic view) code that exists but never runs
//   relationship kind          link type: http, jms, sql, call, schedule, auth
//   dynamic views              flows; step title and notes are the step text; `a <- b` is an answer back to a
import { LikeC4 } from 'likec4';

const FLOW_COLORS = ['#38bdf8', '#4ade80', '#fb923c', '#c084fc', '#f472b6', '#facc15', '#2dd4bf', '#f87171',
  '#a3e635', '#60a5fa', '#e879f9', '#fbbf24', '#34d399', '#fda4af', '#93c5fd', '#d8b4fe'];
const DEAD_COLOR = '#f87171';
const COMPONENT_KIND = { component: 'service' };

const textOf = v => (v == null ? '' : typeof v === 'string' ? v : v.md ?? v.txt ?? '');

function splitDescription(v) {
  const text = [];
  const details = [];
  for (const raw of textOf(v).split('\n')) {
    const line = raw.trim();
    if (line.startsWith('- ')) details.push(line.slice(2).trim());
    else if (line) text.push(line);
  }
  return { description: text.join(' '), details };
}

export async function loadWorkspace(dir) {
  const likec4 = await LikeC4.fromWorkspace(dir, { printErrors: false, logger: false });
  try {
    if (likec4.hasErrors()) {
      const errors = likec4.getErrors().map(e => `${e.sourceFsPath ?? ''}:${(e.range?.start?.line ?? 0) + 1} ${e.message}`);
      throw new Error(`Invalid LikeC4 model:\n${errors.join('\n')}`);
    }
    return await likec4.computedModel();
  } finally {
    await likec4.dispose?.();
  }
}

export function listServices(model) {
  return [...model.elementsOfKind('service')].map(e => ({ id: e.id, name: e.title, summary: e.hasSummary ? textOf(e.summary) : '' }));
}

/**
 * [viewer] (a toViewerModel result) with `traced`: the ids of its flows that the plugin's <service>.traces.json ([text])
 * has traces of; as it is when there is no such file, it does not parse or traces none of the flows.
 */
export function withTraces(viewer, text) {
  if (!text) return viewer;
  let flows;
  try {
    flows = JSON.parse(text).flows || {};
  } catch {
    return viewer;
  }
  const traced = viewer.flows.map(f => f.id).filter(id => flows[id]?.traces?.length);
  return traced.length ? { ...viewer, traced } : viewer;
}

export function toViewerModel(model, name) {
  const services = [...model.elementsOfKind('service')];
  const svcEl = name ? services.find(e => e.title === name || e.id === name) : services[0];
  if (!svcEl) throw new Error(`No element of kind 'service' named '${name}'. Known: ${services.map(e => e.title).join(', ') || 'none'}`);

  const inside = e => e.id === svcEl.id || e.isDescendantOf(svcEl);
  // Components are the service's children, or the children of its modules.
  const groups = [], comps = [];
  for (const c of svcEl.children()) {
    if (c.kind !== 'module') { comps.push([c, null]); continue; }
    groups.push(c);
    for (const m of c.children()) comps.push([m, c.id]);
  }
  const compIds = new Set(comps.map(([c]) => c.id));
  const groupIds = new Set(groups.map(g => g.id));

  const rels = [...model.relationships()].filter(r => inside(r.source) || inside(r.target));
  for (const r of rels) {
    for (const end of [r.source, r.target]) {
      if (inside(end) && end.id !== svcEl.id && !compIds.has(end.id)) {
        throw new Error(groupIds.has(end.id)
          ? `${end.id}: a module is only a frame; link to one of its components instead`
          : `${end.id}: only components (children of the service or of its modules) are drawn; link to ${end.parent.id} instead`);
      }
    }
  }
  const externals = new Map();
  for (const r of rels) for (const end of [r.source, r.target]) if (!inside(end)) externals.set(end.id, end);
  // One hop further, so chains like a broker → queue → listener show their far end.
  const direct = new Set(externals.keys());
  for (const r of model.relationships()) {
    if (rels.includes(r) || inside(r.source) || inside(r.target)) continue;
    if (!direct.has(r.source.id) && !direct.has(r.target.id)) continue;
    rels.push(r);
    for (const end of [r.source, r.target]) externals.set(end.id, end);
  }

  // Flows: dynamic views whose steps touch the service. Step relations give exact link membership.
  const flows = [];
  const flowsOfRel = new Map();
  for (const view of model.views()) {
    if (!view.isDynamicView()) continue;
    // A backward step `a <- b` (an answer going back to the caller) comes as b -> a without relations: use those of a -> b.
    // (LikeC4's own `dir: 'back'` is a layout hint and is set on ordinary steps too.)
    const reverse = e => [...model.relationships()].filter(r => r.source.id === e.target && r.target.id === e.source).map(r => r.id);
    const edges = view.$view.edges.map(e => {
      const back = !(e.relations || []).length && reverse(e);
      return back?.length ? { ...e, back: true, relations: back } : e;
    });
    if (!edges.some(e => [e.source, e.target].some(id => inside(model.element(id))))) continue;
    const id = view.id;
    const desc = textOf(view.$view.description);
    const dead = view.tags.includes('dead') || edges.some(e => (e.relations || []).some(rid => model.relationship(rid).isTagged('dead')));
    flows.push({
      id,
      label: view.title || id,
      ...(desc ? { description: desc } : {}),
      ...(dead ? { dead: true } : {}),
      color: dead ? DEAD_COLOR : FLOW_COLORS[flows.filter(f => !f.dead).length % FLOW_COLORS.length],
      path: edges.map(e => [e.source, e.target]),
      ...(edges.some(e => e.back) ? { returns: edges.filter(e => e.back).map(e => ({ from: e.source, to: e.target })) } : {}),
      steps: edges.map(e => {
        const note = textOf(e.notes);
        return note ? { text: e.label || '', note } : e.label || '';
      }),
    });
    for (const e of edges) {
      for (const rid of e.relations || []) {
        if (!flowsOfRel.has(rid)) flowsOfRel.set(rid, new Set());
        flowsOfRel.get(rid).add(id);
      }
    }
  }

  const node = (e, extra = {}) => {
    let { description, details } = splitDescription(e.description);
    // LikeC4 reports a lone `summary` as the description (and the description as summary when there is no summary).
    const summary = e.hasSummary ? textOf(e.summary) : e.$element?.summary ? description : '';
    if (!e.hasSummary && summary) description = '';
    const source = e.getMetadata?.('source');
    return {
      id: e.id,
      label: e.title,
      kind: COMPONENT_KIND[e.kind] || e.kind,
      ...(e.technology ? { caption: e.technology } : {}),
      ...(summary ? { summary } : {}),
      ...(description ? { description } : {}),
      ...(details.length ? { details } : {}),
      ...(source ? { source } : {}),
      ...(e.isTagged('dead') ? { dead: true } : {}),
      ...extra,
    };
  };

  const svc = node(svcEl);
  delete svc.kind;
  return {
    title: svcEl.title,
    subtitle: svc.summary || '',
    service: svc,
    flows,
    groups: groups.map(g => { const n = node(g); delete n.kind; return n; }),
    nodes: [...[...externals.values()].map(e => node(e)), ...comps.map(([c, g]) => node(c, { parent: svcEl.id, ...(g ? { group: g } : {}) }))],
    links: rels.map(r => {
      const { description, details } = splitDescription(r.$relationship.description);
      return {
        from: r.source.id,
        to: r.target.id,
        type: r.kind || 'call',
        ...(r.isTagged('authenticated') ? { auth: true } : {}),
        ...(r.getMetadata?.('idp') ? { idp: r.getMetadata('idp') } : {}),
        ...(r.getMetadata?.('auth') ? { scheme: r.getMetadata('auth') } : {}),
        ...(r.isTagged('dead') ? { dead: true } : {}),
        label: r.title || '',
        ...(description ? { description } : {}),
        ...(details.length ? { ops: details } : {}),
        flows: [...(flowsOfRel.get(r.id) || [])],
      };
    }),
  };
}
