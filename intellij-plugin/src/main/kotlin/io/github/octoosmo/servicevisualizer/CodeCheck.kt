package io.github.octoosmo.servicevisualizer

import com.google.gson.JsonArray
import com.google.gson.JsonElement
import com.google.gson.JsonObject
import com.google.gson.JsonParser
import com.intellij.openapi.Disposable
import com.intellij.openapi.application.ReadAction
import com.intellij.openapi.components.Service
import com.intellij.openapi.components.service
import com.intellij.openapi.diagnostic.logger
import com.intellij.openapi.fileEditor.FileDocumentManager
import com.intellij.openapi.project.Project
import com.intellij.openapi.roots.ModuleRootEvent
import com.intellij.openapi.roots.ModuleRootListener
import com.intellij.openapi.roots.ProjectRootManager
import com.intellij.openapi.util.Disposer
import com.intellij.openapi.vfs.VfsUtilCore
import com.intellij.openapi.vfs.VirtualFile
import com.intellij.openapi.vfs.VirtualFileManager
import com.intellij.openapi.vfs.newvfs.BulkFileListener
import com.intellij.openapi.vfs.newvfs.events.VFileEvent
import com.intellij.openapi.progress.ProcessCanceledException
import com.intellij.openapi.progress.ProgressManager
import com.intellij.util.Alarm
import com.intellij.util.concurrency.AppExecutorUtil
import java.util.concurrent.CopyOnWriteArrayList
import java.util.concurrent.CancellationException
import java.util.concurrent.atomic.AtomicBoolean
import java.util.concurrent.atomic.AtomicInteger

/** A difference between the code and the diagram of [service], pointing at the code or at the `.c4` line. */
data class Finding(val service: String, val kind: Kind, val text: String, val detail: String, val file: VirtualFile?, val offset: Int) {
    enum class Kind(val title: String) {
        NOT_ON_DIAGRAM("Not on the diagram"),
        ENDPOINT("Endpoint not on the diagram"),
        MISSING_SOURCE("Source not found"),
        NOT_ANALYSED("Code not analysed"),
    }
}

/**
 * Compares the IDE's view of the code ([CodeUnit]s) with one diagram:
 * - a class that talks to the outside (or runs on a timer) that no element's `source` covers;
 * - an endpoint of a controller that the elements covering it never mention (its last fixed path segment);
 * - a `source` entry that names no file or folder of the repo.
 */
object CodeCheck {
    fun run(service: String, model: JsonObject, index: SourceIndex, units: List<CodeUnit>, c4: List<VirtualFile>): List<Finding> {
        val elements = listOfNotNull(model.getAsJsonObject("service")) + model.array("groups") + model.array("nodes")
        val sources = elements.associateWith { SourceIndex.entries(it.str("source")) }.filterValues { it.isNotEmpty() }
        val links = model.array("links")
        val out = ArrayList<Finding>()

        for (u in units) {
            ProgressManager.checkCanceled()
            val covering = sources.filter { (_, entries) -> index.covers(entries, u.file) }.keys
            val what = u.roles.joinToString(", ") { it.text }
            if (covering.isEmpty()) {
                out += Finding(service, Finding.Kind.NOT_ON_DIAGRAM, u.name.substringAfterLast('.'), "$what · ${relative(index, u.file)} is in no element's source", u.file, u.offset)
                continue
            }
            if (u.endpoints.isEmpty()) continue
            val ids = covering.map { it.str("id") }.toSet()
            val text = (covering.flatMap { texts(it) } + links.filter { it.str("from") in ids || it.str("to") in ids }.flatMap { texts(it) })
                .joinToString("\n")
            val names = covering.joinToString(", ") { it.str("label").ifEmpty { it.str("id") } }
            for (e in u.endpoints) {
                if (!mentions(text, e.path)) {
                    out += Finding(service, Finding.Kind.ENDPOINT, "${e.method} ${e.path}", "${u.name.substringAfterLast('.')} · not mentioned by $names", u.file, e.offset)
                }
            }
        }

        val texts = c4.associateWith { f -> FileDocumentManager.getInstance().getCachedDocument(f)?.text ?: VfsUtilCore.loadText(f) }
        for ((el, entries) in sources) {
            for (entry in entries) {
                if (index.resolve(entry).isNotEmpty()) continue
                val at = texts.entries.firstNotNullOfOrNull { (f, t) -> t.indexOf(entry).takeIf { it >= 0 }?.let { f to it } }
                out += Finding(service, Finding.Kind.MISSING_SOURCE, entry, "source of ${el.str("label").ifEmpty { el.str("id") }}", at?.first, at?.second ?: 0)
            }
        }
        return out
    }

    /** The path itself, or its last fixed segment as a word (`/api/orders/{id}/invoice` → `report`). */
    fun mentions(text: String, path: String): Boolean {
        if (text.contains(path, ignoreCase = true)) return true
        val token = path.split('/').lastOrNull { it.isNotEmpty() && !it.startsWith("{") } ?: return true
        return Regex("(?<![\\w.-])${Regex.escape(token)}(?![\\w-])", RegexOption.IGNORE_CASE).containsMatchIn(text)
    }

    private fun texts(o: JsonObject) = listOf("label", "summary", "description").map { o.str(it) } +
        listOf("details", "ops").mapNotNull { o.get(it) }.flatMap { if (it is JsonArray) it.map(::flat) else listOf(flat(it)) }

