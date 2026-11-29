package io.github.octoosmo.servicevisualizer

import com.intellij.openapi.Disposable
import com.intellij.openapi.diagnostic.logger
import com.intellij.util.concurrency.AppExecutorUtil
import com.sun.net.httpserver.HttpExchange
import com.sun.net.httpserver.HttpServer
import java.net.InetAddress
import java.net.InetSocketAddress
import java.net.URLEncoder
import java.nio.charset.StandardCharsets

/**
 * Serves the viewer (bundled in the plugin) and the project's diagrams on 127.0.0.1, the way the GitHub Pages site does:
 * `/` the viewer, `/models/index.json` the list, `/models/<service>.json` one diagram, `/status.html` when there is
 * nothing to show.
 */
class ViewerServer(private val diagrams: DiagramService) : Disposable {
    private val http: HttpServer = HttpServer.create(InetSocketAddress(InetAddress.getLoopbackAddress(), 0), 0).apply {
        executor = AppExecutorUtil.getAppExecutorService()
        createContext("/") { ex -> ex.use { handle(it) } }
        start()
    }

    val base = "http://127.0.0.1:${http.address.port}/"

    fun modelUrl(name: String) = "${base}?model=${URLEncoder.encode(name, StandardCharsets.UTF_8)}"
    val statusUrl get() = "${base}status.html"

    private fun handle(ex: HttpExchange) {
        val path = ex.requestURI.path
        val snap = diagrams.snapshot
        when {
            path == "/models/index.json" -> send(ex, 200, JSON, snap?.indexJson ?: "[]")
            path.startsWith("/models/") && path.endsWith(".json") -> {
                val name = path.removePrefix("/models/").removeSuffix(".json")
                val model = snap?.models?.get(name)
                when {
                    model != null -> send(ex, 200, JSON, model)
                    snap?.problem != null -> send(ex, 422, TEXT, snap.problem)
                    else -> {
                        val err = diagrams.knownRepo(name)?.let { snap?.errors?.get(it) }
                        send(ex, if (err != null) 422 else 404, TEXT, err ?: "No diagram named '$name' in this project")
                    }
                }
            }
            path == "/status.html" -> send(ex, 200, HTML, statusPage(snap))
            else -> resource(ex, if (path == "/") "/index.html" else path)
        }
    }

    private fun resource(ex: HttpExchange, path: String) {
        if (path.contains("..")) return send(ex, 404, TEXT, "not found")
        val bytes = javaClass.getResourceAsStream("/service-visualizer/viewer$path")?.use { it.readBytes() }
            ?: return send(ex, 404, TEXT, "not found")
        val type = TYPES[path.substringAfterLast('.', "")] ?: "application/octet-stream"
        send(ex, 200, type, bytes)
    }

    private fun statusPage(snap: DiagramService.Snapshot?): String {
        val (title, text) = when {
            snap == null -> "Converting…" to "Reading the diagrams of this project."
            snap.problem != null -> "Cannot show diagrams" to snap.problem
            snap.errors.isNotEmpty() -> "Diagrams do not build" to snap.errors.entries.joinToString("\n\n") { (repo, e) -> "$repo: $e" }
            else -> "No diagrams in this project" to
                "Diagrams are LikeC4 files in docs/architecture/*.c4 (of the project or of a repo folder inside it). " +
                "The service-diagram skill of service-visualizer writes them."
        }
        return """<!doctype html><meta charset="utf-8"><title>${esc(title)}</title>
            |<style>body{margin:0;padding:32px;background:#0b1120;color:#e2e8f0;font:14px -apple-system,BlinkMacSystemFont,"Segoe UI",sans-serif}
            |h1{font-size:18px;font-weight:600}pre{white-space:pre-wrap;color:#94a3b8;font:13px ui-monospace,Menlo,monospace}</style>
            |<h1>${esc(title)}</h1><pre>${esc(text)}</pre>""".trimMargin()
    }

    private fun send(ex: HttpExchange, status: Int, type: String, body: String) = send(ex, status, type, body.toByteArray(StandardCharsets.UTF_8))

    private fun send(ex: HttpExchange, status: Int, type: String, body: ByteArray) {
        if (LOG.isDebugEnabled) LOG.debug("${ex.requestURI} -> $status")
        ex.responseHeaders.set("Content-Type", type)
        ex.responseHeaders.set("Cache-Control", "no-cache")
        ex.sendResponseHeaders(status, body.size.toLong())
        ex.responseBody.use { it.write(body) }
    }

    override fun dispose() = http.stop(0)

    private companion object {
        val LOG = logger<ViewerServer>()
        const val JSON = "application/json; charset=utf-8"
        const val TEXT = "text/plain; charset=utf-8"
        const val HTML = "text/html; charset=utf-8"
        val TYPES = mapOf(
            "html" to HTML, "js" to "text/javascript; charset=utf-8", "css" to "text/css; charset=utf-8", "json" to JSON,
            "svg" to "image/svg+xml", "png" to "image/png", "woff2" to "font/woff2", "ico" to "image/x-icon",
        )

        fun esc(s: String) = s.replace("&", "&amp;").replace("<", "&lt;").replace(">", "&gt;")
    }
}
