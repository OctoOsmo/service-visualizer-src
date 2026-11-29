// Nodes are drawn in SVG with the same geometry as the SVG viewer; their text fades in by on-screen size (see fade()).
import { Handle, Position } from '@xyflow/react';
import { CARD_W, F, GROUP, HEAD, measure, wrap } from './geometry.js';
import { DEAD, KIND, TYPE, fade } from './theme.js';

const Handles = () => (
  <>
    <Handle type="target" position={Position.Left} className="h" isConnectable={false} />
    <Handle type="source" position={Position.Right} className="h" isConnectable={false} />
  </>
);

const T = ({ x, y, size, weight = 400, fill = '#e2e8f0', anchor = 'start', ls, style, children }) => (
  <text x={x} y={y} fontSize={size} fontWeight={weight} fill={fill} textAnchor={anchor} letterSpacing={ls} style={style}>
    {children}
  </text>
);

// Icons, drawn around (0,0), ~18 units wide.
const ICON = {
  lock: c => (
    <>
      <rect x={-5} y={-1} width={10} height={8} rx={1.5} fill={c} />
      <path d="M-3,-1 v-2.5 a3,3 0 0 1 6,0 v2.5" fill="none" stroke={c} strokeWidth={1.6} />
    </>
  ),
  clock: c => (
    <>
      <circle r={6.5} fill="none" stroke={c} strokeWidth={1.6} />
      <path d="M0,-3.8 V0 L2.6,1.8" fill="none" stroke={c} strokeWidth={1.6} strokeLinecap="round" />
    </>
  ),
  system: c => (
    <g fill="none" stroke={c} strokeWidth={1.6}>
      <circle r={8} />
      <ellipse rx={3.6} ry={8} />
      <path d="M-8,0 H8" />
    </g>
  ),
  queue: c => (
    <g fill="none" stroke={c} strokeWidth={1.6} strokeLinejoin="round">
      <rect x={-8} y={-6} width={16} height={12} rx={2} />
      <path d="M-8,-5 L0,1 L8,-5" />
    </g>
  ),
  database: c => (
    <g fill="none" stroke={c} strokeWidth={1.6}>
      <ellipse cy={-5} rx={7} ry={2.8} />
      <path d="M-7,-5 V5 A7,2.8 0 0 0 7,5 V-5 M-7,0 A7,2.8 0 0 0 7,0" />
    </g>
  ),
  idp: c => (
    <>
      <path d="M0,-9 L7,-6 V0 C7,5 4,8 0,10 C-4,8 -7,5 -7,0 V-6 Z" fill="none" stroke={c} strokeWidth={1.6} strokeLinejoin="round" />
      <circle cy={-1} r={2} fill={c} />
      <path d="M0,0 V4" stroke={c} strokeWidth={1.8} />
    </>
  ),
};
export const Icon = ({ name, x, y, color, scale = 1 }) => <g transform={`translate(${x},${y}) scale(${scale})`}>{ICON[name](color)}</g>;

export function BoxNode({ data: { svc, box } }) {
  return (
    <>
    <svg className="node-svg" width={box.w} height={box.h}>
      <rect className="shape" x={0} y={0} width={box.w} height={box.h} rx={18} fill="#0e1729" stroke="#475569" strokeWidth={2} />
      <path d={`M0,${HEAD} H${box.w}`} stroke="#26324a" />
      <g style={fade(20, 6, 9, 44, 70)}>
        <T x={22} y={33} size={20} weight={700} fill="#f1f5f9">
          {svc.label}
        </T>
        <T x={30 + measure(svc.label, 20, 700)} y={33} size={14} fill="#94a3b8">
          {svc.caption || ''}
        </T>
      </g>
    </svg>
    <Handles />
    </>
  );
}

export function OverlayNode({ data: { svc, box, count, groups } }) {
  const w = box.w - 3, h = box.h - HEAD - 1.5, cx = w / 2;
  const desc = wrap(svc.description || '', 22, box.w * 0.8);
  const oy = h / 2 - (desc.length * 30 + 100) / 2;
  return (
    <>
    <svg className="node-svg" width={w} height={h}>
      <rect width={w} height={h} rx={16} fill="#0e1729" fillOpacity={0.94} />
      <g className="ov-text">
        <T x={cx} y={oy + 36} size={48} weight={700} anchor="middle" fill="#f8fafc">
          {svc.label}
        </T>
        <T x={cx} y={oy + 72} size={22} anchor="middle" fill="#94a3b8">
          {svc.caption || ''}
        </T>
        {desc.map((line, k) => (
          <T key={k} x={cx} y={oy + 120 + k * 30} size={22} anchor="middle" fill="#cbd5e1">
            {line}
          </T>
        ))}
        <T x={cx} y={oy + 140 + desc.length * 30} size={19} anchor="middle" fill="#7dd3fc">
          {count} components{groups ? ` in ${groups} modules` : ''} inside · zoom in to open
        </T>
      </g>
    </svg>
    <Handles />
    </>
  );
}

