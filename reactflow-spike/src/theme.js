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

// Semantic zoom without React re-renders: the canvas carries --k (current zoom) and an element is visible once its text is
// px·k screen pixels tall, fading in (smoothstep) between lo and hi pixels and optionally out between outLo and outHi.
const ramp = (px, lo, hi) => `clamp(0, (var(--k) * ${px} - ${lo}) / ${hi - lo}, 1)`;
const step = v => `var(${v}) * var(${v}) * (3 - 2 * var(${v}))`;
export const fade = (px, lo, hi, outLo, outHi) =>
  outLo === undefined
    ? { '--fi': ramp(px, lo, hi), opacity: `calc(${step('--fi')})` }
    : { '--fi': ramp(px, lo, hi), '--fo': ramp(px, outLo, outHi), opacity: `calc(${step('--fi')} * (1 - ${step('--fo')}))` };
