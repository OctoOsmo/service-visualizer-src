package app.osmosoft.servicevisualizer

import com.google.gson.JsonElement
import com.google.gson.JsonObject
import java.io.ByteArrayOutputStream
import java.net.URLEncoder
import java.nio.charset.StandardCharsets
import java.util.Base64
import java.util.zip.GZIPOutputStream

/** Links to viewer pages that carry what the IDE shows in the fragment (gzip, base64url), so it is never uploaded. */
object SiteLink {
    /** Longer links than this risk the browser or the OS cutting them. */
    const val MAX_LENGTH = 1_500_000

    /**
     * The Flow Trace page with a trace from the IDE: `trace.html?model=<service>&flow=<id>#trace=<gzip, base64url>`, the
     * fragment `{service, flow, label, trace}`; [service] and [flow] null when the trace starts no flow of a diagram.
     */
    fun traceUrl(site: String, service: String?, flow: String?, label: String?, trace: JsonElement): String? {
        val query = if (service != null && flow != null) "?model=${enc(service)}&flow=${enc(flow)}" else ""
        val data = JsonObject().apply {
            service?.let { addProperty("service", it) }
            flow?.let { addProperty("flow", it) }
            label?.let { addProperty("label", it) }
            add("trace", trace)
        }
        return "${site}trace.html$query#trace=${pack(data.toString())}".takeIf { it.length <= MAX_LENGTH }
    }

    private fun enc(s: String) = URLEncoder.encode(s, StandardCharsets.UTF_8)

    private fun pack(json: String): String {
        val gz = ByteArrayOutputStream().also { out -> GZIPOutputStream(out).use { it.write(json.toByteArray(StandardCharsets.UTF_8)) } }
        return Base64.getUrlEncoder().withoutPadding().encodeToString(gz.toByteArray())
    }
}
