package app.osmosoft.servicevisualizer

import com.google.gson.GsonBuilder
import com.google.gson.JsonArray
import com.google.gson.JsonElement
import com.google.gson.JsonObject
import com.intellij.openapi.project.Project
import com.intellij.openapi.vfs.VirtualFile
import java.time.LocalDate

/**
 * The traces of the diagrams' business flows, saved next to the diagram as `<service>.traces.json` and committed with it,
 * for the site to show without the IDE. Where the code is (files, offsets) is left out: the diff changes when a flow does.
 */
internal object PublishedTraces {
    /** The file of [service]'s traces in [dir], what goes in it, the flows traced and those whose entry was not found. */
    data class File(val dir: VirtualFile, val name: String, val text: String, val traced: List<String>, val missing: List<String>)

    fun fileName(service: String) = "$service.traces.json"

    /** One file per diagram; needs a read action, in smart mode. */
    fun build(project: Project, flows: List<BusinessFlows.Flow>, today: LocalDate = LocalDate.now()): List<File> =
        flows.filter { it.dir != null }.groupBy { it.dir!! to it.service }.map { (at, fs) ->
            val (dir, service) = at
            val traced = ArrayList<String>()
            val missing = ArrayList<String>()
            val byFlow = JsonObject()
            for (f in fs.sortedBy { it.id }) {
                val traces = JsonArray()
                for (e in f.entries) {
                    val element = e.pointer.element ?: continue
                    val trace = FlowTracer.EP.extensionList.firstNotNullOfOrNull { it.trace(project, element) } ?: continue
                    traces.add(strip(GSON.toJsonTree(trace)))
                }
                if (traces.isEmpty) {
                    missing += f.label
                    continue
                }
                traced += f.label
                byFlow.add(f.id, JsonObject().apply {
                    addProperty("label", f.label)
                    add("traces", traces)
                })
            }
            val root = JsonObject().apply {
                addProperty("service", service)
                addProperty("generated", today.toString())
                add("flows", byFlow)
            }
            File(dir, fileName(service), GSON.toJson(root) + "\n", traced, missing)
        }

    /** Without where the code is and the caret's mark: only what the site shows. */
    private fun strip(e: JsonElement): JsonElement {
        when {
            e.isJsonObject -> {
                val o = e.asJsonObject
                listOf("file", "offset", "focus").forEach { o.remove(it) }
                o.entrySet().forEach { strip(it.value) }
            }
            e.isJsonArray -> e.asJsonArray.forEach { strip(it) }
        }
        return e
    }

    private val GSON = GsonBuilder().setPrettyPrinting().disableHtmlEscaping().create()
}