export function ComponentNode({ data: { c, card, s, auth } }) {
  const k = KIND[c.kind] || KIND.service;
  const x = 24;
  return (
    <>
    <svg className="node-svg" width={CARD_W * s} height={card.h * s} viewBox={`0 0 ${CARD_W} ${card.h}`}>
      <rect className="shape" width={CARD_W} height={card.h} rx={14} fill="#121c30" stroke="#2c3a55" strokeWidth={1.5} />
      <rect x={0} y={14} width={4} height={card.h - 28} rx={2} fill={k.color} />
      {card.lines.map((ln, i) => {
        if (ln.kind === 'tag') {
          const ax0 = x + measure(k.tag, F.tag, 700) + 14 + k.tag.length * 1.2;
          const ax = c.dead ? ax0 + measure('✕ UNUSED', F.tag, 700) + 22 : ax0;
          return (
            <g key={i} style={fade(F.tag * s, 7, 10)}>
              <T x={x} y={ln.y} size={F.tag} weight={700} fill={k.color} ls={1.2}>
                {k.tag}
              </T>
              {c.dead && (
                <T x={ax0} y={ln.y} size={F.tag} weight={700} fill={DEAD} ls={1.2}>
                  ✕ UNUSED
                </T>
              )}
              {auth && (
                <>
                  <Icon name="lock" x={ax + 6} y={ln.y - 5} color={TYPE.auth.color} scale={1.1} />
                  <T x={ax + 16} y={ln.y} size={F.tag} weight={700} fill={TYPE.auth.color} ls={1.2}>
                    {auth.toUpperCase()}
                  </T>
                </>
              )}
            </g>
          );
        }
        if (ln.kind === 'title') {
          const size = Math.min(F.title, (F.title * (CARD_W - x - 16)) / measure(ln.text, F.title, 700));
          return (
            <T key={i} x={x} y={ln.y} size={size} weight={700} fill="#f8fafc" style={fade(F.title * s, 6.5, 9.5)}>
              {ln.text}
            </T>
          );
        }
        if (ln.kind === 'summary')
          return (
            <T key={i} x={x} y={ln.y} size={F.summary} fill="#94a3b8" style={fade(F.summary * s, 7, 10)}>
              {ln.text}
            </T>
          );
        if (ln.kind === 'divider') return <path key={i} d={`M${x},${ln.y} H${CARD_W - 20}`} stroke="#2c3a55" />;
        return (
          <g key={i}>
            <rect x={x + 14} y={ln.y - 10} width={Math.max(20, measure(ln.text, F.detail) * 0.96)} height={8} rx={4} fill="#24324d" style={fade(F.detail * s, -2, -1, 6.3, 8)} />
            <g style={fade(F.detail * s, 8, 10.5)}>
              {ln.bullet && <circle cx={x + 3} cy={ln.y - 4.5} r={2.2} fill="#64748b" />}
              <T x={x + 14} y={ln.y} size={F.detail} fill="#cbd5e1">
                {ln.text}
              </T>
            </g>
          </g>
        );
      })}
    </svg>
    <Handles />
    </>
  );
}

