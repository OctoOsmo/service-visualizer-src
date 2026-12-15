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
