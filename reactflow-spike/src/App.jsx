import { useCallback, useEffect, useLayoutEffect, useMemo, useRef, useState } from 'react';
import { MiniMap, ReactFlow, useReactFlow, useViewportStore } from '@xyflow/react';
import { F, buildGeometry } from './geometry.js';
import { BoxNode, ComponentNode, ExternalNode, GroupCoverNode, GroupNode, OverlayNode } from './nodes.jsx';
import { GeoEdge, flowDirs } from './edges.jsx';
import { ServicePicker } from './picker.jsx';
import { wheelGestures } from './wheel.js';
import { FLOW_SORTS, FlowBar, sortFlows, stepFlow } from './flows.jsx';
import { BG, DEAD, KIND, TYPE, applyZoom, clamp, smooth } from './theme.js';

const nodeTypes = { box: BoxNode, comp: ComponentNode, ext: ExternalNode, overlay: OverlayNode, grp: GroupNode, cover: GroupCoverNode };
const edgeTypes = { geo: GeoEdge };
const params = new URLSearchParams(location.search);
// A service's model is named by its title, which may hold spaces or other characters: keep it, encode it in the URL.
const modelName = params.get('model') || 'order-service';
const LEVELS = ['Overview', 'Components', 'Details'];
// Narrower than this (e.g. an IDE tool window) the bar wraps, the legend starts collapsed and the panel covers the map.
const NARROW = 720;
// Lower than this (e.g. a tool window docked at the bottom) the legend starts collapsed too.
const LOW = 560;
// Inside the IntelliJ plugin the IDE toolbar holds the controls (service, flows, levels, zoom, legend, map): the viewer
// reports its state through window.svIdePost and takes commands through window.svCommand.
const IDE = params.has('ide');
const ease = t => (t < 0.5 ? 4 * t * t * t : 1 - (-2 * t + 2) ** 3 / 2);

// Re-renders on every viewport change, so keep it tiny: it only hands the zoom to onView.
function ViewSync({ onView }) {
  const t = useViewportStore(s => s.transform);
  useLayoutEffect(() => onView(t[0], t[1], t[2]), [t, onView]);
  return null;
}

