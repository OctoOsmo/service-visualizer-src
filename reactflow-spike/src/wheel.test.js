// node --test reactflow-spike/src: what a wheel gesture does, on sequences of events like the ones a mouse and a trackpad send.
import assert from 'node:assert/strict';
import { test } from 'node:test';
import { GESTURE_GAP_MS, wheelGestures } from './wheel.js';

/** Events [{ t, dx, dy, ...}] through one gesture tracker: the action of each, with 'undo' marked as 'pan!'. */
const run = (events, tracker = wheelGestures()) => events.map(({ t, dx = 0, dy = 0, ...rest }) => {
  const r = tracker({ timeStamp: t, deltaMode: 0, deltaX: dx, deltaY: dy, ctrlKey: false, metaKey: false, shiftKey: false, ...rest });
  return r.undo ? `${r.action}!` : r.action;
});
const frames = (n, from, f) => Array.from({ length: n }, (_, i) => ({ t: from + i * 16, ...f(i) }));

test('a smooth-scrolling mouse wheel zooms, though it starts with tiny steps like a trackpad', () => {
  const wheel = frames(12, 0, i => ({ dy: [0.1, 0.4, 1.5, 4, 9, 14, 12, 8, 5, 3, 1, 0.3][i] }));
  assert.deepEqual(run(wheel), Array(12).fill('zoom'));
});

test('a trackpad pans from its first sideways move, and the zoom before it is undone once', () => {
  const pad = frames(6, 0, i => ({ dy: 2 + i, dx: i < 2 ? 0 : 0.5 }));
  assert.deepEqual(run(pad), ['zoom', 'zoom', 'pan!', 'pan', 'pan', 'pan']);
});

test('a trackpad keeps panning when its fingers then move straight down', () => {
  const pad = [...frames(3, 0, () => ({ dy: 3, dx: 1 })), ...frames(5, 48, () => ({ dy: 6 }))];
  assert.deepEqual(run(pad), ['pan!', 'pan', 'pan', 'pan', 'pan', 'pan', 'pan', 'pan']);
});

test('a pause starts a new gesture, which is a mouse again until it moves sideways', () => {
  const g = wheelGestures();
  assert.deepEqual(run(frames(3, 0, () => ({ dy: 3, dx: 1 })), g), ['pan!', 'pan', 'pan']);
  assert.deepEqual(run(frames(3, 32 + GESTURE_GAP_MS + 1, () => ({ dy: 3 })), g), ['zoom', 'zoom', 'zoom']);
});

test('no pause, no new gesture: a gap just under the limit keeps panning', () => {
  const g = wheelGestures();
  run([{ t: 0, dy: 3, dx: 1 }], g);
  assert.deepEqual(run([{ t: GESTURE_GAP_MS, dy: 3 }], g), ['pan']);
});

test('shift pans (a horizontal swipe), but does not make the gesture a trackpad', () => {
  assert.deepEqual(run([{ t: 0, dy: 3, shiftKey: true }, { t: 16, dy: 3 }]), ['pan', 'zoom']);
});

test('pinch (ctrl + wheel) zooms at the pointer and is not taken for a trackpad scroll', () => {
  const pinch = frames(4, 0, () => ({ dy: -2, dx: 0.3, ctrlKey: true }));
  assert.deepEqual(run([...pinch, { t: 64, dy: 3 }]), ['pinch', 'pinch', 'pinch', 'pinch', 'zoom']);
});

test('lines and pages (deltaMode 1, 2) are a mouse even with a sideways part', () => {
  assert.deepEqual(run([{ t: 0, dy: 3, dx: 1, deltaMode: 1 }]), ['zoom']);
});

test('from the IDE, its word decides: touch pans, no touch zooms', () => {
  const g = wheelGestures();
  assert.deepEqual(run([{ t: 0, dy: 3, touch: false }, { t: 16, dy: 3, touch: true }, { t: 32, dy: 3, dx: 2, touch: true }], g),
    ['zoom', 'pan!', 'pan']);
});
