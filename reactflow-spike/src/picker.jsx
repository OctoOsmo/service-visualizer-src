import { useEffect, useRef, useState } from 'react';

const href = name => {
  const p = new URLSearchParams(location.search);
  p.set('model', name);
  return `?${p}`;
};

// The bar title; opens a list of every service that has a diagram (models/index.json) when there is more than one.
export function ServicePicker({ current, title, subtitle }) {
  const [list, setList] = useState([]);
  const [open, setOpen] = useState(false);
  const ref = useRef(null);

  useEffect(() => {
    const load = () => fetch(`${import.meta.env.VITE_MODELS || './models'}/index.json`, { cache: 'no-store' }).then(r => (r.ok ? r.json() : [])).then(setList, () => {});
    load();
    addEventListener('sv-reload', load);
    return () => removeEventListener('sv-reload', load);
  }, []);
  useEffect(() => {
    if (!open) return;
    const down = e => !ref.current.contains(e.target) && setOpen(false);
    const key = e => {
      if (e.key !== 'Escape') return;
      setOpen(false);
      e.stopImmediatePropagation();
    };
    addEventListener('pointerdown', down, true);
    addEventListener('keydown', key, true);
    return () => {
      removeEventListener('pointerdown', down, true);
      removeEventListener('keydown', key, true);
    };
  }, [open]);

  const pickable = list.length > 1 || list.some(d => !d.name);
  return (
    <div ref={ref} className="picker-wrap">
      <div className={`titles${pickable ? ' pickable' : ''}${open ? ' open' : ''}`} title={pickable ? 'Switch service' : undefined}
        onClick={() => pickable && setOpen(o => !o)}>
        <div className="title">{title}</div>
        <div className="subtitle">{subtitle}</div>
        {pickable && (
          <svg className="caret" width="12" height="12" viewBox="0 0 12 12">
            <path d="M2.5 4.5 6 8l3.5-3.5" fill="none" stroke="currentColor" strokeWidth="1.8" strokeLinecap="round" strokeLinejoin="round" />
          </svg>
        )}
      </div>
      <div className={`picker glass${open ? ' open' : ''}`} role="listbox">
        {list.map(d => d.name ? (
          <a key={d.name} href={href(d.name)} className={d.name === current ? 'current' : ''}>
            <div className="name">{d.name}</div>
            <div className="meta">{[d.summary, d.repo !== d.name ? d.repo : ''].filter(Boolean).join(' · ')}</div>
          </a>
        ) : (
          <a key={d.repo} className="err" title={d.error}>
            <div className="name">{d.repo}: model does not build</div>
            <div className="meta">{d.error}</div>
          </a>
        ))}
      </div>
    </div>
  );
}
