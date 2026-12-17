export const BG = '#0b1120';
export const DEAD = '#f87171'; // code that exists but never runs: drawn so it can be found and deleted

export const TYPE = {
  http: { color: '#60a5fa', width: 2.5, label: 'HTTP / REST call', arrow: true },
  jms: { color: '#34d399', width: 2.5, dash: [10, 7], label: 'JMS message (async)', arrow: true },
  sql: { color: '#a78bfa', width: 8, pipe: true, label: 'SQL / JDBC' },
  call: { color: '#7c8ba1', width: 1.8, label: 'In-process call', arrow: true },
  schedule: { color: '#fbbf24', width: 2.2, dash: [2, 6], label: 'Timer', arrow: true },
  auth: { color: '#facc15', width: 3, dash: [0.1, 8], label: 'Authentication', arrow: true },
};

export const KIND = {
  controller: { tag: 'REST CONTROLLER', color: '#60a5fa' },
  service: { tag: 'SERVICE', color: '#cbd5e1' },
  processor: { tag: 'PROCESSOR', color: '#cbd5e1' },
  listener: { tag: 'JMS LISTENER', color: '#34d399' },
  sender: { tag: 'JMS SENDER', color: '#34d399' },
  scheduler: { tag: 'SCHEDULER', color: '#fbbf24' },
  lambda: { tag: 'LAMBDA HANDLER', color: '#fb923c' },
  client: { tag: 'HTTP CLIENT', color: '#60a5fa' },
  repository: { tag: 'REPOSITORY', color: '#a78bfa' },
  system: { tag: 'SYSTEM', color: '#60a5fa', fill: '#0f1b33' },
  queue: { tag: 'QUEUE', color: '#34d399', fill: '#0c2620' },
  database: { tag: 'DATABASE', color: '#a78bfa', fill: '#1b1438' },
  idp: { tag: 'IDENTITY', color: '#facc15', fill: '#262008' },
};

export const clamp = (v, lo, hi) => Math.max(lo, Math.min(hi, v));
export const smooth = (v, lo, hi) => {
  const t = clamp((v - lo) / (hi - lo), 0, 1);
  return t * t * (3 - 2 * t);
};

// Semantic zoom without React re-renders: an element is visible once its text is px·k screen pixels tall, fading in
// (smoothstep) between lo and hi pixels and optionally out between outLo and outHi. applyZoom() sets the opacity of just
// the elements whose value changed; a zoom variable on the root would make Chrome restyle every element on each step.
let zoomNow = 1;
const fadeAt = ([px, lo, hi, outLo, outHi], k) => {
  let o = smooth(px * k, lo, hi);
  if (outLo !== undefined) o *= 1 - smooth(px * k, outLo, outHi);
  return Math.round(o * 50) / 50;
};
export const fade = (...spec) => ({ 'data-fade': spec.join(' '), style: { opacity: fadeAt(spec, zoomNow) } });
// Edge labels stop growing past `cap` px on screen; they shrink around their centre instead.
const capAt = (cap, k) => Math.round(Math.min(1, cap / k) * 100) / 100;
export const capScale = cap => ({ 'data-cap': cap, style: { transform: `scale(${capAt(cap, zoomNow)})` } });

export function applyZoom(root, k) {
  zoomNow = k;
  for (const e of root.querySelectorAll('[data-fade]')) {
    e.fadeSpec ||= e.dataset.fade.split(' ').map(Number);
    const o = fadeAt(e.fadeSpec, k);
    if (o !== e.fadeO) {
      e.style.opacity = o;
      e.style.visibility = o < 0.02 ? 'hidden' : '';
      e.fadeO = o;
    }
  }
  for (const e of root.querySelectorAll('[data-cap]')) {
    const f = capAt(+e.dataset.cap, k);
    if (f !== e.capF) {
      e.style.transform = `scale(${f})`;
      e.capF = f;
    }
  }
  // Only the lit flow shows halos and particles; their widths stay constant on screen.
  for (const e of root.querySelectorAll('.flowing .on .halo')) e.setAttribute('stroke-width', haloWidth());
  const p = particleSize();
  for (const e of root.querySelectorAll('.particle')) {
    e.setAttribute('r', p.r);
    e.setAttribute('stroke-width', p.strokeWidth);
  }
}
export const haloWidth = () => 11 / zoomNow;
export const particleSize = () => {
  const r = clamp(4 / zoomNow, 1.5, 12);
  return { r, strokeWidth: r * 1.5 };
};