export default function App() {
  const rf = useReactFlow();
  const wrapRef = useRef(null), barRef = useRef(null), legendRef = useRef(null);
  const [loadedModel, setModel] = useState(null);
  // In the IDE the order comes from the plugin's settings (?sort=, then the 'sort' command).
  const [flowSort, setFlowSort] = useState(() => [params.get('sort'), IDE ? null : localStorage.getItem('viz.flowSort')].find(v => v in FLOW_SORTS) || 'name');
  useEffect(() => {
    if (!IDE) localStorage.setItem('viz.flowSort', flowSort);
  }, [flowSort]);
  // Number keys, [ / ], the IDE's flow list and the panels all follow this order.
  const model = useMemo(() => loadedModel && { ...loadedModel, flows: sortFlows(loadedModel.flows, flowSort) }, [loadedModel, flowSort]);
  const [geo, setGeo] = useState(null);
  const [error, setError] = useState(null);
  const [flow, setFlowId] = useState(null);
  const [selected, setSelected] = useState(null);
  const [panel, setPanel] = useState(null); // { node } | { link } | { flow }
  const [hover, setHover] = useState(null);
  const [legendOpen, setLegendOpen] = useState(() => (IDE ? params.get('legend') === '1' : innerWidth > NARROW && innerHeight > LOW));
  const [miniOpen, setMiniOpen] = useState(() => (IDE ? params.get('map') === '1' : localStorage.getItem('viz.minimap') === '1'));
  useEffect(() => {
    if (!IDE) localStorage.setItem('viz.minimap', miniOpen ? '1' : '0');
  }, [miniOpen]);
  // The map and zoom buttons, and the side panel, sit just above the legend, whose height depends on the window width.
  const [cornerBottom, setCornerBottom] = useState(76);
  useLayoutEffect(() => {
    // The side panel starts below the bar, which wraps onto two lines in a narrow window.
    const place = () => {
      // A collapsed legend is a small button on the left, so the corner goes down to the edge.
      const lg = legendRef.current;
      if (lg) setCornerBottom(lg.classList.contains('collapsed') ? 14 : innerHeight - lg.getBoundingClientRect().top + 10);
      wrapRef.current?.style.setProperty('--bar-bottom', `${barRef.current ? barRef.current.getBoundingClientRect().bottom : 0}px`);
    };
    const ro = new ResizeObserver(place);
    if (legendRef.current) ro.observe(legendRef.current);
    if (barRef.current) ro.observe(barRef.current);
    addEventListener('resize', place);
    return () => { ro.disconnect(); removeEventListener('resize', place); };
  }, []);
  const [flowMenu, setFlowMenu] = useState(false);
  const [level, setLevel] = useState(1);
  const [limits, setLimits] = useState({ min: 0.05, max: 4 });
  const st = useRef({}); // latest state for imperative handlers
  const wheelRef = useRef(null);
  st.current = { geo, flow, panel, legendOpen, selected, flowMenu };

  // A 'sv-reload' event (sent by the IDE plugin when a .c4 file changes) loads the model again, keeping the view; if the
  // model no longer builds, the old diagram stays with the error on top.
  const [reloadError, setReloadError] = useState(null);
  useEffect(() => {
    let loaded = false, seq = 0;
    const load = () => {
      const my = ++seq;
      fetch(`${import.meta.env.VITE_MODELS || './models'}/${encodeURIComponent(modelName)}.json`, { cache: 'no-store' })
        .then(r => (r.ok ? r.json() : r.text().then(t => Promise.reject(new Error(r.status === 422 ? t : `models/${modelName}.json: HTTP ${r.status} ${t}`)))))
        .then(async m => {
          const g = await buildGeometry(m);
          if (my !== seq) return;
          if (loaded) {
            const { flow: f, panel: p, selected: s } = st.current;
            const has = id => id === g.svc.id || !!g.nodeById[id];
            if (f && !m.flows.some(x => x.id === f)) setFlowId(null);
            if (s && !has(s)) setSelected(null);
            if (p && (p.link != null || (p.node && !has(p.node)) || (p.flow && !m.flows.some(x => x.id === p.flow)))) setPanel(null);
          }
          loaded = true;
          setModel(m);
          setGeo(g);
          setError(null);
          setReloadError(null);
          document.title = m.title || 'Service map';
        })
        .catch(e => {
          if (my !== seq) return; // a newer load is on its way
          const msg = e?.message || String(e);
          if (loaded) setReloadError(msg);
          else setError(msg);
        });
    };
    load();
    addEventListener('sv-reload', load);
    return () => removeEventListener('sv-reload', load);
  }, []);

  // ---------- view ----------
  const viewport = useCallback(() => {
    const top = (barRef.current ? barRef.current.getBoundingClientRect().bottom : 0) + 12;
    const bottom = st.current.legendOpen ? legendRef.current.getBoundingClientRect().top - 8 : innerHeight - 14;
    return { x: 24, y: top, w: innerWidth - 48 - (st.current.panel && innerWidth > NARROW ? 380 : 0), h: bottom - top - 12 };
  }, []);
  const fitK = useCallback(b => {
    const v = viewport();
    return Math.min(v.w / (b.x2 - b.x), v.h / (b.y2 - b.y));
  }, [viewport]);
  const presets = useCallback(() => {
    const { box, bounds, s } = st.current.geo;
    const k1 = fitK(bounds) * 0.96, k2 = fitK(box) * 0.97;
    // Details: at least readable cards (title ≥ 24px, past the module covers), at most 22px detail text.
    return { 1: k1, 2: k2, 3: Math.min(Math.max(k2 * 2.1, 14 / (F.detail * s)), 22 / (F.detail * s)) };
  }, [fitK]);
  const kLimits = useCallback(() => ({ min: presets()[1] * 0.5, max: 40 / (F.detail * st.current.geo.s) }), [presets]);
  const currentLevel = useCallback(k => {
    const p = presets();
    return k < Math.sqrt(p[1] * p[2]) ? 1 : k < Math.sqrt(p[2] * p[3]) ? 2 : 3;
  }, [presets]);

  const setView = useCallback((x, y, k) => {
    const { min, max } = kLimits();
    rf.setViewport({ x, y, zoom: clamp(k, min, max) });
  }, [rf, kLimits]);
  const zoomAt = useCallback((sx, sy, factor) => {
    const v = rf.getViewport(), { min, max } = kLimits();
    const k = clamp(v.zoom * factor, min, max);
    rf.setViewport({ x: sx - (sx - v.x) * (k / v.zoom), y: sy - (sy - v.y) * (k / v.zoom), zoom: k });
  }, [rf, kLimits]);

  // Fly with log-interpolated zoom, centring (cx, cy) in the free part of the screen.
  const anim = useRef(0);
  const flyTo = useCallback((cx, cy, k, ms = 750) => {
    cancelAnimationFrame(anim.current);
    const v = viewport(), cur = rf.getViewport(), { min, max } = kLimits();
    const sx = v.x + v.w / 2, sy = v.y + v.h / 2;
    const from = { cx: (sx - cur.x) / cur.zoom, cy: (sy - cur.y) / cur.zoom, lk: Math.log(cur.zoom) };
    const to = { cx, cy, lk: Math.log(clamp(k, min, max)) };
    const t0 = performance.now();
    const step = now => {
      const e = ease(Math.min(1, (now - t0) / ms));
      const kk = Math.exp(from.lk + (to.lk - from.lk) * e);
      rf.setViewport({ x: sx - (from.cx + (to.cx - from.cx) * e) * kk, y: sy - (from.cy + (to.cy - from.cy) * e) * kk, zoom: kk });
      if (e < 1) anim.current = requestAnimationFrame(step);
    };
    anim.current = requestAnimationFrame(step);
  }, [rf, viewport, kLimits]);
  const stop = useCallback(() => cancelAnimationFrame(anim.current), []);

  const flyToLevel = useCallback(lvl => {
    const { box, bounds, compRect, isComp } = st.current.geo, p = presets(), sel = st.current.selected;
    if (lvl === 1) flyTo((bounds.x + bounds.x2) / 2, (bounds.y + bounds.y2) / 2, p[1]);
    else if (lvl === 2) flyTo(box.cx, (box.y + box.y2) / 2, p[2]);
    else {
      const c = sel && isComp(sel) ? compRect[sel] : { cx: box.cx, cy: (box.y + box.y2) / 2 };
      flyTo(c.cx, c.cy, p[3]);
    }
  }, [presets, flyTo]);
  const flyToNode = useCallback(id => {
    const { compRect, rect, isComp, groupById } = st.current.geo, k = rf.getViewport().zoom, { max } = kLimits();
    if (isComp(id) || groupById[id]) {
      const r = compRect[id];
      flyTo(r.cx, r.cy, groupById[id] ? Math.min(fitK(r) * 0.92, max) : Math.max(presets()[3], Math.min(fitK(r) * 0.5, max)));
    } else if (rect[id]) flyTo(rect[id].cx, rect[id].cy, Math.max(k, presets()[1] * 1.6));
  }, [rf, kLimits, presets, fitK, flyTo]);
  const zoomBy = useCallback(f => {
    const v = viewport(), cur = rf.getViewport();
    flyTo((v.x + v.w / 2 - cur.x) / cur.zoom, (v.y + v.h / 2 - cur.y) / cur.zoom, cur.zoom * f, 350);
  }, [rf, viewport, flyTo]);

  // Zoom → text fades, overlay and the level indicator, without re-rendering the map. Opacities are set on the few
  // elements that use them rather than as variables on the root, which would restyle the whole map on every step.
  const onView = useCallback((x, y, k) => {
    const el = wrapRef.current;
    if (!el || !st.current.geo) return;
    const P = presets(), t = Math.log(k / P[1]) / Math.log(P[2] / P[1]);
    const ov = st.current.flow ? 0 : 1 - smooth(t, 0.2, 0.5);
    const ovt = st.current.flow ? 0 : 1 - smooth(t, 0.12, 0.32);
    applyZoom(el, k);
    el.querySelectorAll('.react-flow__node-overlay, .port-arrow').forEach(e => { e.style.opacity = ov.toFixed(3); });
    el.querySelectorAll('.ov-text').forEach(e => { e.style.opacity = ovt.toFixed(3); });
    el.style.backgroundSize = `${28 * k}px ${28 * k}px`;
    el.style.backgroundPosition = `${x}px ${y}px`;
    el.dataset.ov = ov > 0.5 ? 'on' : 'off';
    // Module covers fade out as card titles reach 11→16 px; once gone they stop catching the pointer.
    el.dataset.cover = F.title * st.current.geo.s * k < 15.6 ? 'on' : 'off';
    setLevel(currentLevel(k));
  }, [presets, currentLevel]);
  useEffect(() => {
    const v = rf.getViewport();
    if (geo) onView(v.x, v.y, v.zoom);
  }, [flow, geo, rf, onView]);

  // The overview fitted to the window. Until the user moves the map it is fitted again on resize: an IDE tool window
  // is often still tiny (or hidden) when the diagram loads.
  const fitted = useRef(null);
  const onInit = useCallback(() => {
    const { bounds } = st.current.geo, v = viewport(), k = presets()[1];
    if (!(v.w > 0 && v.h > 0 && k > 0)) {
      fitted.current = 'pending';
      return;
    }
    setLimits(kLimits());
    fitted.current = { x: v.x + v.w / 2 - ((bounds.x + bounds.x2) / 2) * k, y: v.y + v.h / 2 - ((bounds.y + bounds.y2) / 2) * k, zoom: k };
    rf.setViewport(fitted.current);
  }, [rf, viewport, presets, kLimits]);

  // Keep the centre on resize.
  useEffect(() => {
    let last = [innerWidth, innerHeight];
    const onResize = () => {
      const v = rf.getViewport(), f = fitted.current;
      if (st.current.geo && f && (f === 'pending' || (Math.abs(v.x - f.x) < 0.5 && Math.abs(v.y - f.y) < 0.5 && Math.abs(v.zoom - f.zoom) < 1e-6))) {
        last = [innerWidth, innerHeight];
        onInit();
        return;
      }
      rf.setViewport({ x: v.x + (innerWidth - last[0]) / 2, y: v.y + (innerHeight - last[1]) / 2, zoom: v.zoom });
      last = [innerWidth, innerHeight];
      if (st.current.geo) setLimits(kLimits());
    };
    addEventListener('resize', onResize);
    return () => removeEventListener('resize', onResize);
  }, [rf, kLimits, onInit]);

  // Wheel zooms by default (macOS mouse wheels report accelerated, arbitrary pixel deltas). A gesture switches to panning
  // once it shows trackpad traits: any horizontal component or fractional deltas. Pinch arrives as ctrl+wheel or Safari gestures.
  useEffect(() => {
    const el = wrapRef.current;
    if (!el || !geo) return;
    // gestureView: the viewport when the wheel gesture began, restored if a gesture taken for a mouse turns out a trackpad.
    const gesture = wheelGestures();
    let gk = 1, gestureView = null;
    // A mouse wheel moves in coarse notches; glide towards the target zoom instead of jumping.
    const glide = { k: 0, sx: 0, sy: 0, raf: 0 };
    const glideStep = () => {
      const cur = rf.getViewport().zoom, d = Math.log(glide.k / cur);
      if (Math.abs(d) < 0.002) {
        zoomAt(glide.sx, glide.sy, glide.k / cur);
        glide.raf = 0;
        return;
      }
      zoomAt(glide.sx, glide.sy, Math.exp(d * 0.22));
      glide.raf = requestAnimationFrame(glideStep);
    };
    const glideBy = (sx, sy, f) => {
      const { min, max } = kLimits();
      glide.k = clamp((glide.raf ? glide.k : rf.getViewport().zoom) * f, min, max);
      Object.assign(glide, { sx, sy });
      if (!glide.raf) glide.raf = requestAnimationFrame(glideStep);
    };
    const stopGlide = () => {
      cancelAnimationFrame(glide.raf);
      glide.raf = 0;
    };
    // Zoom, pan or pinch: wheel.js. `touch`: set when the IDE sends the wheel.
    const wheel = (e, touch) => {
      stop();
      const { timeStamp, deltaMode, deltaX, deltaY, ctrlKey, metaKey, shiftKey } = e;
      const { action, fresh, undo } = gesture({ timeStamp, deltaMode, deltaX, deltaY, ctrlKey, metaKey, shiftKey, touch });
      if (fresh) gestureView = rf.getViewport();
      if (undo && gestureView) {
        stopGlide();
        setView(gestureView.x, gestureView.y, gestureView.zoom);
      }
      const unit = e.deltaMode === 1 ? 18 : e.deltaMode === 2 ? innerHeight : 1;
      const v = rf.getViewport();
      if (action === 'pinch') {
        stopGlide();
        zoomAt(e.clientX, e.clientY, Math.exp(-clamp(e.deltaY * unit, -60, 60) * 0.01));
      } else if (action === 'pan') {
        stopGlide();
        setView(v.x - e.deltaX * unit, v.y - e.deltaY * unit, v.zoom);
      } else glideBy(e.clientX, e.clientY, Math.exp(-clamp(e.deltaY * unit, -120, 120) * 0.003));
    };
    const onWheel = e => {
      if (e.target.closest('.glass')) return;
      e.preventDefault();
      e.stopPropagation();
      wheel(e);
    };
    // The IDE sends the wheel itself: its off-screen browser rounds trackpad deltas to coarse whole steps.
    wheelRef.current = c => {
      const target = document.elementFromPoint(c.x, c.y);
      if (target?.closest('.glass')) {
        for (let n = target; n && n !== document.body; n = n.parentElement) {
          const o = getComputedStyle(n).overflowY;
          if ((o === 'auto' || o === 'scroll') && n.scrollHeight > n.clientHeight) return n.scrollBy(c.dx, c.dy);
        }
        return;
      }
      const e = { timeStamp: performance.now(), deltaMode: 0, deltaX: c.dx, deltaY: c.dy, ctrlKey: c.ctrl, metaKey: c.meta, shiftKey: false, clientX: c.x, clientY: c.y };
      wheel(e, c.touch);
    };
    const onGestureStart = e => {
      e.preventDefault();
      gk = rf.getViewport().zoom;
    };
    const onGesture = e => {
      e.preventDefault();
      zoomAt(e.clientX, e.clientY, (gk * e.scale) / rf.getViewport().zoom);
    };
    const onDown = () => {
      stop();
      stopGlide();
    };
    el.addEventListener('wheel', onWheel, { passive: false, capture: true });
    el.addEventListener('gesturestart', onGestureStart);
    el.addEventListener('gesturechange', onGesture);
    el.addEventListener('pointerdown', onDown, { capture: true });
    return () => {
      el.removeEventListener('wheel', onWheel, { capture: true });
      el.removeEventListener('gesturestart', onGestureStart);
      el.removeEventListener('gesturechange', onGesture);
      el.removeEventListener('pointerdown', onDown, { capture: true });
      wheelRef.current = null;
      stopGlide();
    };
  }, [rf, geo, zoomAt, setView, stop, kLimits]);

  // ---------- selection, flows ----------
  const select = useCallback(id => {
    setSelected(id);
    if (id) {
      setPanel({ node: id });
      st.current.panel = { node: id }; // a fly right after must already account for the panel
    }
  }, []);
  const closePanel = useCallback(() => {
    setSelected(null);
    setPanel(null);
  }, []);

  const setFlow = useCallback(id => {
    const { geo, flow, panel } = st.current;
    const next = flow === id ? null : id;
    setFlowId(next);
    setSelected(null);
    setHover(null);
    if (!next) {
      setPanel(null);
      return;
    }
    setPanel({ flow: next });
    st.current.panel = { flow: next }; // the fly below must already account for the panel
    st.current.flow = next;
    const k = rf.getViewport().zoom, lvl = currentLevel(k);
    if (lvl === 1 || !panel) {
      const ids = new Set(geo.links.filter(l => l.flows.includes(next)).flatMap(l => [l.from, l.to]));
      const rs = [geo.box, ...[...ids].map(n => geo.rect[n]).filter(r => r?.x !== undefined)];
      const b = { x: Math.min(...rs.map(r => r.x)), y: Math.min(...rs.map(r => r.y)), x2: Math.max(...rs.map(r => r.x2)), y2: Math.max(...rs.map(r => r.y2)) };
      if (lvl === 1) flyTo((b.x + b.x2) / 2, (b.y + b.y2) / 2, fitK(b) * 0.94);
      else flyToLevel(lvl);
    }
  }, [rf, currentLevel, flyTo, fitK, flyToLevel]);

  // ?flow=<id> (the way back from a flow's trace): the map opens with that flow picked.
  const flowFromUrl = useRef(IDE ? null : params.get('flow'));
  useEffect(() => {
    const id = flowFromUrl.current;
    if (!geo || !id) return;
    flowFromUrl.current = null;
    if (model.flows.some(f => f.id === id)) requestAnimationFrame(() => setFlow(id));
  }, [geo]);

  useEffect(() => {
    const onKey = e => {
      if (!st.current.geo || e.target.closest?.('input, textarea') || e.metaKey || e.ctrlKey || e.altKey) return;
      const flows = model.flows;
      if (e.key === '0' || e.key === '1') flyToLevel(1);
      else if (e.key === '2') flyToLevel(2);
      else if (e.key === '3') flyToLevel(3);
      else if (e.key >= '4' && e.key <= '9' && flows[+e.key - 4]) setFlow(flows[+e.key - 4].id);
      else if (e.key === ']' || e.key === '[') {
        const id = stepFlow(flows, st.current.flow, e.key === ']' ? 1 : -1);
        if (id) setFlow(id);
      }
      else if (e.key === '+' || e.key === '=') zoomBy(1.6);
      else if (e.key === '-') zoomBy(1 / 1.6);
      else if (e.key === 'f') toggleFullscreen();
      else if (e.key === 'm') setMiniOpen(o => !o);
      else if (e.key === 'Escape') {
        if (st.current.flowMenu) return setFlowMenu(false);
        if (st.current.flow) setFlow(st.current.flow);
        closePanel();
      }
    };
    addEventListener('keydown', onKey);
    return () => removeEventListener('keydown', onKey);
  }, [model, flyToLevel, setFlow, zoomBy, closePanel]);

  // ---------- Scripts (?debug): scripts/snapshot.mjs drives the view through window.__viz ----------
  useEffect(() => {
    if (!params.has('debug') || !geo) return;
    window.__viz = { flyToLevel, setFlow, presets, setView, box: geo.box };
    return () => delete window.__viz;
  }, [geo, flyToLevel, setFlow, presets, setView]);

  // ---------- IDE bridge ----------
  const cmd = useRef(null);
  cmd.current = c => {
    if (!st.current.geo) return;
    const flows = model.flows;
    if (c.type === 'flow') {
      if (st.current.flow !== (c.id || null)) setFlow(c.id || st.current.flow);
    } else if (c.type === 'step') {
      const id = stepFlow(flows, st.current.flow, c.d);
      if (id) setFlow(id);
    } else if (c.type === 'level') flyToLevel(c.n);
    else if (c.type === 'zoom') zoomBy(c.f);
    else if (c.type === 'pinch') zoomAt(c.x, c.y, c.f);
    else if (c.type === 'wheel') wheelRef.current?.(c);
    else if (c.type === 'legend') setLegendOpen(!!c.on);
    else if (c.type === 'map') setMiniOpen(!!c.on);
    else if (c.type === 'sort' && c.by in FLOW_SORTS) setFlowSort(c.by);
  };
  useEffect(() => {
    if (!IDE) return;
    window.svCommand = c => cmd.current(c);
    return () => delete window.svCommand;
  }, []);
  useEffect(() => {
    if (!IDE || !model) return;
    const state = JSON.stringify({
      model: modelName,
      title: model.title,
      subtitle: model.subtitle,
      flows: model.flows.map(f => ({ id: f.id, label: f.label, color: f.color, dead: !!f.dead, steps: (f.steps || []).length })),
      flow,
      level,
      modules: (geo?.groups.length ?? 0) > 0,
      legend: legendOpen,
      map: miniOpen,
    });
    const send = () => window.svIdePost?.(state);
    send();
    addEventListener('sv-ide', send);
    return () => removeEventListener('sv-ide', send);
  }, [model, geo, flow, level, legendOpen, miniOpen]);

  // ---------- React Flow elements ----------
  const { nodes, edges } = useMemo(() => {
    if (!geo) return { nodes: [], edges: [] };
    const { svc, box, comps, externals, rect, compRect, cards, s, authOf, links, groups, compsOf } = geo;
    const flowLinks = flow ? links.filter(l => l.flows.includes(flow)) : [];
    const on = new Set(flowLinks.flatMap(l => [l.from, l.to]));
    const hovLinks = hover ? links.filter(l => l.from === hover || l.to === hover) : [];
    const rel = new Set(hovLinks.flatMap(l => [l.from, l.to]));
    const cls = (id, base) => [base, 'el', on.has(id) && 'on', rel.has(id) && 'rel', selected === id && 'sel'].filter(Boolean).join(' ');
    // A module cover lights up with its components (flows, hover).
    const coverCls = gid => ['el', compsOf(gid).some(c => on.has(c.id)) && 'on', compsOf(gid).some(c => rel.has(c.id)) && 'rel'].filter(Boolean).join(' ');
    const nodes = [
      { id: svc.id, type: 'box', position: { x: box.x, y: box.y }, width: box.w, height: box.h, zIndex: 0, data: { svc, box }, className: cls(svc.id, 'box on') },
      ...groups.map(gr => {
        const r = compRect[gr.id];
        return { id: gr.id, type: 'grp', position: { x: r.x, y: r.y }, width: r.w, height: r.h, zIndex: 1, data: { gr, r, s }, className: cls(gr.id, gr.dead && 'dead') };
      }),
      ...comps.map(c => {
        const r = compRect[c.id];
        const auth = authOf[c.id] && [...authOf[c.id]].join(' · ');
        return { id: c.id, type: 'comp', position: { x: r.x, y: r.y }, width: r.w, height: r.h, zIndex: 3, data: { c, card: cards[c.id], s, auth }, className: cls(c.id, c.dead && 'dead') };
      }),
      ...groups.map(gr => {
        const r = compRect[gr.id];
        const lit = flow ? compsOf(gr.id).map(c => on.has(c.id)) : null;
        return { id: `__cover:${gr.id}`, type: 'cover', position: { x: r.x, y: r.y }, width: r.w, height: r.h, zIndex: 4, data: { gr, r, s, cover: geo.covers[gr.id], lit }, className: coverCls(gr.id) };
      }),
      { id: '__overlay', type: 'overlay', position: { x: box.x + 1.5, y: box.y + 52 }, width: box.w - 3, height: box.h - 53.5, zIndex: 5, data: { svc, box, count: comps.length, groups: groups.length }, className: 'overlay' },
      ...externals
        .filter(n => rect[n.id]?.x !== undefined)
        .map(n => {
          const r = rect[n.id];
          return { id: n.id, type: 'ext', position: { x: r.x, y: r.y }, width: r.w, height: r.h, zIndex: 6, data: { n, r }, className: cls(n.id, n.dead && 'dead') };
        }),
    ];
    const edgeCls = g => ['el', `t-${g.l.type}`, flowLinks.includes(g.l) && 'on', hovLinks.includes(g.l) && 'rel'].filter(Boolean).join(' ');
    const edges = geo.edges.map(g => ({
      id: g.id,
      source: g.source,
      target: g.target,
      type: 'geo',
      zIndex: g.inner ? 2 : 1,
      data: { g, s, hot: flowLinks.includes(g.l) && flowDirs(model.flows.find(f => f.id === flow), g.l) },
      className: edgeCls(g),
    }));
    // Outer-edge labels come after every outer line (same z-index, later in order), so no line crosses a pill.
    for (const g of geo.edges.filter(x => !x.inner && x.label))
      edges.push({ id: `${g.id}:label`, source: g.source, target: g.target, type: 'geo', zIndex: 1, data: { g, s, labelOnly: true }, className: edgeCls(g) });
    return { nodes, edges };
  }, [geo, flow, hover, selected]);

  const onNodeClick = useCallback((e, n) => {
    if (n.id === '__overlay') flyToLevel(2);
    else if (n.type === 'cover') {
      select(n.data.gr.id);
      flyToNode(n.data.gr.id);
    } else select(n.id);
  }, [flyToLevel, select, flyToNode]);
  const onNodeDoubleClick = useCallback((e, n) => {
    if (n.type === 'comp' || n.type === 'ext' || n.type === 'grp') flyToNode(n.id);
    else if (n.type === 'cover') flyToNode(n.data.gr.id);
  }, [flyToNode]);
  const onDoubleClick = useCallback(e => {
    if (e.target.closest('.glass') || e.target.closest('.react-flow__node-comp, .react-flow__node-ext, .react-flow__node-grp, .react-flow__node-cover')) return;
    const v = rf.getViewport();
    flyTo((e.clientX - v.x) / v.zoom, (e.clientY - v.y) / v.zoom, v.zoom * 2, 500);
  }, [rf, flyTo]);
  const onEdgeClick = useCallback((e, edge) => {
    setSelected(null);
    setPanel({ link: edge.data.g.l.i });
  }, []);
  const onPaneClick = useCallback(() => {
    setSelected(null);
    if (!st.current.flow) setPanel(null);
  }, []);
  const onNodeMouseEnter = useCallback((e, n) => {
    if (!st.current.flow && (n.type === 'comp' || n.type === 'ext')) setHover(n.id);
  }, []);
  const onNodeMouseLeave = useCallback(() => setHover(null), []);
  const goto = useCallback(id => {
    select(id);
    flyToNode(id);
  }, [select, flyToNode]);

  if (error) return <div className="error">Cannot load model: {error}</div>;
  const activeFlow = model?.flows.find(f => f.id === flow);

  return (
    <div ref={wrapRef} className={`app${IDE ? ' ide' : ''}${flow ? ' flowing' : ''}${hover ? ' hovering' : ''}${panel ? ' panel-open' : ''}`} style={{ '--flow': activeFlow?.color, '--legend-clear': `${cornerBottom}px` }} onDoubleClick={onDoubleClick}>
      {geo && (
        <ReactFlow
          nodes={nodes}
          edges={edges}
          nodeTypes={nodeTypes}
          edgeTypes={edgeTypes}
          onInit={onInit}
          onNodeClick={onNodeClick}
          onNodeDoubleClick={onNodeDoubleClick}
          onEdgeClick={onEdgeClick}
          onPaneClick={onPaneClick}
          onNodeMouseEnter={onNodeMouseEnter}
          onNodeMouseLeave={onNodeMouseLeave}
          minZoom={limits.min}
          maxZoom={limits.max}
          zIndexMode="manual"
          zoomOnScroll={false}
          zoomOnDoubleClick={false}
          nodesDraggable={false}
          nodesConnectable={false}
          nodesFocusable={false}
          edgesFocusable={false}
          elementsSelectable={false}
          proOptions={{ hideAttribution: true }}
        >
          <ViewSync onView={onView} />
        </ReactFlow>
      )}

      {reloadError && <div className="reload-error glass" title={reloadError}>Model does not build, showing the last good one: {reloadError}</div>}
      {!IDE && <div ref={barRef} className="bar glass">
        <ServicePicker current={modelName} title={model?.title || 'Loading…'} subtitle={model?.subtitle} />
        {model && <FlowBar flows={model.flows} flow={flow} setFlow={setFlow} menuOpen={flowMenu} setMenuOpen={setFlowMenu} sort={flowSort} setSort={setFlowSort} />}
        {/* The site only (the bar is not shown in the IDE, where Flow Trace is a tab of its own): an example trace. */}
        <a className="bar-link" href="trace.html?demo=1" title="What the IntelliJ plugin draws from the code: one request, call by call">
          Flow Trace
        </a>
        <div className="seg" title="Detail level (1, 2, 3)">
          {LEVELS.map((l, i) => (
            <button key={l} className={level === i + 1 ? 'active' : ''} onClick={() => flyToLevel(i + 1)}>
              {i === 1 && geo?.groups.length ? 'Modules' : l}
            </button>
          ))}
        </div>
        <button className="icon-btn" title="Full screen (F)" onClick={toggleFullscreen}>
          ⛶
        </button>
      </div>}

      <Panel geo={geo} model={model} panel={panel} flow={flow} onClose={() => (flow ? setFlow(flow) : closePanel())} goto={goto} onFlow={id => flow !== id && setFlow(id)} />

      <div ref={legendRef} className={`legend glass${legendOpen ? '' : ' collapsed'}`}>
        {!IDE && (
          <button className="legend-toggle" title="Show / hide legend" onClick={() => setLegendOpen(o => !o)}>
            LEGEND
          </button>
        )}
        {legendOpen && <Legend groups={geo?.groups.length > 0} dead={!!model && (model.flows.some(f => f.dead) || model.links.some(l => l.dead) || model.nodes.some(n => n.dead))} />}
      </div>
      <div className="corner" style={{ bottom: cornerBottom }}>
        <div className={`minimap glass${miniOpen ? '' : ' collapsed'}`}>
          {!IDE && (
            <button className="minimap-toggle" title="Show / hide the map (M)" onClick={() => setMiniOpen(o => !o)}>
              MAP
            </button>
          )}
          {miniOpen && geo && <MiniMap pannable zoomable nodeColor={n => miniColor(n, activeFlow?.color)} nodeStrokeWidth={0} bgColor="#0b1120" maskColor="rgba(2, 6, 23, 0.62)" maskStrokeColor="rgba(203, 213, 225, 0.45)" maskStrokeWidth={1} style={{ position: 'static', margin: 0, width: 340, height: 230 }} />}
        </div>
        {!IDE && (
          <div className="zoom glass">
            <button className="icon-btn" title="Zoom in (+)" onClick={() => zoomBy(1.6)}>
              +
            </button>
            <button className="icon-btn" title="Zoom out (−)" onClick={() => zoomBy(1 / 1.6)}>
              −
            </button>
          </div>
        )}
      </div>
    </div>
  );
}