export function ExternalNode({ data: { n, r } }) {
  const k = KIND[n.kind] || KIND.system;
  const { w, h } = r;
  const textFade = fade(F.extName, 5, 8);
  if (n.kind === 'database') {
    const ry = 13;
    return (
      <>
      <svg className="node-svg" width={w} height={h}>
        <path className="shape" d={`M0,${ry} A${w / 2},${ry} 0 0 1 ${w},${ry} V${h - ry} A${w / 2},${ry} 0 0 1 0,${h - ry} Z`} fill={k.fill} stroke={k.color} strokeWidth={2} />
        <ellipse cx={w / 2} cy={ry} rx={w / 2 - 1} ry={ry} fill="#2a1f55" stroke={k.color} strokeWidth={2} />
        <T x={w / 2} y={56} size={F.extName} weight={700} anchor="middle" fill="#f5f3ff" style={textFade}>
          {n.label}
        </T>
        <T x={w / 2} y={76} size={F.extCaption} anchor="middle" fill={n.dead ? DEAD : '#c4b5fd'} style={textFade}>
          {n.dead ? '✕ unused' : n.caption || ''}
        </T>
      </svg>
      <Handles />
      </>
    );
  }
  const ix = n.kind === 'queue' ? 34 : 30;
  return (
    <>
    <svg className="node-svg" width={w} height={h}>
      <rect className="shape" x={1} y={1} width={w - 2} height={h - 2} rx={n.kind === 'queue' ? h / 2 - 1 : 12} fill={k.fill} stroke={k.color} strokeWidth={2} strokeDasharray={n.kind === 'idp' ? '6 4' : undefined} />
      <circle cx={ix} cy={h / 2} r={17} fill={k.color} fillOpacity={0.14} />
      <Icon name={ICON[n.kind] ? n.kind : 'system'} x={ix} y={h / 2} color={k.color} scale={1.05} />
      <T x={ix + 28} y={28} size={F.extName} weight={700} fill="#f8fafc" style={textFade}>
        {n.label}
      </T>
      <T x={ix + 28} y={48} size={F.extCaption} fill={n.dead ? DEAD : '#94a3b8'} style={textFade}>
        {n.dead ? `✕ unused${n.caption ? ` · ${n.caption}` : ''}` : n.caption || ''}
      </T>
    </svg>
    <Handles />
    </>
  );
}

// A module: a dashed frame behind its components, in component units like the cards.
export function GroupNode({ data: { gr, r, s } }) {
  const { width: w, height: h } = r.p;
  return (
    <>
    <svg className="node-svg" width={w * s} height={h * s} viewBox={`0 0 ${w} ${h}`}>
      <rect className="shape" width={w} height={h} rx={24} fill="#101b31" fillOpacity={0.55} stroke="#3b4d70" strokeWidth={2} strokeDasharray="10 7" />
      <T x={GROUP.pad} y={GROUP.pad + GROUP.font * 0.8} size={GROUP.font} weight={700} fill="#e2e8f0">
        {gr.label}
      </T>
    </svg>
    <Handles />
    </>
  );
}

// Module cover, above the cards: while they are too small to read, its summary and members (laid out in geometry.js,
// one font size for all covers). Fades out as the card titles reach 11→16 px on screen.
export function GroupCoverNode({ data: { gr, r, s, cover: ct, lit } }) {
  const { width: w0, height: h } = r.p;
  const { tf, bf, lh } = ct;
  const y = GROUP.pad + tf * 0.85, y1 = y + tf * 0.5, y2 = y1 + (ct.desc?.length || 0) * lh;
  const per = ct.desc ? Math.ceil(ct.names.length / ct.ncol) : 1;
  return (
    <svg className="node-svg" width={w0 * s} height={h * s} viewBox={`0 0 ${w0} ${h}`}>
      <g className="cover" style={fade(F.title * s, 0, 0.001, 11, 16)}>
        <rect width={w0} height={h} rx={24} fill="#111c33" stroke={gr.dead ? DEAD : '#4b5e85'} strokeWidth={3} strokeDasharray={gr.dead ? '14 9' : undefined} />
        <T x={GROUP.pad} y={y} size={tf} weight={700} fill="#f1f5f9">
          {gr.label}
        </T>
        {gr.dead && (
          <T x={GROUP.pad + measure(gr.label, tf, 700) + tf * 0.4} y={y} size={tf * 0.55} weight={700} fill={DEAD} ls={1.2}>
            ✕ UNUSED
          </T>
        )}
        {ct.desc?.map((t, k) => (
          <T key={`d${k}`} x={GROUP.pad} y={y1 + (k + 1) * lh} size={bf} fill="#cbd5e1">
            {t}
          </T>
        ))}
        {ct.desc && ct.names.map((t, k) => (
          // With a flow on, its components in the flow colour and the rest dimmed.
          <T key={`n${k}`} x={GROUP.pad + Math.floor(k / per) * ct.colW} y={y2 + ((k % per) + 1) * lh} size={bf} fill="#7dd3fc"
            weight={lit?.[k] ? 700 : 400} style={lit && { fill: lit[k] ? 'var(--flow)' : '#475569' }}>
            {t}
          </T>
        ))}
      </g>
    </svg>
  );
}
