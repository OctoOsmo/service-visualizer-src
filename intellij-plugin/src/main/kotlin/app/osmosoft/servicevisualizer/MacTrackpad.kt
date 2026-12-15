package app.osmosoft.servicevisualizer

import com.intellij.openapi.diagnostic.logger
import com.intellij.openapi.util.SystemInfo
import java.awt.MouseInfo
import java.awt.Point
import java.awt.event.MouseWheelEvent
import java.lang.reflect.Proxy
import javax.swing.JComponent
import javax.swing.SwingUtilities
import kotlin.math.exp

/** Trackpad gestures on macOS, which the off-screen JCEF browser gets wrong or not at all. */
internal object MacTrackpad {
    private val LOG = logger<MacTrackpad>()

    /** JCEF's own factor on macOS: one unit of wheel rotation is ten pixels. */
    internal const val PIXELS_PER_UNIT = 10.0

    /** A pause longer than this starts a new gesture. */
    internal const val GESTURE_GAP_MS = 300L

    /**
     * Two-finger scrolling: JCEF rounds the deltas to whole units of ten pixels, so the page sees coarse integer steps.
     * The wheel is taken here instead (consumed, so JCEF skips it) and handed on with its precise pixel deltas;
     * `send` returns false when the page cannot take it, which leaves the event to JCEF.
     *
     * Both a trackpad and a mouse wheel arrive as fractional rotations, and the scroll phase that tells them apart is not
     * exposed. With smooth scrolling a mouse wheel even starts like a trackpad: 0.1 of a unit, then a ramp. What tells
     * them apart is direction: a finger never moves straight, so a trackpad shows a horizontal component within its
     * first few frames, while a wheel stays purely vertical. A gesture counts as a wheel until it moves sideways.
     */
    fun wheel(component: JComponent, send: (Wheel) -> Boolean) {
        if (!SystemInfo.isMac) return
        val gesture = Gesture()
        component.addMouseWheelListener { e ->
            if (e.scrollType != MouseWheelEvent.WHEEL_UNIT_SCROLL) return@addMouseWheelListener
            val w = gesture.next(e.`when`, e.preciseWheelRotation, e.isShiftDown, e.x, e.y, e.isControlDown, e.isMetaDown)
                ?: return@addMouseWheelListener
            if (LOG.isDebugEnabled) LOG.debug("wheel ${e.preciseWheelRotation} shift=${e.isShiftDown} trackpad=${w.touch}")
            if (send(w)) e.consume()
        }
    }

    /** One component's wheel events, in order: which gesture each belongs to and whether it is a trackpad's (see [wheel]). */
    class Gesture {
        private var last = Long.MIN_VALUE / 2
        private var trackpad = false

        /** The wheel for the page, or null for an event that moves nothing. [whenMs]: the event's time. */
        fun next(whenMs: Long, rotation: Double, shift: Boolean, x: Int = 0, y: Int = 0, ctrl: Boolean = false, meta: Boolean = false): Wheel? {
            if (rotation == 0.0) return null
            if (whenMs - last > GESTURE_GAP_MS) trackpad = false
            last = whenMs
            // macOS reports a horizontal swipe as a shifted wheel.
            if (shift) trackpad = true
            val d = rotation * PIXELS_PER_UNIT
            return Wheel(x, y, if (shift) d else 0.0, if (shift) 0.0 else d, ctrl, meta, trackpad)
        }
    }

    /** `touch`: the gesture comes from a trackpad, so it pans rather than zooms. */
    class Wheel(val x: Int, val y: Int, val dx: Double, val dy: Double, val ctrl: Boolean, val meta: Boolean, val touch: Boolean)

    /**
     * Pinch: Swing passes it to no one, so the magnify gesture is caught on the component (through
     * `com.apple.eawt.event`, which the IDE opens) and handed on as a zoom factor at the pointer.
     */
    fun pinch(component: JComponent, zoom: (x: Int, y: Int, factor: Double) -> Unit) {
        if (!SystemInfo.isMac) return
        runCatching {
            val listenerType = Class.forName("com.apple.eawt.event.MagnificationListener")
            val listener = Proxy.newProxyInstance(MacTrackpad::class.java.classLoader, arrayOf(listenerType)) { proxy, method, args ->
                when (method.name) {
                    "magnify" -> {
                        val event = args[0]
                        val magnification = event.javaClass.getMethod("getMagnification").invoke(event) as Double
                        val p = MouseInfo.getPointerInfo()?.location?.also { SwingUtilities.convertPointFromScreen(it, component) }
                            ?: Point(component.width / 2, component.height / 2)
                        zoom(p.x, p.y, exp(magnification))
                        null
                    }
                    "hashCode" -> System.identityHashCode(proxy)
                    "equals" -> proxy === args[0]
                    "toString" -> "MacTrackpad"
                    else -> null
                }
            }
            Class.forName("com.apple.eawt.event.GestureUtilities")
                .getMethod("addGestureListenerTo", JComponent::class.java, Class.forName("com.apple.eawt.event.GestureListener"))
                .invoke(null, component, listener)
        }.onFailure { LOG.info("Trackpad pinch is off: $it") }
    }
}