// Minimap colours: the service box and modules as dark plates, components and neighbours in their kind's colour;
// with a flow on, its nodes in the flow colour and the rest dimmed.
function miniColor(n, flowColor) {
  if (n.type === 'box') return '#111a2e';
  if (n.type === 'grp') return '#18233a';
  if (n.type !== 'comp' && n.type !== 'ext') return 'transparent';
  if (flowColor && n.className.split(' ').includes('on')) return flowColor;
  const k = n.type === 'comp' ? KIND[n.data.c.kind] || KIND.service : KIND[n.data.n.kind] || KIND.system;
  return `${k.color}${flowColor ? '26' : n.type === 'comp' ? '8c' : 'b3'}`;
}

function toggleFullscreen() {
  if (document.fullscreenElement) document.exitFullscreen();
  else document.documentElement.requestFullscreen();
}

const Chip = ({ color, children, className = '', onClick }) => (
  <span className={`chip ${className}`} style={{ '--c': color }} onClick={onClick}>
    {children}
  </span>
);
const TypeChips = ({ l, idpOf }) => (
  <>
    <Chip color={TYPE[l.type].color}>{l.type.toUpperCase()}</Chip>
    {l.auth && <Chip className="auth">{idpOf(l).toUpperCase()}</Chip>}
    {l.dead && <Chip className="dead">UNUSED</Chip>}
  </>
);
// Long paths wrap after a slash rather than mid-name.
const breakable = (path) => path.split('/').flatMap((part, i) => (i ? [<wbr key={i} />, '/' + part] : [part]));
// In the IDE each file or folder of `source` opens in the editor / project view.
const Source = ({ source }) => (
  <div className="src">
    {IDE
      ? source.split(',').map((x, i) => (
          <span key={i}>
            {i > 0 && ', '}
            <a title="Open in the IDE" onClick={() => window.svIdeOpen?.(x.trim())}>
              {breakable(x.trim())}
            </a>
          </span>
        ))
      : breakable(source)}
  </div>
);
const DeadNote = ({ what }) => <p className="dead-note">✕ Unused: this {what} exists in the code but never runs. Candidate for deletion.</p>;

