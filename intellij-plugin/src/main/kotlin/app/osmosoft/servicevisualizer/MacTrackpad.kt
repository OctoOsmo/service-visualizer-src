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
    private const val PIXELS_PER_UNIT = 10.0

    /** A pause longer than this starts a new gesture. */
    private const val GESTURE_GAP_MS = 300L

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
        var last = 0L
        var trackpad = false
        component.addMouseWheelListener { e ->
            if (e.scrollType != MouseWheelEvent.WHEEL_UNIT_SCROLL) return@addMouseWheelListener
            val r = e.preciseWheelRotation
            if (r == 0.0) return@addMouseWheelListener
            if (e.`when` - last > GESTURE_GAP_MS) trackpad = false
            last = e.`when`
            // macOS reports a horizontal swipe as a shifted wheel.
            if (e.isShiftDown) trackpad = true
            if (LOG.isDebugEnabled) LOG.debug("wheel $r shift=${e.isShiftDown} trackpad=$trackpad")
            val d = r * PIXELS_PER_UNIT
            val w = Wheel(e.x, e.y, if (e.isShiftDown) d else 0.0, if (e.isShiftDown) 0.0 else d, e.isControlDown, e.isMetaDown,
                trackpad)
            if (send(w)) e.consume()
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
