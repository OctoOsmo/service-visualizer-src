package io.github.octoosmo.servicevisualizer

import com.intellij.openapi.diagnostic.logger
import com.intellij.openapi.util.SystemInfo
import com.intellij.ui.scroll.TouchScrollUtil
import java.awt.MouseInfo
import java.awt.Point
import java.awt.event.MouseWheelEvent
import java.lang.reflect.Proxy
import javax.swing.JComponent
import javax.swing.SwingUtilities
import kotlin.math.abs
import kotlin.math.exp

/** Trackpad gestures on macOS, which the off-screen JCEF browser gets wrong or not at all. */
internal object MacTrackpad {
    private val LOG = logger<MacTrackpad>()

    /** JCEF's own factor on macOS: one unit of wheel rotation is ten pixels. */
    private const val PIXELS_PER_UNIT = 10.0

    /** A pause longer than this starts a new gesture. */
    private const val GESTURE_GAP_MS = 300L

    /** A trackpad gesture opens with 0.1–0.2 of a unit; a mouse wheel, smooth-scrolling or not, with 0.7 or more. */
    private const val TRACKPAD_START = 0.5

    /**
     * Two-finger scrolling: JCEF rounds the deltas to whole units of ten pixels, so the page sees coarse integer steps.
     * The wheel is taken here instead (consumed, so JCEF skips it) and handed on with its precise pixel deltas;
     * `send` returns false when the page cannot take it, which leaves the event to JCEF.
     *
     * Both a trackpad and a mouse wheel arrive as fractional rotations, and the scroll phase that tells them apart is not
     * exposed, so each gesture is classified by its shape: a trackpad starts with a ramp of tiny steps and
     * soon shows a horizontal component, while a mouse wheel starts with a bigger step and stays purely vertical.
     */
    fun wheel(component: JComponent, send: (Wheel) -> Boolean) {
        if (!SystemInfo.isMac) return
        var last = 0L
        var trackpad = false
        component.addMouseWheelListener { e ->
            if (e.scrollType != MouseWheelEvent.WHEEL_UNIT_SCROLL) return@addMouseWheelListener
            val r = e.preciseWheelRotation
            if (r == 0.0) return@addMouseWheelListener
            if (e.`when` - last > GESTURE_GAP_MS) trackpad = abs(r) < TRACKPAD_START
            last = e.`when`
            // macOS reports a horizontal swipe as a shifted wheel.
            if (e.isShiftDown) trackpad = true
            if (LOG.isDebugEnabled) LOG.debug("wheel $r shift=${e.isShiftDown} trackpad=$trackpad")
            val d = r * PIXELS_PER_UNIT
            val w = Wheel(e.x, e.y, if (e.isShiftDown) d else 0.0, if (e.isShiftDown) 0.0 else d, e.isControlDown, e.isMetaDown,
                trackpad || TouchScrollUtil.isTouchScroll(e))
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
