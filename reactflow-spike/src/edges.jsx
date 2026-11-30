// Edges ignore React Flow's handle coordinates and draw the path computed in geometry.js (curves for outer links,
// ELK's orthogonal routes for links between components). Inner edges are drawn at the components' scale s.
import { useLayoutEffect, useRef, useState } from 'react';
import { F, LABEL_MAX, measure } from './geometry.js';
import { BG, DEAD, TYPE, capScale, fade, haloWidth, particleSize } from './theme.js';
import { Icon } from './nodes.jsx';

const Arrow = ({ tip, from, color, size, className }) => {
  const a = Math.atan2(tip.y - from.y, tip.x - from.x);
  const p = ang => `${tip.x - Math.cos(a + ang) * size},${tip.y - Math.sin(a + ang) * size}`;
  return <polygon points={`${tip.x},${tip.y} ${p(0.42)} ${p(-0.42)}`} fill={color} className={className} />;
};

function Pill({ l, size, h }) {
  const t = TYPE[l.type];
  const badge = l.auth ? 'lock' : l.type === 'schedule' ? 'clock' : null;
  const label = l.dead ? `✕ ${l.label}` : l.label;
  const w = measure(label, size, 500) + 22 + (badge ? 22 : 0);
  return (
    <>
      <rect x={-w / 2} y={-h / 2} width={w} height={h} rx={h / 2} fill={BG} stroke={l.dead ? DEAD : l.auth ? TYPE.auth.color : t.color} strokeWidth={l.auth || l.dead ? 1.8 : 1.2} style={{ strokeOpacity: `calc(${l.auth || l.dead ? 1 : 0.7} * var(--dim, 1))` }} strokeDasharray={l.dead ? '4 4' : undefined} />
      {badge && <Icon name={badge} x={-w / 2 + 18} y={0} color={badge === 'lock' ? TYPE.auth.color : t.color} scale={1.05} />}
      <text x={-w / 2 + 11 + (badge ? 22 : 0)} y={size * 0.36} fontSize={size} fontWeight={500} fill={l.dead ? '#fecaca' : '#e2e8f0'}>
        {label}
      </text>
    </>
  );
}

// Which ways the flow runs along a link: forward (a call), and/or back (an answer, `a <- b` in the model).
export const flowDirs = (f, l) => {
  const back = (f?.returns || []).some(r => r.from === l.to && r.to === l.from);
  const fwd = !back || (f?.path || []).some(([a, b]) => a === l.from && b === l.to);
  return [...(fwd ? [false] : []), ...(back ? [true] : [])];
};

function Particles({ pathRef, d, dirs }) {
  const [len, setLen] = useState(0);
  useLayoutEffect(() => setLen(pathRef.current?.getTotalLength() || 0), [pathRef, d]);
  if (!len) return null;
  const dur = Math.max(1.2, len / 160), count = Math.max(1, Math.round(len / 220));
  return dirs.flatMap(rev => Array.from({ length: count }, (_, k) => (
    <circle key={`${rev}${k}`} className="particle" {...particleSize()}>
      <animateMotion dur={`${dur}s`} repeatCount="indefinite" begin={`${(-dur * (k + (rev ? 0.5 : 0))) / count}s`} path={d} {...(rev ? { keyPoints: '1;0', keyTimes: '0;1', calcMode: 'linear' } : {})} />
    </circle>
  )));
}

// An edge's label pill. Outer-edge labels are separate edges drawn after every outer line, so no line crosses them.
function EdgeLabel({ g, s, u }) {
  const l = g.l;
  return (
    <g transform={`translate(${g.label.x},${g.label.y}) scale(${u})`} {...(g.inner ? fade(F.innerEdge * s, 7, 10) : fade(F.edge, 6, 9))}>
      {/* Labels stop growing past LABEL_MAX px on screen; they shrink around their centre instead. */}
      <g {...capScale(LABEL_MAX / (g.inner ? F.innerEdge * s : F.edge))}>
        <Pill l={l} size={g.inner ? F.innerEdge : F.edge} h={g.inner ? 24 : 26} />
      </g>
    </g>
  );
}

export function GeoEdge({ data: { g, s, hot, labelOnly } }) {
  const ref = useRef(null);
  const l = g.l, t = TYPE[l.type];
  const u = g.inner ? s : 1;
  const size = (11 * (g.inner ? 1 : 1.1) + t.width) * u;
  const color = l.dead ? DEAD : t.color;
  if (labelOnly) return <EdgeLabel g={g} s={s} u={u} />;
  return (
    <g style={{ '--u': u }}>
      <path d={g.d} fill="none" stroke="transparent" strokeWidth={Math.max(18 * u, 6)} className="hit" />
      <path d={g.d} fill="none" className="halo" strokeWidth={haloWidth()} strokeLinecap="round" />
      {t.pipe ? (
        <>
          <path ref={ref} d={g.d} fill="none" stroke={color} strokeWidth={t.width * u} strokeDasharray={l.dead ? `${6 * u} ${8 * u}` : undefined} />
          <path d={g.d} fill="none" stroke={BG} strokeWidth={(t.width - 5) * u} />
        </>
      ) : (
        <path ref={ref} d={g.d} fill="none" className="main" stroke={color} strokeWidth={t.width * u} strokeDasharray={(l.dead ? [2, 9] : t.dash)?.map(x => x * u).join(' ')} strokeLinecap={l.dead || t.dash ? 'round' : 'butt'} />
      )}
      {g.arrow && t.arrow && g.tail && <Arrow tip={g.tail[1]} from={g.tail[0]} color={color} size={size} />}
      {g.portArrow && t.arrow && <Arrow tip={g.portArrow[1]} from={g.portArrow[0]} color={t.color} size={13} className="port-arrow" />}
      {g.label && g.inner && <EdgeLabel g={g} s={s} u={u} />}
      {hot && <Particles pathRef={ref} d={g.d} dirs={hot} />}
    </g>
  );
}
