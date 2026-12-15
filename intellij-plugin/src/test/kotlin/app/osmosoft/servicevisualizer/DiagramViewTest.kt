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

    private fun width(s: ViewerState?, tabs: List<String> = listOf("Map", "Flow Trace")) =
        DiagramView.titleBarWidth(s, "Service Diagram", tabs, { it.length * 7 }, { it })
    private fun state(vararg flows: String, model: String = "PgJsonbDemo", modules: Boolean = false) =
        ViewerState(model = model, flows = flows.map { ViewerState.Flow(id = it, label = it) }, modules = modules)

    fun testTheTitleBarNeedsRoomForTheLongestFlowNotTheOneShown() {
        val short = width(state("Find a person"))
        val long = width(state("Find a person", "Search persons by their JSON attributes and accounts"))
        assertEquals(("Search persons by their JSON attributes and accounts".length - "Find a person".length) * 7, long - short)
    }

    fun testTheTitleBarGrowsWithTheServiceNameTheTabsAndTheLevels() {
        assertTrue(width(state(model = "a much longer service name")) > width(state()))
        assertTrue(width(state(), tabs = listOf("Map", "Flow Trace")) > width(state(), tabs = emptyList()))
        // "Components" is longer than "Modules".
        assertTrue(width(state(modules = false)) > width(state(modules = true)))
    }

    fun testNoFlowsNoFlowControls() {
        assertTrue(width(state("x")) - width(state()) > 2 * 28)
    }

    fun testWithTheTextsOfTheScreenshotItNeedsMoreThanTheOldFixedLimit() {
        // The title bar that squeezed (PgJsonbDemo, two tabs, flows like these): more than 1250 at 7 px a letter.
        assertTrue(width(state("Create a person with attributes", "Search persons by attributes", "Account of a person")) > 1250)
    }

    fun testFlowTraceFitsWhereTheMapDoesNotAndGrowsWithThePickersText() {
        val measure = { t: String -> t.length * 7 }
        val tabs = listOf("Service Map", "Flow Trace")
        val trace = DiagramView.traceTitleBarWidth("Search persons  ·  POST /person/search", "Service Diagram", tabs, measure, { it })
        val map = DiagramView.titleBarWidth(state("Search persons", "Create a person"), "Service Diagram", tabs, measure, { it })
        // The screenshot: the map's controls went below the title, Flow Trace's fit beside it.
        assertTrue("$trace < $map", trace < map)
        val caret = DiagramView.traceTitleBarWidth("Search persons  ·  POST /person/search  ·  ● find(UUID)", "Service Diagram", tabs, measure, { it })
        assertEquals("  ·  ● find(UUID)".length * 7, caret - trace)
    }
}
