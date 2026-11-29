package io.github.octoosmo.servicevisualizer

import com.intellij.openapi.command.WriteCommandAction
import com.intellij.openapi.components.service
import com.intellij.openapi.fileEditor.FileDocumentManager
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

    private fun model(summary: String) = """
        model {
          caller = system 'Caller'
          svc = service 'demo' {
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
