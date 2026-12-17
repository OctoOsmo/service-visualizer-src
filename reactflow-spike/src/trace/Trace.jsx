// The Flow Trace tab of the IntelliJ plugin: one flow through the code, class by class. The plugin pushes the trace with
// window.svTrace(trace) whenever the code changes; window.svIdeOpen({file, offset}) opens code in the IDE.
import { Fragment, useEffect, useLayoutEffect, useMemo, useRef, useState } from 'react';
import { Background, BaseEdge, Handle, Position, ReactFlow, useReactFlow } from '@xyflow/react';
import { KIND, TYPE } from '../theme.js';
import { CARD, TAGS, layout, stepsText } from './layout.js';
import { mapGestures } from '../wheel.js';
import { useMotion } from '../motion.js';

const ZOOM = { min: 0.05, max: 3 };
const open = (file, offset) => file && window.svIdeOpen?.(JSON.stringify({ file, offset }));
const H = () => (
  <>
    <Handle type="target" position={Position.Left} className="h" isConnectable={false} />
    <Handle type="source" position={Position.Right} className="h" isConnectable={false} />
  </>
);
const linkType = type => (type === 'async' ? 'jms' : TYPE[type] ? type : 'call');
// A node's look: picked, next to what is picked or hovered, or faded while something else is in focus.
const state = (sel, id) => (sel.picked === id ? ' picked' : sel.nodes.has(id) ? ' on' : sel.focus ? ' dim' : '');

/** Opened on the site as an example (?demo=1), not in the IDE. */
const DEMO = new URLSearchParams(location.search).has('demo');

// Dots running along a link, as on the map: forward for the call, back for the answer.
function Particles({ d, dirs, color, hidden }) {
  const ref = useRef(null);
  const [len, setLen] = useState(0);
  useLayoutEffect(() => setLen(ref.current?.getTotalLength() || 0), [d]);
  const dur = Math.max(1.1, len / 170), count = Math.max(1, Math.round(len / 240));
  return (
    <g style={{ visibility: hidden ? 'hidden' : 'visible' }}>
      <path ref={ref} d={d} fill="none" stroke="none" />
      {len > 0 && dirs.flatMap(rev => Array.from({ length: count }, (_, k) => (
        <circle key={`${rev}${k}`} r={rev ? 3.2 : 4} className={`particle${rev ? ' back' : ''}`} style={{ '--flow': color }}>
          <animateMotion dur={`${dur}s`} repeatCount="indefinite" begin={`${(-dur * (k + (rev ? 0.5 : 0))) / count}s`} path={d}
            {...(rev ? { keyPoints: '1;0', keyTimes: '0;1', calcMode: 'linear' } : {})} />
        </circle>
      )))}
    </g>
  );
}

function CardNode({ data: { c, sel, onStep, onNode, focus } }) {
  const n = c.n;
  const tag = TAGS[n.kind] || TAGS.class;
  return (
    <div className={`card${n.entry ? ' entry' : ''}${state(sel, n.id)}`} style={{ width: c.w, height: c.h, '--accent': tag.color }}>
      <H />
      <div className="card-head" onDoubleClick={() => open(n.file, n.offset)} title={`${n.qualified}\nClick for details, double-click to open the class`}>
        <span className="tag">{n.entry ? `ENTRY · ${tag.tag}` : tag.tag}</span>
        <span className="name">{n.label}</span>
      </div>
      {n.methods.map(m => (
        <div key={m.signature} className={`row${m.steps.some(s => s === sel.step) ? ' on' : ''}${m.from ? ' inner' : ''}${focus?.node === n.id && focus.signature === m.signature ? ' here' : ''}`}
          style={{ height: CARD.row, paddingLeft: 14 + 14 * (m.level || 0) }}
          onClick={e => { e.stopPropagation(); m.steps[0] ? onStep(m.steps[0]) : onNode(n.id); }} onDoubleClick={() => open(m.file, m.offset)}
          title={m.from ? `Called inside the class by ${m.from}\nDouble-click to open the method` : 'Double-click to open the method'}>
          <span className="sig">{focus?.node === n.id && focus.signature === m.signature && <span className="here-dot" title="You are here: the method the caret is in">●</span>}{m.from ? '↳ ' : ''}{m.signature}</span>
          <span className="nums">{stepsText(m.steps)}</span>
        </div>
      ))}
    </div>
  );
}

