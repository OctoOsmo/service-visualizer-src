package app.osmosoft.servicevisualizer

import com.intellij.openapi.command.WriteCommandAction
import com.intellij.openapi.components.service
import com.intellij.openapi.application.ReadAction
import com.intellij.openapi.fileEditor.FileDocumentManager
import com.intellij.openapi.fileEditor.FileEditorManager
import com.intellij.testFramework.PlatformTestUtil
import com.intellij.testFramework.fixtures.BasePlatformTestCase
import java.io.File
import java.net.URI
import java.net.http.HttpClient
import java.net.http.HttpRequest
import java.net.http.HttpResponse

// Runs the real converter, so it needs Node on the PATH.
class DiagramServiceTest : BasePlatformTestCase() {
    private val http = HttpClient.newHttpClient()

    fun testConvertsServesAndFollowsUnsavedEdits() {
        myFixture.addFileToProject("docs/architecture/specification.c4", File("../models/specification.c4").readText())
        val file = myFixture.addFileToProject("docs/architecture/demo.c4", model("first summary"))
        val diagrams = project.service<DiagramService>()
        diagrams.start()
        waitFor(diagrams) { it.names == listOf("demo") }

        val server = diagrams.server
        assertTrue(get(server.base + "models/index.json").second.contains("\"name\":\"demo\""))
        assertTrue(get(server.base + "models/demo.json").second.contains("first summary"))
        assertEquals(200, get(server.base).first)
        assertEquals(404, get(server.base + "models/other.json").first)

        // Unsaved editor text is what the diagram shows.
        val doc = FileDocumentManager.getInstance().getDocument(file.virtualFile)!!
        WriteCommandAction.runWriteCommandAction(project) { doc.setText(model("second summary")) }
        waitFor(diagrams) { it.models["demo"]?.contains("second summary") == true }

        // A model that stops building keeps its name and answers with the folder's error.
        WriteCommandAction.runWriteCommandAction(project) { doc.setText(model("x") + "\nbroken {") }
        waitFor(diagrams) { it.errors.isNotEmpty() }
        val (status, body) = get(server.base + "models/demo.json")
        assertEquals(422, status)
        assertTrue(body, body.contains("demo.c4"))
        assertFalse(body, body.contains("mirror"))
    }

    fun testServesServicesOfEveryFolderByAnyNameAndNothingOutsideTheViewer() {
        myFixture.addFileToProject("docs/architecture/specification.c4", File("../models/specification.c4").readText())
        myFixture.addFileToProject("docs/architecture/demo.c4", model("first", name = "payout gateway (v2.1)"))
        myFixture.addFileToProject("other/docs/architecture/specification.c4", File("../models/specification.c4").readText())
        myFixture.addFileToProject("other/docs/architecture/other.c4", model("second", name = "ledger"))
        val diagrams = project.service<DiagramService>()
        val changes = java.util.concurrent.atomic.AtomicInteger()
        diagrams.addListener(testRootDisposable) { changes.incrementAndGet() }
        diagrams.start()
        waitFor(diagrams) { it.names.toSet() == setOf("payout gateway (v2.1)", "ledger") }
        assertTrue("listeners are told", changes.get() > 0)

        // As the viewer asks for it: encodeURIComponent of the name.
        val base = diagrams.server.base
        val (status, body) = get(base + "models/payout%20gateway%20(v2.1).json")
        assertEquals(200, status)
        assertTrue(body.contains("first"))
        assertTrue(get(base + "models/ledger.json").second.contains("second"))
        assertTrue(diagrams.server.modelUrl("payout gateway (v2.1)").startsWith(base))

        // Go to code looks in the service's own repo: a file of the same name in another repo is not it.
        myFixture.addFileToProject("src/main/java/shop/Api.java", "")
        val api = myFixture.addFileToProject("other/src/main/java/ledger/Api.java", "").virtualFile
        assertEquals("other", ReadAction.compute<String?, RuntimeException> { Navigation.repoRoot(project, "ledger")?.name })
        Navigation.openSource(project, "ledger", "Api.java")
        val end = System.currentTimeMillis() + 10_000
        while (api !in FileEditorManager.getInstance(project).openFiles && System.currentTimeMillis() < end) {
            PlatformTestUtil.dispatchAllEventsInIdeEventQueue()
            Thread.sleep(20)
        }
        val opened = FileEditorManager.getInstance(project).openFiles.toList()
        // Closed before checking: the light tests share one project, and an editor left open there commits the documents of
        // the tests after this one (FlowTraceTest types into one that must stay uncommitted).
        FileEditorManager.getInstance(project).closeFile(api)
        assertEquals(listOf(api), opened)

        // Nothing but the viewer's own files: not the class path around them, not the disk.
        for (path in listOf("%2e%2e/%2e%2e/META-INF/plugin.xml", "..%2f..%2fMETA-INF/plugin.xml", "%2e%2e%2f%2e%2e%2f%2e%2e%2fetc/passwd"))
            assertEquals(path, 404, get(base + path).first)
        assertEquals(404, get(base + "no-such-file.js").first)
    }

    private fun model(summary: String, name: String = "demo") = """
        model {
          caller = system 'Caller'
          svc = service '$name' {
            summary '$summary'
            api = controller 'Api'
          }
          caller -[http]-> svc.api 'calls'
        }
        views { view index { include * } }
    """.trimIndent()

    private fun get(url: String): Pair<Int, String> =
        http.send(HttpRequest.newBuilder(URI(url)).build(), HttpResponse.BodyHandlers.ofString()).let { it.statusCode() to it.body() }

    private fun waitFor(diagrams: DiagramService, ok: (DiagramService.Snapshot) -> Boolean) {
        val end = System.currentTimeMillis() + 60_000
        while (System.currentTimeMillis() < end) {
            PlatformTestUtil.dispatchAllEventsInIdeEventQueue()
            diagrams.snapshot?.let { if (ok(it)) return }
            Thread.sleep(100)
        }
        fail("timed out; last snapshot: ${diagrams.snapshot}")
    }
}
