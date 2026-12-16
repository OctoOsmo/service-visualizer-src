package app.osmosoft.servicevisualizer

import com.google.gson.JsonElement
import com.google.gson.JsonObject
import com.google.gson.JsonParser
import com.intellij.openapi.components.service
import com.intellij.openapi.project.Project
import com.intellij.openapi.vfs.VirtualFile

/**
 * The business flows of the project's diagrams ("Place an order"), each with the entries of the code it starts from:
 * the endpoint, listener or timer of the first element of the flow that has a `source`, picked by what the flow's text
 * says (`/api/orders`, the queue, the method).
 */
internal object BusinessFlows {
    /**
     * A flow of [service]'s diagram ([id] in the model); [entries] is empty when none of the code's entries matched. [dir]:
     * the folder of the diagram's files.
     */
    data class Flow(
        val service: String, val label: String, val dead: Boolean, val color: String?, val entries: List<FlowEntry>,
        val id: String = label, val dir: VirtualFile? = null,
    )

    /** Needs a read action. */
    fun match(project: Project, entries: List<FlowEntry>): List<Flow> {
        val diagrams = project.service<DiagramService>()
        val snap = diagrams.snapshot ?: return emptyList()
        val dirs = ModelDirs.find(project)
        val indexes = HashMap<VirtualFile, SourceIndex>()
        val files = entries.associateWith { e -> e.files.ifEmpty { listOfNotNull(e.pointer.virtualFile) } }
        return snap.models.flatMap { (service, json) ->
            val md = diagrams.knownRepo(service)?.let { repo -> dirs.firstOrNull { it.repo == repo } } ?: return@flatMap emptyList()
            val root = md.dir.parent?.parent ?: return@flatMap emptyList()
            val index = indexes.getOrPut(root) { SourceIndex(root) }
            val model = runCatching { JsonParser.parseString(json).asJsonObject }.getOrNull() ?: return@flatMap emptyList()
            val sources = model.array("nodes").mapNotNull { it as? JsonObject }
                .associate { it.str("id") to SourceIndex.entries(it.str("source")) }
                .filterValues { it.isNotEmpty() }
            model.array("flows").mapNotNull { it as? JsonObject }.map { f ->
                // Elements in the order the flow passes them; the first few with code are where it can start.
                val order = f.array("path").flatMap { hop -> (hop as? com.google.gson.JsonArray)?.map { it.asString }.orEmpty() }.distinct()
                val starts = order.filter { it in sources }.take(START_ELEMENTS)
                val candidates = starts.asSequence()
                    .map { id -> entries.filter { e -> files[e].orEmpty().any { index.covers(sources.getValue(id), it) } } }
                    .firstOrNull { it.isNotEmpty() }.orEmpty()
                val text = text(f)
                val picked = pick(candidates, text).ifEmpty { start(project, starts.map { id -> codeFiles(index, sources.getValue(id)) }, text) }
                Flow(service, f.str("label").ifEmpty { f.str("id") }, f.get("dead")?.asBoolean == true, f.str("color").ifEmpty { null }, picked, f.str("id"), md.dir)
            }
                // The order of the map's flow list: A–Z, unused flows last.
                .sortedWith(compareBy<Flow> { it.dead }.thenBy(String.CASE_INSENSITIVE_ORDER) { it.label })
        }
    }

    /**
     * Where a flow starts in code without endpoints or listeners for it (a bot's command handlers, a worker): the handler
     * or method of its first elements' files the flow's [text] names; or the only one of the first element's files.
     */
    private fun start(project: Project, elements: List<List<VirtualFile>>, text: String): List<FlowEntry> {
        val found = elements.map { files -> if (files.isEmpty()) emptyList() else FlowTracer.EP.extensionList.flatMap { it.startsIn(project, files) } }
        for (c in found) {
            val scored = c.map { it to score(it, text) }
            val best = scored.maxOfOrNull { it.second } ?: 0
            if (best > 0) return scored.filter { it.second == best }.map { it.first }
        }
        return found.firstOrNull()?.takeIf { it.size == 1 }.orEmpty()
    }

