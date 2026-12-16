// What a wheel event does on the map: zoom, pan or pinch. Kept apart from the page so it can be tested on recorded
// sequences of events (wheel.test.js).
//
// A gesture counts as a mouse wheel (zoom) until it moves sideways, which a trackpad does within a few frames; the zoom
// those frames made is undone. A smooth-scrolling wheel starts with tiny fractional steps just like a trackpad, so the
// size of a step tells nothing. `touch`: set when the IDE sends the wheel, which has already told the two apart
// (MacTrackpad.kt). Pinch arrives as a wheel with ctrl held and is not a sign of a trackpad scroll.

/** A pause longer than this (ms) starts a new gesture. */
export const GESTURE_GAP_MS = 250;

/**
 * A function of one wheel event ({ timeStamp, deltaMode, deltaX, deltaY, ctrlKey, metaKey, shiftKey, touch? }) to
 * { action: 'zoom' | 'pan' | 'pinch', fresh, undo }: [fresh] the event starts a new gesture (keep the view it starts
 * from), [undo] the gesture turned out a trackpad, so the zoom it made so far goes back to that view.
 */
export function wheelGestures() {
  let pans = false, last = -Infinity;
  return e => {
    const fresh = e.timeStamp - last > GESTURE_GAP_MS;
    if (fresh) pans = false;
    last = e.timeStamp;
    const says = e.touch ?? (!e.ctrlKey && e.deltaMode === 0 && e.deltaX !== 0 ? true : undefined);
    let undo = false;
    if (says !== undefined) {
      undo = says && !pans;
      pans = says;
    }
    const action = e.ctrlKey || e.metaKey ? 'pinch' : e.shiftKey || pans ? 'pan' : 'zoom';
    return { action, fresh, undo };
  };
}

const clamp = (v, lo, hi) => Math.max(lo, Math.min(hi, v));

/**
 * The map's gestures on [el] (the map and the Flow Trace page share them): a mouse wheel zooms, gliding between its
 * notches; a trackpad pans with two fingers and zooms with a pinch (ctrl+wheel, or Safari's gesture events). [rf]: the
 * React Flow instance; [limits]() the zoom range; [skip]: a selector of overlays that keep the wheel (they scroll);
 * [onStart]: called on any wheel or press (to stop an animation). Returns { detach, wheel(c) }: [wheel] takes the wheel
 * the IDE sends itself ({ x, y, dx, dy, ctrl, meta, touch }), its off-screen browser rounding trackpad deltas to coarse
 * steps.
 */
export function mapGestures(el, rf, { limits, skip, onStart = () => {} }) {
  const gesture = wheelGestures();
  // gestureView: the viewport when the wheel gesture began, restored if a gesture taken for a mouse turns out a trackpad.
  let gk = 1, gestureView = null;
  const setView = (x, y, k) => {
    const { min, max } = limits();
    rf.setViewport({ x, y, zoom: clamp(k, min, max) });
  };
  const zoomAt = (sx, sy, factor) => {
    const v = rf.getViewport(), { min, max } = limits();
    const k = clamp(v.zoom * factor, min, max);
    rf.setViewport({ x: sx - (sx - v.x) * (k / v.zoom), y: sy - (sy - v.y) * (k / v.zoom), zoom: k });
  };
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
    const { min, max } = limits();
    glide.k = clamp((glide.raf ? glide.k : rf.getViewport().zoom) * f, min, max);
    Object.assign(glide, { sx, sy });
    if (!glide.raf) glide.raf = requestAnimationFrame(glideStep);
  };
  const stopGlide = () => {
    cancelAnimationFrame(glide.raf);
    glide.raf = 0;
  };
  // Client coordinates to those of the React Flow pane (they differ when [el] does not start at the page's corner).
  const local = (x, y) => {
    const r = el.getBoundingClientRect();
    return [x - r.left, y - r.top];
  };
  const wheel = (e, touch) => {
    onStart();
    const { timeStamp, deltaMode, deltaX, deltaY, ctrlKey, metaKey, shiftKey } = e;
    const { action, fresh, undo } = gesture({ timeStamp, deltaMode, deltaX, deltaY, ctrlKey, metaKey, shiftKey, touch });
    if (fresh) gestureView = rf.getViewport();
    if (undo && gestureView) {
      stopGlide();
      setView(gestureView.x, gestureView.y, gestureView.zoom);
    }
    const unit = deltaMode === 1 ? 18 : deltaMode === 2 ? innerHeight : 1;
    const v = rf.getViewport(), [sx, sy] = local(e.clientX, e.clientY);
    if (action === 'pinch') {
      stopGlide();
      zoomAt(sx, sy, Math.exp(-clamp(deltaY * unit, -60, 60) * 0.01));
    } else if (action === 'pan') {
      stopGlide();
      setView(v.x - deltaX * unit, v.y - deltaY * unit, v.zoom);
    } else glideBy(sx, sy, Math.exp(-clamp(deltaY * unit, -120, 120) * 0.003));
  };
  const onWheel = e => {
    if (skip && e.target.closest(skip)) return;
    e.preventDefault();
    e.stopPropagation();
    wheel(e);
  };
  const onGestureStart = e => {
    e.preventDefault();
    gk = rf.getViewport().zoom;
  };
  const onGesture = e => {
    e.preventDefault();
    zoomAt(...local(e.clientX, e.clientY), (gk * e.scale) / rf.getViewport().zoom);
  };
  const onDown = () => {
    onStart();
    stopGlide();
  };
  el.addEventListener('wheel', onWheel, { passive: false, capture: true });
  el.addEventListener('gesturestart', onGestureStart);
  el.addEventListener('gesturechange', onGesture);
  el.addEventListener('pointerdown', onDown, { capture: true });
  return {
    detach() {
      el.removeEventListener('wheel', onWheel, { capture: true });
      el.removeEventListener('gesturestart', onGestureStart);
      el.removeEventListener('gesturechange', onGesture);
      el.removeEventListener('pointerdown', onDown, { capture: true });
      stopGlide();
    },
    // Over an overlay or outside [el], the IDE's wheel scrolls what scrolls there.
    wheel(c) {
      const target = document.elementFromPoint(c.x, c.y);
      if (!target || !el.contains(target) || (skip && target.closest(skip))) {
        for (let n = target; n && n !== document.body; n = n.parentElement) {
          const o = getComputedStyle(n).overflowY;
          if ((o === 'auto' || o === 'scroll') && n.scrollHeight > n.clientHeight) return n.scrollBy(c.dx, c.dy);
        }
        return;
      }
      wheel({ timeStamp: performance.now(), deltaMode: 0, deltaX: c.dx, deltaY: c.dy, ctrlKey: c.ctrl, metaKey: c.meta, shiftKey: false, clientX: c.x, clientY: c.y }, c.touch);
    },
    pinch: (x, y, f) => zoomAt(...local(x, y), f),
  };
}
