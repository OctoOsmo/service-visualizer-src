// Flow chips in the top bar. Chips that do not fit go to a "+N flows" menu; the active one is shown on the menu button.
import { useEffect, useLayoutEffect, useRef, useState } from 'react';
import { createPortal } from 'react-dom';

const flowKey = k => (k < 6 ? ` (${k + 4})` : '');

// Flow order (same as public/app.js): A–Z, largest first (steps, then elements it touches) or as written in the model;
// unused flows go last unless kept in model order.
export const FLOW_SORTS = { name: 'A–Z', size: 'Largest', model: 'As in .c4' };
export function sortFlows(flows, by) {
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

const Caret = () => (
  <svg className="flow-caret" width="14" height="14" viewBox="0 0 12 12">
    <path d="M2.5 4.5 6 8l3.5-3.5" fill="none" stroke="currentColor" strokeWidth="1.8" strokeLinecap="round" strokeLinejoin="round" />
  </svg>
);

export function FlowBar({ flows, flow, setFlow, menuOpen, setMenuOpen, sort, setSort }) {
  const boxRef = useRef(null), moreRef = useRef(null), menuRef = useRef(null), filterRef = useRef(null);
  const [shown, setShown] = useState(flows.length);
  const [size, setSize] = useState(0);
  const [q, setQ] = useState('');
  const [left, setLeft] = useState(0);

  useEffect(() => {
    const onResize = () => setSize(n => n + 1);
    addEventListener('resize', onResize);
    return () => removeEventListener('resize', onResize);
  }, []);
  // Refit on resize and on flow change: show every chip, then hide from the end until the bar fits.
  const fitFor = useRef(null);
  useLayoutEffect(() => {
    const key = `${flows.length}|${flow}|${size}|${sort}`;
    if (fitFor.current !== key) {
      fitFor.current = key;
      if (shown !== flows.length) return setShown(flows.length);
    }
    const el = boxRef.current;
    if (shown > 0 && el.scrollWidth > el.clientWidth + 1) setShown(shown - 1);
  });

  useEffect(() => {
    if (!menuOpen) return;
    const onDown = e => {
      if (!e.target.closest('.flow-menu, .flows .more')) setMenuOpen(false);
    };
    addEventListener('pointerdown', onDown);
    return () => removeEventListener('pointerdown', onDown);
  }, [menuOpen, setMenuOpen]);

  const toggleMenu = e => {
    e.stopPropagation();
    if (menuOpen) return setMenuOpen(false);
    const r = moreRef.current.getBoundingClientRect();
    setLeft(Math.min(r.left, innerWidth - menuRef.current.offsetWidth - 14));
    setQ('');
    setMenuOpen(true);
    filterRef.current?.focus();
  };
  const pick = id => {
    if (flow !== id) setFlow(id);
    setMenuOpen(false);
  };

  const hiddenN = flows.length - shown;
  const act = flows.slice(shown).find(f => f.id === flow);
  return (
    <>
      <div ref={boxRef} className="flows">
        {flows.map((f, k) => (
          <button key={f.id} hidden={k >= shown} className={[flow === f.id && 'active', f.dead && 'dead'].filter(Boolean).join(' ')} style={{ '--c': f.color }} title={`Highlight the flow${flowKey(k)}`} onClick={() => setFlow(f.id)}>
            <span className="dot" style={{ background: f.color }} />
            {f.dead && <span className="x">✕</span>}
            {f.label}
          </button>
        ))}
        {/* With every chip in the bar the button only opens the menu (sorting, filter). */}
        <button ref={moreRef} hidden={flows.length < 2} className={`more${act ? ' active' : ''}${menuOpen ? ' open' : ''}`} style={act ? { '--c': act.color } : undefined} title="All flows and their order ([ and ] step through them)" onClick={toggleMenu}>
          {!hiddenN ? null : act ? (
            <>
              <span className="dot" style={{ background: act.color }} />
              {act.label} <span className="muted">+{hiddenN - 1}</span>
            </>
          ) : (
            `+${hiddenN} flow${hiddenN > 1 ? 's' : ''}`
          )}
          <Caret />
        </button>
      </div>
      {/* Outside the bar: its backdrop-filter would make it the menu's containing block. */}
      {createPortal(
        <div ref={menuRef} className={`flow-menu glass${menuOpen ? ' open' : ''}`} role="listbox" style={{ left }}>
          <div className="sort">
            Sort
            {Object.entries(FLOW_SORTS).map(([k, v]) => (
              <button key={k} className={k === sort ? 'active' : undefined} onClick={() => setSort(k)}>
                {v}
              </button>
            ))}
          </div>
          {flows.length > 8 && <input ref={filterRef} placeholder="Filter flows…" autoComplete="off" value={q} onChange={e => setQ(e.target.value)} />}
          {flows.map((f, k) => {
            const steps = `${f.dead ? 'unused · ' : ''}${(f.steps || []).length} steps${flowKey(k)}`;
            return (
              <a key={f.id} hidden={!`${f.dead ? '✕' : ''}${f.label}${steps}`.toLowerCase().includes(q.toLowerCase())} className={[flow === f.id && 'active', f.dead && 'dead'].filter(Boolean).join(' ')} style={{ '--c': f.color }} onClick={() => pick(f.id)}>
                <span className="dot" style={{ background: f.color }} />
                <span className="name">
                  {f.dead && <span className="x">✕</span>}
                  {f.label}
                </span>
                <span className="meta">{steps}</span>
              </a>
            );
          })}
        </div>,
        document.body,
      )}
    </>
  );
}

// Step to the previous / next flow, wrapping around; from none, ] starts at the first and [ at the last.
export const stepFlow = (flows, flow, d) => {
  if (!flows.length) return null;
  const k = flows.findIndex(f => f.id === flow);
  const i = (k < 0 ? (d > 0 ? -1 : 0) : k) + d;
  return flows[i < 0 ? flows.length - 1 : i % flows.length].id;
};