    private fun flat(e: JsonElement): String = if (e.isJsonPrimitive) e.asString else e.toString()

    private fun relative(index: SourceIndex, f: VirtualFile) = VfsUtilCore.getRelativePath(f, index.root) ?: f.path

    private fun JsonObject.str(key: String) = get(key)?.takeIf { it.isJsonPrimitive }?.asString.orEmpty()
    private fun JsonObject.array(key: String): List<JsonObject> = (get(key) as? JsonArray)?.filter { it.isJsonObject }?.map { it.asJsonObject }.orEmpty()
}

/** Keeps [findings] of every diagram of the project current: after each conversion and when the code changes. */
@Service(Service.Level.PROJECT)
class CodeCheckService(private val project: Project) : Disposable {
    /** Null until the first check (or when no language support is installed). */
    @Volatile var findings: List<Finding>? = null
        private set

    @Volatile var checking = false
        private set

    val supported get() = CodeFactsProvider.EP.extensionList.isNotEmpty()

    private val listeners = CopyOnWriteArrayList<() -> Unit>()
    private val alarm = Alarm(Alarm.ThreadToUse.POOLED_THREAD, this)
    private val started = AtomicBoolean()
    private val generation = AtomicInteger()

    fun addListener(parent: Disposable, listener: () -> Unit) {
        listeners += listener
        Disposer.register(parent) { listeners -= listener }
    }

    fun start() {
        if (!started.compareAndSet(false, true)) return
        project.service<DiagramService>().addListener(this) { schedule(0) }
        val bus = project.messageBus.connect(this)
        // Source folders come and go while the build tool syncs the project.
        bus.subscribe(ModuleRootListener.TOPIC, object : ModuleRootListener {
            override fun rootsChanged(event: ModuleRootEvent) = schedule()
        })
        bus.subscribe(VirtualFileManager.VFS_CHANGES, object : BulkFileListener {
            override fun after(events: List<VFileEvent>) {
                if (events.any { e -> CODE.any { e.path.endsWith(it) } }) scheduleOnCodeChange()
            }
        })
        schedule(0)
    }

    fun schedule(delayMs: Int = CODE_DELAY_MS) {
        alarm.cancelAllRequests()
        alarm.addRequest(::check, delayMs)
    }

    private fun scheduleOnCodeChange() {
        if (AgentSettings.get().autoCheck) schedule()
    }

    fun findings(service: String) = findings.orEmpty().filter { it.service == service }

    private fun check() {
        val snap = project.service<DiagramService>().snapshot ?: return
        if (!supported) return
        val run = generation.incrementAndGet()
        checking = true
        notifyListeners()
        // Waits for indexing and restarts after each write action; a newer check cancels this one.
        ReadAction.nonBlocking<List<Finding>> { compute(snap) }
            .inSmartMode(project)
            .expireWith(this)
            .coalesceBy(this)
            .submit(AppExecutorUtil.getAppExecutorService())
            .onSuccess {
                findings = it
                LOG.debug("Code check: ${it.groupingBy { f -> "${f.service} ${f.kind}" }.eachCount()}")
            }
            .onError { if (it !is CancellationException && it !is ProcessCanceledException) LOG.warn(it) }
            .onProcessed {
                if (generation.get() == run) {
                    checking = false
                    notifyListeners()
                }
            }
    }

    private fun notifyListeners() = listeners.forEach { runCatching(it).onFailure { e -> LOG.warn(e) } }

    private fun compute(snap: DiagramService.Snapshot): List<Finding> {
        val diagrams = project.service<DiagramService>()
        val dirs = ModelDirs.find(project)
        val indexes = HashMap<VirtualFile, SourceIndex>()
        val units = HashMap<VirtualFile, List<CodeUnit>>()
        return snap.models.flatMap { (name, json) ->
            val md = diagrams.knownRepo(name)?.let { repo -> dirs.firstOrNull { it.repo == repo } } ?: return@flatMap emptyList()
            val root = md.dir.parent?.parent ?: return@flatMap emptyList()
            if (!hasSourceRoots(root)) {
                return@flatMap listOf(Finding(name, Finding.Kind.NOT_ANALYSED, root.name, "the IDE sees no source folders here: load the Gradle/Maven project", null, 0))
            }
            val index = indexes.getOrPut(root) { SourceIndex(root) }
            val found = units.getOrPut(root) { CodeFactsProvider.EP.extensionList.flatMap { it.collect(project, root) } }
            val c4 = ArrayList<VirtualFile>()
            VfsUtilCore.iterateChildrenRecursively(md.dir, null) { if (!it.isDirectory && ModelDirs.isModelFile(it.name)) c4 += it; true }
            CodeCheck.run(name, JsonParser.parseString(json).asJsonObject, index, found, c4)
        }
    }

    private fun hasSourceRoots(root: VirtualFile) = ProjectRootManager.getInstance(project).contentSourceRoots
        .any { VfsUtilCore.isAncestor(root, it, false) || VfsUtilCore.isAncestor(it, root, false) }

    override fun dispose() = listeners.clear()

    private companion object {
        val LOG = logger<CodeCheckService>()
        const val CODE_DELAY_MS = 1500
        val CODE = listOf(".java", ".kt", ".scala")
    }
}
