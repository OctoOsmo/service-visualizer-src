package app.osmosoft.servicevisualizer

import app.osmosoft.servicevisualizer.DiagramView.Next
import junit.framework.TestCase
import java.net.URLEncoder
import java.nio.charset.StandardCharsets

/** What the diagram tab shows after the diagrams are converted again, and which service a page shows. */
class DiagramViewTest : TestCase() {
    private val base = "http://127.0.0.1:5000/"
    private fun url(name: String) = "${base}?model=${URLEncoder.encode(name, StandardCharsets.UTF_8)}&ide=1&legend=0"
    private fun snap(vararg names: String, errors: Map<String, String> = emptyMap()) =
        DiagramService.Snapshot("[]", names.associateWith { "{}" }, errors)

    fun testReadsTheServiceOfAPageWhateverItsName() {
        for (name in listOf("order-service", "payout gateway (v2.1)", "a+b & c=d", "заказы/v2", "100% done"))
            assertEquals(name, DiagramView.modelIn(url(name), base))
    }

    fun testAPageOfAnotherServerOrTheStatusPageShowsNoService() {
        assertNull(DiagramView.modelIn("http://127.0.0.1:6000/?model=x", base))
        assertNull(DiagramView.modelIn("${base}status.html?model=x", base))
        assertNull(DiagramView.modelIn("${base}?ide=1", base))
        assertNull(DiagramView.modelIn("${base}?model", base))
        assertNull(DiagramView.modelIn("", base))
    }

    fun testStaysOnTheServiceShownWhileItHasADiagram() {
        assertEquals(Next.Reload, DiagramView.next(url("b c"), base, snap("a", "b c"), { null }))
    }

    fun testStaysOnAServiceWhoseFolderNoLongerBuildsSoTheViewerShowsWhy() {
        val broken = snap("a", errors = mapOf("repo-b" to "b.c4:3 unexpected '{'"))
        assertEquals(Next.Reload, DiagramView.next(url("b"), base, broken, { if (it == "b") "repo-b" else null }))
    }

    fun testOpensTheFirstServiceWhenTheOneShownIsGoneOrNoneIs() {
        assertEquals(Next.Open("a"), DiagramView.next(url("gone"), base, snap("a", "b"), { null }))
        assertEquals(Next.Open("a"), DiagramView.next("${base}status.html", base, snap("a"), { null }))
        assertEquals(Next.Open("a"), DiagramView.next("about:blank", base, snap("a"), { null }))
    }

    fun testWithNoDiagramsShowsTheStatusPage() {
        assertEquals(Next.ReloadStatus, DiagramView.next("${base}status.html", base, snap(), { null }))
        assertEquals(Next.Status, DiagramView.next(url("gone"), base, snap(), { null }))
    }
}
