package app.osmosoft.servicevisualizer

import app.osmosoft.servicevisualizer.MacTrackpad.GESTURE_GAP_MS
import junit.framework.TestCase

/** Telling a mouse wheel from a trackpad on sequences of wheel events like the ones macOS sends (rotations, 16 ms apart). */
class MacTrackpadTest : TestCase() {
    private class Event(val t: Long, val r: Double, val shift: Boolean = false)

    /** Whether each event is taken for a trackpad's; null for one that moves nothing. */
    private fun touches(events: List<Event>, g: MacTrackpad.Gesture = MacTrackpad.Gesture()) = events.map { g.next(it.t, it.r, it.shift)?.touch }

    private fun frames(n: Int, from: Long = 0, shift: (Int) -> Boolean = { false }, r: (Int) -> Double = { 0.3 }) =
        (0 until n).map { Event(from + it * 16L, r(it), shift(it)) }

    fun testASmoothScrollingMouseWheelIsAWheelThoughItStartsWithTinySteps() {
        val wheel = frames(10, r = { listOf(0.01, 0.04, 0.15, 0.4, 0.9, 1.4, 1.2, 0.8, 0.3, 0.05)[it] })
        assertEquals(List(10) { false }, touches(wheel))
    }

    fun testATrackpadIsOneFromItsFirstSidewaysMoveToTheEndOfTheGesture() {
        val pad = frames(6, shift = { it == 2 })
        assertEquals(listOf(false, false, true, true, true, true), touches(pad))
    }

    fun testAPauseStartsANewGestureThatIsAWheelUntilItMovesSideways() {
        val g = MacTrackpad.Gesture()
        assertEquals(listOf(true, true), touches(frames(2, shift = { true }), g))
        assertEquals(listOf(true), touches(listOf(Event(16 + GESTURE_GAP_MS, 0.3)), g))
        assertEquals(listOf(false, false), touches(frames(2, from = 16 + 2 * GESTURE_GAP_MS + 1), g))
    }

    fun testAShiftedWheelIsHorizontalAndAnUnshiftedOneVertical() {
        val g = MacTrackpad.Gesture()
        val side = g.next(0, 0.5, shift = true)!!
        val down = g.next(16, -0.5, shift = false)!!
        assertEquals(0.5 * MacTrackpad.PIXELS_PER_UNIT, side.dx)
        assertEquals(0.0, side.dy)
        assertEquals(0.0, down.dx)
        assertEquals(-0.5 * MacTrackpad.PIXELS_PER_UNIT, down.dy)
    }

    fun testAnEventThatMovesNothingIsSkippedAndDoesNotKeepTheGestureGoing() {
        val g = MacTrackpad.Gesture()
        assertEquals(listOf(true, null), touches(listOf(Event(0, 0.3, shift = true), Event(GESTURE_GAP_MS, 0.0)), g))
        // The empty event did not count as part of the gesture: past the gap from the last real one, a new gesture.
        assertEquals(listOf(false), touches(listOf(Event(GESTURE_GAP_MS + 1, 0.3)), g))
    }

    fun testTheModifiersAndThePointerGoToThePage() {
        val w = MacTrackpad.Gesture().next(0, 1.0, shift = false, x = 12, y = 34, ctrl = true, meta = true)!!
        assertEquals(listOf(12, 34, true, true), listOf(w.x, w.y, w.ctrl, w.meta))
    }
}
