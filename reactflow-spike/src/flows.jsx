// Flow chips in the top bar. Chips that do not fit go to a "+N flows" menu; the active one is shown on the menu button.
import { useEffect, useLayoutEffect, useRef, useState } from 'react';
import { createPortal } from 'react-dom';

const flowKey = k => (k < 6 ? ` (${k + 4})` : '');

export function FlowBar({ flows, flow, setFlow, menuOpen, setMenuOpen }) {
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
    const key = `${flows.length}|${flow}|${size}`;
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
        <button ref={moreRef} hidden={!hiddenN} className={`more${act ? ' active' : ''}`} style={act ? { '--c': act.color } : undefined} title="All flows ([ and ] step through them)" onClick={toggleMenu}>
          {act ? (
            <>
              <span className="dot" style={{ background: act.color }} />
              {act.label} <span className="muted">+{hiddenN - 1}</span> ▾
            </>
          ) : (
            `+${hiddenN} flows ▾`
          )}
        </button>
      </div>
      {/* Outside the bar: its backdrop-filter would make it the menu's containing block. */}
      {createPortal(
        <div ref={menuRef} className={`flow-menu glass${menuOpen ? ' open' : ''}`} role="listbox" style={{ left }}>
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