function Panel({ geo, model, panel, flow, onClose, goto, onFlow }) {
  const [last, setLast] = useState(null);
  if (panel && panel !== last) setLast(panel); // keep the content while the panel slides out
  const p = panel || last;
  let body = null;
  if (geo && p) {
    const { svc, nodeById, links, idpOf, groupById, compsOf } = geo;
    const nameOf = id => (id === svc.id ? svc.label : nodeById[id]?.label || id);
    const flowById = Object.fromEntries(model.flows.map(f => [f.id, f]));
    // With a flow on, what takes part in it stands out and the rest fades.
    const flowLinks = flow ? links.filter(l => l.flows.includes(flow)) : [];
    const flowIds = new Set(flowLinks.flatMap(l => [l.from, l.to]));
    const flowCls = on => (flow ? (on ? 'in-flow' : 'off-flow') : undefined);
    const flowChip = f => (
      <Chip key={f.id} className={`flow${f.dead ? ' dead' : ''}${f.id === flow ? ' current' : ''}`} color={f.dead ? DEAD : f.color} onClick={() => onFlow(f.id)}>
        {f.dead ? '✕ ' : ''}
        {f.label}
      </Chip>
    );
    // Flows through a set of nodes, as chips that switch the flow on.
    const flowChips = ids => {
      const fs = model.flows.filter(f => links.some(l => l.flows.includes(f.id) && (ids.has(l.from) || ids.has(l.to))));
      return fs.length > 0 && (
        <>
          <h3>Flows</h3>
          <p className="flow-chips">{fs.map(flowChip)}</p>
        </>
      );
    };
    const row = (l, dir) => {
      const other = dir === 'out' ? l.to : l.from;
      return (
        <li key={`${dir}${l.i}`} className={flowCls(flowLinks.includes(l))} onClick={() => goto(other)}>
          <TypeChips l={l} idpOf={idpOf} /> {dir === 'out' ? '→' : '←'} <b>{nameOf(other)}</b>
          {l.label && <div className="muted">{l.label}</div>}
        </li>
      );
    };
    if (p.node && groupById[p.node]) {
      const gr = groupById[p.node], members = compsOf(p.node), ids = new Set(members.map(c => c.id));
      const ext = links.filter(l => ids.has(l.from) !== ids.has(l.to));
      body = (
        <>
          <div className="kind" style={{ color: '#94a3b8' }}>
            MODULE
          </div>
          <h2>{gr.label}</h2>
          {gr.dead && <DeadNote what="module" />}
          {gr.source && <Source source={gr.source} />}
          <p>{gr.description || ''}</p>
          <h3>Components</h3>
          <ul className="links">
            {members.map(c => (
              <li key={c.id} className={flowCls(flowIds.has(c.id))} onClick={() => goto(c.id)}>
                <b>{c.label}</b>
                {c.description && <div className="muted">{c.description.split('. ')[0]}</div>}
              </li>
            ))}
          </ul>
          {flowChips(ids)}
          {ext.length > 0 && (
            <>
              <h3>Connections</h3>
              <ul className="links">{ext.map(l => row(l, ids.has(l.from) ? 'out' : 'in'))}</ul>
            </>
          )}
        </>
      );
    } else if (p.node) {
      const n = p.node === svc.id ? svc : nodeById[p.node], k = KIND[n.kind];
      const ins = links.filter(l => l.to === p.node), outs = links.filter(l => l.from === p.node);
      body = (
        <>
          {k && (
            <div className="kind" style={{ color: k.color }}>
              {k.tag}
            </div>
          )}
          <h2>{n.label}</h2>
          {n.dead && <DeadNote what={p.node === svc.id ? 'service' : k?.tag?.toLowerCase() || 'element'} />}
          {n.source && <Source source={n.source} />}
          <p>{n.description}</p>
          {n.details?.length > 0 && (
            <ul className="details">
              {n.details.map((x, i) => (
                <li key={i}>{x}</li>
              ))}
            </ul>
          )}
          {p.node !== svc.id && flowChips(new Set([p.node]))}
          {ins.length > 0 && (
            <>
              <h3>Incoming</h3>
              <ul className="links">{ins.map(l => row(l, 'in'))}</ul>
            </>
          )}
          {outs.length > 0 && (
            <>
              <h3>Outgoing</h3>
              <ul className="links">{outs.map(l => row(l, 'out'))}</ul>
            </>
          )}
        </>
      );
    } else if (p.link !== undefined) {
      const l = links[p.link];
      body = (
        <>
          <div className="kind" style={{ color: TYPE[l.type].color }}>
            {TYPE[l.type].label}
          </div>
          <h2>
            {nameOf(l.from)} → {nameOf(l.to)}
          </h2>
          {l.dead && <DeadNote what="link" />}
          <p>
            <TypeChips l={l} idpOf={idpOf} /> {l.label}
          </p>
          {l.ops?.length > 0 && (
            <>
              <h3>Operations</h3>
              <ul className="details mono">
                {l.ops.map((x, i) => (
                  <li key={i}>{x}</li>
                ))}
              </ul>
            </>
          )}
          {l.auth && <p className="muted">Authenticated with {idpOf(l)}.</p>}
          {l.flows.length > 0 && (
            <>
              <h3>Flows</h3>
              <p className="flow-chips">{l.flows.map(f => flowChip(flowById[f]))}</p>
            </>
          )}
        </>
      );
    } else if (p.flow) {
      const f = flowById[p.flow];
      body = (
        <>
          <div className="kind" style={{ color: f.dead ? DEAD : f.color }}>
            {f.dead ? '✕ UNUSED FLOW' : 'FLOW'}
          </div>
          <h2>{f.label}</h2>
          {f.dead && <DeadNote what="flow" />}
          {f.description && <p>{f.description}</p>}
          {/* On the site: the flow class by class, as the plugin traced it from the code (in the IDE: its Flow Trace tab). */}
          {!IDE && model.traced?.includes(f.id) && (
            <p><a className="trace-link" href={`trace.html?model=${encodeURIComponent(modelName)}&flow=${encodeURIComponent(f.id)}`}>Trace by classes →</a></p>
          )}
          <ol className="steps" style={{ '--c': f.color }}>
            {(f.steps || []).map((x, i) => (
              <li key={i}>
                {typeof x === 'string' ? x : x.text}
                {x.note && <div className="muted">{x.note}</div>}
              </li>
            ))}
          </ol>
        </>
      );
    }
  }
  return (
    <aside className={`panel glass${panel ? ' open' : ''}`}>
      <button className="panel-close" title="Close (Esc)" onClick={onClose}>
        ✕
      </button>
      {body}
    </aside>
  );
}