function ExternalNode({ data: { c, sel } }) {
  const n = c.n;
  const k = KIND[n.kind] || KIND.system;
  return (
    <div className={`ext${state(sel, n.id)}`} title="Click for details" style={{ width: c.w, height: c.h, '--accent': k.color, background: k.fill }}>
      <H />
      <span className="tag">{k.tag}</span>
      <span className="name">{n.label}</span>
      <span className="ops">{n.methods.map(m => m.name).filter((v, i, a) => a.indexOf(v) === i).join(', ')}</span>
    </div>
  );
}

function TriggerNode({ data: { t, sel } }) {
  return (
    <div className={`trigger${state(sel, 'trigger')}`} style={{ width: t.width, height: t.height }}>
      <H />
      <span className="tag">{t.tag}</span>
      <span className="name">{t.label}</span>
    </div>
  );
}

const FrameNode = ({ data: { f, title } }) => (
  <div className="frame" style={{ width: f.w, height: f.h }}>
    <span>{title}</span>
  </div>
);

function LinkEdge({ data: { l, sel, motion } }) {
  const pts = l.points;
  if (!pts?.length) return null;
  const t = TYPE[linkType(l.type)];
  const d = pts.map((p, i) => `${i ? 'L' : 'M'}${p.x},${p.y}`).join(' ');
  const on = sel.links.has(l.id);
  const dim = sel.focus && !on;
  // The label on the longest straight piece, the arrow at the end.
  let best = 0, at = pts[0];
  for (let i = 1; i < pts.length; i++) {
    const len = Math.hypot(pts[i].x - pts[i - 1].x, pts[i].y - pts[i - 1].y);
    if (len > best) { best = len; at = { x: (pts[i].x + pts[i - 1].x) / 2, y: (pts[i].y + pts[i - 1].y) / 2 }; }
  }
  const tip = pts[pts.length - 1], prev = pts[pts.length - 2] || pts[0];
  const a = Math.atan2(tip.y - prev.y, tip.x - prev.x);
  const p = ang => `${tip.x - Math.cos(a + ang) * 11},${tip.y - Math.sin(a + ang) * 11}`;
  const text = l.steps.length ? stepsText(l.steps) : '';
  const w = text.length * 7.2 + 16;
  // A picked step runs one way, or both when it answers; otherwise the link answers if any of its calls does.
  const step = sel.stepObj && l.steps.includes(sel.stepObj.n) ? sel.stepObj : null;
  const back = step ? step.returns : l.returns;
  // As on the map: the links of what is picked or hovered run; every link while nothing is, if so set in the plugin.
  const moving = motion.dots !== 'off' && (on || (motion.dots === 'all' && !sel.focus));
  return (
    <g className={`link${on ? ' on' : ''}`} style={{ '--dim': dim ? 0.16 : 1 }}>
      <path d={d} fill="none" stroke="transparent" strokeWidth={16} className="hit" />
      {on && <path d={d} fill="none" stroke="#38bdf8" strokeWidth={10} opacity={0.28} />}
      <BaseEdge path={d} style={{ stroke: t.color, strokeWidth: on ? t.width + 1 : Math.min(t.width, 3), strokeDasharray: t.dash?.join(' ') }} />
      <polygon points={`${tip.x},${tip.y} ${p(0.4)} ${p(-0.4)}`} fill={t.color} />
      <Particles d={d} dirs={back ? [false, true] : [false]} color={t.color} hidden={!moving} />
      {text && (
        <g transform={`translate(${at.x},${at.y})`}>
          <rect x={-w / 2} y={-11} width={w} height={22} rx={11} fill="#0b1120" stroke={on ? '#38bdf8' : t.color} strokeOpacity={0.8} />
          <text x={0} y={4.5} fontSize={12} fill="#e2e8f0" textAnchor="middle" fontFamily="ui-monospace, Menlo, monospace">{text}</text>
        </g>
      )}
    </g>
  );
}

const nodeTypes = { card: CardNode, ext: ExternalNode, trigger: TriggerNode, frame: FrameNode };
const edgeTypes = { link: LinkEdge };