    /** The code files an element's `source` names (folders left out: too much to guess from). */
    private fun codeFiles(index: SourceIndex, entries: List<String>) =
        entries.flatMap { index.resolve(it).take(1) }.filter { !it.isDirectory && it.extension in setOf("java", "kt") }

    /** The [candidates] the flow's [text] names best; all of them when it names none and they are few. */
    fun pick(candidates: List<FlowEntry>, text: String): List<FlowEntry> {
        if (candidates.size <= 1) return candidates
        val scored = candidates.map { it to score(it, text) }
        val best = scored.maxOf { it.second }
        if (best > 0) return scored.filter { it.second == best }.map { it.first }
        return if (candidates.size <= FEW) candidates else emptyList()
    }

    /** How well [text] (lower case) names [entry]: the longer the end of the path it quotes, the better. */
    fun score(entry: FlowEntry, text: String): Int {
        val t = normalize(text)
        return when (entry.kind) {
            "http" -> {
                val verb = entry.label.substringBefore(' ').lowercase()
                val segments = normalize(entry.label.substringAfter(' ')).split('/').filter { it.isNotEmpty() }
                val quoted = segments.indices.firstOrNull { k ->
                    val tail = segments.drop(k)
                    tail.any { it != "{}" } && t.contains("/" + tail.joinToString("/"))
                }?.let { segments.size - it } ?: return 0
                quoted * 2 + if (Regex("\\b$verb\\b").containsMatchIn(t)) 1 else 0
            }
            "jms" -> if (t.contains(entry.label.removePrefix("JMS ").lowercase())) 2 else 0
            "handler" -> {
                // command("lineup"): "/lineup" or the word; pollAnswer: "poll_answer" (a name too common to count, like message, does not).
                val literal = Regex("\"([^\"]+)\"").find(entry.label)?.groupValues?.get(1)?.lowercase()
                val name = entry.label.substringBefore('(').lowercase()
                val letters = t.replace(Regex("[^\\p{L}\\d]"), "")
                when {
                    literal != null && literal.isNotBlank() && t.contains("/" + literal.trimStart('/')) -> 3
                    literal != null && literal.length >= 4 && Regex("(?<![\\p{L}\\d])${Regex.escape(literal)}(?![\\p{L}\\d])").containsMatchIn(t) -> 2
                    literal == null && name.length >= 8 && letters.contains(name) -> 2
                    else -> 0
                }
            }
            "method" -> {
                val name = entry.label.substringAfterLast('.').substringBefore('(').lowercase()
                if (name.length >= 5 && t.replace(Regex("[^\\p{L}\\d]"), "").contains(name)) 1 else 0
            }
            else -> if (t.contains(entry.label.substringAfterLast('.').lowercase())) 1 else 0
        }
    }

    private fun text(f: JsonObject) = buildString {
        append(f.str("label")).append('\n').append(f.str("description")).append('\n')
        f.array("steps").forEach { s ->
            when {
                s.isJsonPrimitive -> append(s.asString)
                s is JsonObject -> append(s.str("text")).append(' ').append(s.str("note"))
            }
            append('\n')
        }
    }

    /** Lower case, `{unifiedId}` as `{}`, so `/v1/properties/{id}` in a flow matches `/v1/properties/{unifiedId}`. */
    /** Lower case, each path variable `{…}` as `{}`, a regex in it included (`{id:[0-9a-f]{8}-…}` has braces of its own). */
    internal fun normalize(s: String) = buildString {
        var depth = 0
        for (c in s.lowercase()) {
            when {
                c == '{' -> if (depth++ == 0) append("{}")
                c == '}' && depth > 0 -> depth--
                depth == 0 -> append(c)
            }
        }
    }

    private fun JsonObject.str(key: String) = get(key)?.takeIf { it.isJsonPrimitive }?.asString.orEmpty()

    private fun JsonObject.array(key: String): List<JsonElement> = get(key)?.takeIf { it.isJsonArray }?.asJsonArray?.toList().orEmpty()

    /** Elements of a flow, from its start, whose code can hold its entry. */
    private const val START_ELEMENTS = 3

    /** A flow whose text names none of its candidates still gets them if there are at most this many. */
    private const val FEW = 3
}