function Legend({ groups, dead }) {
  const sample = t => {
    const c = TYPE[t];
    if (c.pipe)
      return (
        <svg width="46" height="14">
          <path d="M3,7 H43" stroke={c.color} strokeWidth="8" />
          <path d="M3,7 H43" stroke={BG} strokeWidth="3" />
        </svg>
      );
    return (
      <svg width="46" height="14">
        <path d="M3,7 H34" stroke={c.color} strokeWidth={Math.min(c.width, 3)} strokeLinecap="round" strokeDasharray={c.dash?.join(' ')} className={t === 'jms' ? 'march' : ''} />
        {c.arrow && <polygon points="44,7 34,2 34,12" fill={c.color} />}
      </svg>
    );
  };
  const shapes = { system: 'External system', queue: 'Message queue', database: 'Database', idp: 'Identity provider' };
  return (
    <div className="legend-body">
      {['http', 'jms', 'sql', 'call', 'schedule', 'auth'].map(t => (
        <div key={t}>
          {sample(t)}
          <span>{TYPE[t].label}</span>
        </div>
      ))}
      <div>
        <svg width="46" height="18">
          <g transform="translate(23,9)">
            <rect x="-5" y="-1" width="10" height="8" rx="1.5" fill={TYPE.auth.color} />
            <path d="M-3,-1 v-2.5 a3,3 0 0 1 6,0 v2.5" fill="none" stroke={TYPE.auth.color} strokeWidth="1.6" />
          </g>
        </svg>
        <span>Authenticated call</span>
      </div>
      <hr />
      {groups && (
        <div>
          <svg width="46" height="18">
            <rect x="3" y="2" width="40" height="14" rx="4" fill="#101b31" stroke="#3b4d70" strokeWidth="1.5" strokeDasharray="4 3" />
          </svg>
          <span>Module (group of components)</span>
        </div>
      )}
      {dead && (
        <>
          <div>
            <svg width="46" height="14">
              <path d="M3,7 H34" stroke={DEAD} strokeWidth="2.5" strokeLinecap="round" strokeDasharray="2 7" />
              <polygon points="44,7 34,2 34,12" fill={DEAD} />
            </svg>
            <span style={{ color: DEAD }}>✕ Unused code (never runs)</span>
          </div>
          <hr />
        </>
      )}
      {Object.entries(shapes).map(([k, label]) => (
        <div key={k}>
          <span className={`nsample ${k}`} style={{ '--c': KIND[k].color }} />
          <span>{label}</span>
        </div>
      ))}
      <div className="hint">Pinch or mouse wheel to zoom · two-finger scroll or drag to pan · double-click to dive in · M map</div>
    </div>
  );
}