function StepRow({ s, byId, sel, onStep, flat }) {
  const from = byId[s.from]?.label ?? s.from, to = byId[s.to];
  return (
    <div className={`step t-${linkType(s.type)}${s.n === sel.step ? ' on' : ''}`} style={{ paddingLeft: 10 + (flat ? 0 : Math.min(s.depth - 1, 8) * 12) }}
      onClick={() => onStep(s.n)} onDoubleClick={() => open(s.file, s.offset)} title="Click to show it on the diagram, double-click to open the call">
      <span className="n">{s.n}</span>
      <span className="what">
        <span className="from">{from}</span> → <b>{to?.external ? to.label : `${to?.label ?? s.to}.${s.method}`}</b>
        {to?.external && <span className="op"> {s.method}</span>}
        {s.returns && <span className="ret" title="Returns a value">↩</span>}
        {sel.here?.includes(s.n) && <span className="here" title="The method the caret is in">you are here</span>}
        {s.note && <span className="note">{s.note}</span>}
        {s.again && <span className="again">as in step {s.again}</span>}
      </span>
    </div>
  );
}

function Section({ title, steps, ...p }) {
  if (!steps.length) return null;
  return (
    <>
      <div className="sec">{title}</div>
      {steps.map(s => <StepRow key={s.n} s={s} flat {...p} />)}
    </>
  );
}

const KIND_TEXT = { controller: 'Entry point of the service', listener: 'Listens to messages', scheduler: 'Runs on a timer', lambda: 'AWS Lambda handler, runs on an event',
  repository: 'Reads and writes the database', client: 'Calls another system', service: 'Business logic', component: 'Spring component', class: 'Class' };

function NodeDetails({ n, t, ...p }) {
  const tag = n.id === 'trigger' ? null : n.external ? KIND[n.kind] || KIND.system : TAGS[n.kind] || TAGS.class;
  const into = t.steps.filter(s => s.to === n.id), out = t.steps.filter(s => s.from === n.id);
  return (
    <div className="details">
      <span className="tag" style={{ '--accent': tag?.color || '#38bdf8' }}>{n.entry ? `ENTRY · ${tag?.tag}` : tag?.tag || 'WHERE THE FLOW STARTS'}</span>
      <div className="title">{n.label}</div>
      {/* Long names wrap after a dot, not inside a word. */}
      {n.qualified && <div className="qn">{n.qualified.split('.').map((p, i, a) => <span key={i}>{p}{i < a.length - 1 && <>.<wbr /></>}</span>)}</div>}
      {!n.external && n.kind && <div className="kind">{KIND_TEXT[n.kind] || ''}</div>}
      {n.file && <button className="open" onClick={() => open(n.file, n.offset)}>Open in editor</button>}
      {!n.external && n.methods?.length > 0 && (
        <>
          <div className="sec">Methods in this flow</div>
          {n.methods.map(m => (
            <div key={m.signature} className={`meth${m.from ? ' inner' : ''}`} style={{ paddingLeft: 14 + 14 * (m.level || 0) }}
              onClick={() => (m.steps[0] ? p.onStep(m.steps[0]) : open(m.file, m.offset))} onDoubleClick={() => open(m.file, m.offset)}
              title={m.from ? `Called inside the class by ${m.from}` : 'Click to show it on the diagram, double-click to open it'}>
              <span>{m.from ? '↳ ' : ''}{m.signature}</span><span className="nums">{stepsText(m.steps)}</span>
            </div>
          ))}
        </>
      )}
      <Section title={n.external ? 'Called by' : 'Called by'} steps={into} t={t} {...p} />
      <Section title={n.external ? 'Operations' : 'Calls'} steps={n.external ? [] : out} t={t} {...p} />
      {n.external && <Section title="Then" steps={out} t={t} {...p} />}
    </div>
  );
}

function LinkDetails({ l, byId, t, ...p }) {
  const a = l.from === 'trigger' ? null : byId[l.from], b = byId[l.to];
  const steps = t.steps.filter(s => l.steps.includes(s.n));
  return (
    <div className="details">
      <span className="tag" style={{ '--accent': TYPE[linkType(l.type)].color }}>{TYPE[linkType(l.type)].label || l.type}</span>
      <div className="title">{a?.label ?? 'Request'} → {b?.label}</div>
      <div className="kind">{l.returns ? 'Calls and gets an answer back' : l.type === 'jms' || l.type === 'async' ? 'Sends a message, does not wait' : 'Calls, nothing comes back'}</div>
      <Section title={`${steps.length} step${steps.length === 1 ? '' : 's'} along this link`} steps={steps} byId={byId} t={t} {...p} />
    </div>
  );
}

