// How much the map and the trace move, from the plugin's settings: ?dots=&fly= in the page's address, then
// window.__svMotion with an 'sv-motion' event when the settings change.
// dots: 'picked' runs dots along the links of what is picked or hovered, 'all' along every link while nothing is picked,
// 'off' along none (queues' dashes stand still too). fly: zooming to a level or a component flies there smoothly.
import { useEffect, useState } from 'react';

const DOTS = ['picked', 'all', 'off'];

const motionOf = c => ({ dots: DOTS.includes(c?.dots) ? c.dots : 'picked', fly: c?.fly !== false && c?.fly !== '0' });

const current = () => {
  if (window.__svMotion) return motionOf(window.__svMotion);
  const p = new URLSearchParams(location.search);
  return motionOf({ dots: p.get('dots'), fly: p.get('fly') });
};

export function useMotion() {
  const [m, setM] = useState(current);
  useEffect(() => {
    const on = () => setM(current());
    addEventListener('sv-motion', on);
    return () => removeEventListener('sv-motion', on);
  }, []);
  return m;
}

// The root's classes: no animation at all, or every link running.
export const motionClass = m => (m.dots === 'off' ? ' still' : m.dots === 'all' ? ' moving-all' : '');