function Panel({ t, byId, sel, lay, onStep, back }) {
  const ref = useRef();
  useEffect(() => {
    ref.current?.querySelector('.step.on')?.scrollIntoView({ block: 'nearest' });
  }, [sel.step]);
  const node = sel.node && (sel.node === 'trigger' ? { id: 'trigger', label: lay?.trigger.label } : byId[sel.node]);
  const link = sel.link && lay?.links.find(l => l.id === sel.link);
  return (
    <div className="steps glass" ref={ref}>
      {node || link ? (
        <>
          <div className="steps-head back" onClick={back} title="Esc">← {t.steps.length === 1 ? 'The step' : `All ${t.steps.length} steps`}</div>
          {node ? <NodeDetails n={node} t={t} byId={byId} sel={sel} onStep={onStep} /> : <LinkDetails l={link} t={t} byId={byId} sel={sel} onStep={onStep} />}
        </>
      ) : (
        <>
          <div className="steps-head">{t.steps.length} steps{t.truncated ? ' · stopped early, the flow goes on' : ''}</div>
          {t.steps.map(s => <StepRow key={s.n} s={s} byId={byId} sel={sel} onStep={onStep} />)}
        </>
      )}
    </div>
  );
}

/** The flow shown and, open, every flow the plugin saved for the service; like the map's picker. */
function FlowMenu({ pub }) {
  const [open, setOpen] = useState(false);
  const ref = useRef(null);
  useEffect(() => {
    if (!open) return;
    const away = e => !ref.current?.contains(e.target) && setOpen(false);
    const esc = e => e.key === 'Escape' && setOpen(false);
    addEventListener('pointerdown', away);
    addEventListener('keydown', esc);
    return () => { removeEventListener('pointerdown', away); removeEventListener('keydown', esc); };
  }, [open]);
  const href = id => `?model=${encodeURIComponent(pub.service)}&flow=${encodeURIComponent(id)}`;
  const k = pub.flows.findIndex(f => f.id === pub.flow);
  const near = d => pub.flows[((k < 0 ? (d > 0 ? -1 : 0) : k) + d + pub.flows.length) % pub.flows.length];
  const many = pub.flows.length > 1;
  // [ and ] step through the flows, as on the map.
  useEffect(() => {
    if (!many) return;
    const key = e => {
      if (e.metaKey || e.ctrlKey || e.altKey || (e.key !== '[' && e.key !== ']')) return;
      location.href = href(near(e.key === ']' ? 1 : -1).id);
    };
    addEventListener('keydown', key);
    return () => removeEventListener('keydown', key);
  });
  const label = pub.flows.find(f => f.id === pub.flow)?.label || pub.label;
  if (!pub.flows.length) return <b className="flow-name">{label}</b>;
  const step = (d, title) => (
    <a className="flow-step" href={href(near(d).id)} title={`${title}: ${near(d).label} (${d > 0 ? ']' : '['})`}>
      <svg width="10" height="10" viewBox="0 0 10 10" aria-hidden="true"><path d={d > 0 ? 'M3.5 2 6.5 5 3.5 8' : 'M6.5 2 3.5 5 6.5 8'} fill="none" stroke="currentColor" strokeWidth="1.6" strokeLinecap="round" strokeLinejoin="round" /></svg>
    </a>
  );
  return (
    <div className="flow-menu" ref={ref}>
      {many && step(-1, 'Previous flow')}
      <button type="button" className={open ? 'open' : ''} title="Another flow of the service" onClick={() => setOpen(o => !o)}>
        <span>{label}</span>
        <svg width="10" height="10" viewBox="0 0 10 10" aria-hidden="true"><path d="M2 3.5 5 6.5 8 3.5" fill="none" stroke="currentColor" strokeWidth="1.6" strokeLinecap="round" strokeLinejoin="round" /></svg>
      </button>
      {open && (
        <div className="flow-list">
          {pub.flows.map(f => (
            <a key={f.id} className={f.id === pub.flow ? 'current' : ''} href={href(f.id)}>{f.label}</a>
          ))}
        </div>
      )}
      {many && step(1, 'Next flow')}
    </div>
  );
}

export default function Trace() {
  const [t, setT] = useState(() => window.__svTrace || null);
  const [lay, setLay] = useState(null);
  const [step, setStep] = useState(null);
  // A picked class or system ({node}) or link ({link}); a step is picked with setStep.
  const [pick, setPick] = useState(null);
  const motion = useMotion();
  const [hover, setHoverNow] = useState(null);
  // Leaving a card for the gap next to it and coming back must not blink the whole diagram.
  const hoverTimer = useRef(0);
  const setHover = id => {
    clearTimeout(hoverTimer.current);
    if (id) hoverTimer.current = setTimeout(() => setHoverNow(id), 60);
    else hoverTimer.current = setTimeout(() => setHoverNow(null), 120);
  };
  const flow = useReactFlow();
  const fitted = useRef(null);

  useEffect(() => {
    const on = () => setT(window.__svTrace);
    addEventListener('sv-trace', on);
    return () => removeEventListener('sv-trace', on);
  }, []);
  useEffect(() => {
    if (!t?.nodes) {
      setLay(null);
      return;
    }
    let live = true;
    layout(t).then(l => live && setLay(l)).catch(e => console.error(e));
    return () => { live = false; };
  }, [t]);
  useEffect(() => {
    // Fit the view when another flow is shown, not when the same flow is rebuilt after an edit; a flow shown for the
    // caret's method opens on it.
    if (!lay || !t) return;
    const shown = `${t.entry}|${t.focus?.node ?? ''}|${t.focus?.signature ?? ''}`;
    if (fitted.current !== shown) {
      fitted.current = shown;
      setStep(t.focus?.steps?.[0] ?? null);
      setPick(t.focus && !t.focus.steps?.length ? { node: t.focus.node } : null);
      // A number is pixels in React Flow 13 (0.1 was no margin at all).
      requestAnimationFrame(() => flow.fitView({ padding: { x: '64px', y: '48px' }, maxZoom: 1.5 }));
    }
  }, [lay]);

  // The map's gestures. In the IDE the plugin sends the trackpad itself: svCommand({ type: 'wheel' | 'pinch', … }).
  const [canvas, setCanvas] = useState(null);
  useEffect(() => {
    if (!canvas) return;
    const g = mapGestures(canvas, flow, { limits: () => ({ min: ZOOM.min, max: ZOOM.max }) });
    window.svCommand = c => (c.type === 'wheel' ? g.wheel(c) : c.type === 'pinch' ? g.pinch(c.x, c.y, c.f) : undefined);
    return () => {
      g.detach();
      window.svCommand = undefined;
    };
  }, [flow, canvas]);

  const byId = useMemo(() => Object.fromEntries((t?.nodes || []).map(n => [n.id, n])), [t]);
  const chooseStep = n => { setPick(null); setStep(n); };
  const sel = useMemo(() => {
    const links = lay?.links || [];
    const s = step != null ? t?.steps?.find(x => x.n === step) : null;
    const here = t?.focus?.steps || [];
    if (s) return { here, step, stepObj: s, focus: true, nodes: new Set([s.from, s.to]), links: new Set(links.filter(l => l.steps.includes(s.n)).map(l => l.id)) };
    const id = pick?.node ?? hover;
    if (id) {
      const ls = links.filter(l => l.from === id || l.to === id);
      return { here, node: pick?.node, picked: pick?.node, focus: true, nodes: new Set([id, ...ls.flatMap(l => [l.from, l.to])]), links: new Set(ls.map(l => l.id)) };
    }
    if (pick?.link) {
      const l = links.find(x => x.id === pick.link);
      return { here, link: pick.link, focus: true, nodes: new Set(l ? [l.from, l.to] : []), links: new Set([pick.link]) };
    }
    return { here, focus: false, nodes: new Set(), links: new Set() };
  }, [t, lay, step, pick, hover]);
  useEffect(() => {
    const key = e => {
      if (!t?.steps?.length) return;
      if (e.key === 'ArrowDown' || e.key === 'j') setStep(s => Math.min(t.steps.length, (s ?? 0) + 1));
      else if (e.key === 'ArrowUp' || e.key === 'k') setStep(s => Math.max(1, (s ?? 2) - 1));
      else if (e.key === 'Escape') { setStep(null); setPick(null); }
      else if (e.key === 'Enter' && step) { const s = t.steps[step - 1]; open(s.file, s.offset); }
      else if (e.key === 'Enter' && pick?.node) { const n = byId[pick.node]; n && open(n.file, n.offset); }
      else return;
      e.preventDefault();
    };
    addEventListener('keydown', key);
    return () => removeEventListener('keydown', key);
  }, [t, step, pick, byId]);

  const { nodes, edges } = useMemo(() => {
    if (!lay) return { nodes: [], edges: [] };
    const entry = t.nodes.find(n => n.entry);
    const nodes = [];
    if (lay.frame) nodes.push({ id: 'frame', type: 'frame', position: { x: lay.frame.x, y: lay.frame.y }, data: { f: lay.frame, title: 'this service' }, selectable: false, draggable: false, zIndex: -1 });
    nodes.push({ id: 'trigger', type: 'trigger', position: { x: lay.trigger.x, y: lay.trigger.y }, data: { t: lay.trigger, sel }, draggable: false });
    for (const c of lay.cards) nodes.push({ id: c.n.id, type: c.n.external ? 'ext' : 'card', position: { x: c.x, y: c.y }, data: { c, sel, focus: t.focus, onStep: chooseStep, onNode: id => { setStep(null); setPick({ node: id }); } }, draggable: false });
    const edges = lay.links.map(l => ({ id: l.id, source: l.from, target: l.to, type: 'link', data: { l, sel, motion }, zIndex: sel.links.has(l.id) ? 2 : 1 }));
    return { nodes, edges, entry };
  }, [lay, sel, motion]);

  const pub = window.__svPublished;
  if (t?.error && t.published) return <div className="empty"><b>No trace to show</b><p>{t.error}</p><p><a href="./">← Service map</a></p></div>;
  if (t?.error) return <div className="empty"><b>Could not trace this flow</b><p>{t.error}</p><p>Press Rebuild to try again; the IDE log has the details.</p></div>;
  if (t?.gone) return <div className="empty">The traced method is gone. Choose a flow above, or put the caret in a method and press Trace from Caret.</div>;
  if (!t) return (
    <div className="empty">
      <b>Flow Trace</b>
      <p>Pick an endpoint, a listener or a timer above, or put the caret in any method and press <i>Trace from Caret</i>
        (also <i>Trace Flow from Here</i> in the editor's menu).</p>
      <p>The trace follows every call through the classes of the project, in the order they run, to the database, queues and
        HTTP calls the flow ends in. It is rebuilt from the code as you edit.</p>
    </div>
  );
  return (
    <div className="trace">
      {pub && (
        <div className="demo-note">
          {pub.service && <a className="back" href={`./?model=${encodeURIComponent(pub.service)}${pub.flow ? `&flow=${encodeURIComponent(pub.flow)}` : ''}`} title="Back to the flow on the service map">← {pub.service}</a>}
          <FlowMenu pub={pub} />
          <span>{pub.live
            ? <><b>From the IDE</b>: the code as it is now, traced by the Service Visualizer plugin, class by class.</>
            : <><b>Traced from the code</b>{pub.generated ? ` on ${pub.generated}` : ''} by the Service Visualizer plugin, class by class.</>}
            {pub.entries.length > 1 && <> Starts at {pub.entries.map((e, i) => (
              <Fragment key={i}>{i > 0 && ', '}{i === pub.entry ? <b>{e}</b> : <a href={`?model=${encodeURIComponent(pub.service)}&flow=${encodeURIComponent(pub.flow)}&entry=${i}`}>{e}</a>}</Fragment>
            ))}.</>}
          </span>
          <a className="get" href="https://plugins.jetbrains.com/plugin/36843" target="_blank" rel="noopener">Get the plugin</a>
        </div>
      )}
      {DEMO && (
        <div className="demo-note">
          <a className="back" href="./">← Service map</a>
          <span><b>An example.</b> In IntelliJ IDEA the Service Visualizer plugin draws this from your code: pick an endpoint, a
            listener or a timer, or put the caret in any method.</span>
          <a className="get" href="https://plugins.jetbrains.com/plugin/36843" target="_blank" rel="noopener">Get the plugin</a>
        </div>
      )}
      <div className="canvas" ref={setCanvas}>
        <ReactFlow nodes={nodes} edges={edges} nodeTypes={nodeTypes} edgeTypes={edgeTypes} minZoom={ZOOM.min} maxZoom={ZOOM.max} zoomOnScroll={false}
          nodesConnectable={false} elementsSelectable={false} proOptions={{ hideAttribution: true }}
          onPaneClick={() => { setStep(null); setPick(null); }}
          onNodeClick={(e, n) => { if (n.id !== 'frame') { setStep(null); setPick({ node: n.id }); } }}
          onEdgeClick={(e, ed) => { setStep(null); setPick({ link: ed.id }); }}
          onNodeMouseEnter={(e, n) => n.id !== 'frame' && setHover(n.id)} onNodeMouseLeave={() => setHover(null)}>
          {/* The dots move with the flow: panning repaints the whole canvas, and leaves no trails of the nodes behind. */}
          <Background gap={22} size={2.6} color="#1c2740" />
        </ReactFlow>
      </div>
      <Panel t={t} byId={byId} sel={sel} lay={lay} onStep={chooseStep} back={() => { setPick(null); setStep(null); }} />
    </div>
  );
}
