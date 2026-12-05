package app.osmosoft.servicevisualizer

import com.google.gson.JsonObject
import com.google.gson.JsonParser
import com.intellij.openapi.Disposable
import com.intellij.openapi.application.PathManager
import com.intellij.openapi.application.ApplicationManager
import com.intellij.openapi.util.Computable
import com.intellij.openapi.components.Service
import com.intellij.openapi.diagnostic.logger
import com.intellij.openapi.progress.ProcessCanceledException
import com.intellij.openapi.editor.EditorFactory
import com.intellij.openapi.editor.event.DocumentEvent
import com.intellij.openapi.editor.event.DocumentListener
import com.intellij.openapi.fileEditor.FileDocumentManager
import com.intellij.openapi.project.Project
import com.intellij.openapi.roots.ModuleRootEvent
import com.intellij.openapi.roots.ModuleRootListener
import com.intellij.openapi.util.io.NioFiles
import com.intellij.openapi.vfs.VfsUtilCore
import com.intellij.openapi.vfs.VirtualFileManager
import com.intellij.openapi.vfs.newvfs.BulkFileListener
import com.intellij.openapi.vfs.newvfs.events.VFileEvent
import com.intellij.util.Alarm
import java.nio.file.Files
import java.nio.file.Path
import java.util.concurrent.CopyOnWriteArrayList
import java.util.concurrent.atomic.AtomicBoolean

/**
 * Keeps the project's diagrams converted: finds `docs/architecture` folders, converts them with Node and converts again
 * when a `.c4` file changes on disk or in an editor (unsaved text included). The viewer reads the result from [server].
 */
@Service(Service.Level.PROJECT)
class DiagramService(private val project: Project) : Disposable {
    /** One conversion: the index the viewer lists, each service's model JSON and the error of each folder that failed. */
    data class Snapshot(
        val indexJson: String,
        val models: Map<String, String>,
        val errors: Map<String, String>,
        val problem: String? = null,
    ) {
        val names get() = models.keys.toList()
    }

    @Volatile var snapshot: Snapshot? = null
        private set

    /** Repo of every service seen so far, so a service whose model stops building reports its folder's error. */
    private val repoOf = HashMap<String, String>()
    private val listeners = CopyOnWriteArrayList<() -> Unit>()
    private val alarm = Alarm(Alarm.ThreadToUse.POOLED_THREAD, this)
    private val running = AtomicBoolean()
    private val dirty = AtomicBoolean()
    private val started = AtomicBoolean()
    private val mirrorRoot = Path.of(PathManager.getSystemPath(), "service-visualizer", "mirror", project.locationHash)

    val server: ViewerServer by lazy { ViewerServer(this).also { com.intellij.openapi.util.Disposer.register(this, it) } }

    fun addListener(parent: Disposable, listener: () -> Unit) {
        listeners += listener
        com.intellij.openapi.util.Disposer.register(parent) { listeners -= listener }
    }

    /** Starts watching and converts for the first time; later calls do nothing. */
    fun start() {
        if (!started.compareAndSet(false, true)) return
        val bus = project.messageBus.connect(this)
        bus.subscribe(VirtualFileManager.VFS_CHANGES, object : BulkFileListener {
            override fun after(events: List<VFileEvent>) {
                if (events.any { ModelDirs.isModelFile(it.path) || it.path.contains("/${ModelDirs.PATH}") }) refresh()
            }
        })
        bus.subscribe(ModuleRootListener.TOPIC, object : ModuleRootListener {
            override fun rootsChanged(event: ModuleRootEvent) = refresh()
        })
        EditorFactory.getInstance().eventMulticaster.addDocumentListener(object : DocumentListener {
            override fun documentChanged(event: DocumentEvent) {
                val file = FileDocumentManager.getInstance().getFile(event.document) ?: return
                if (ModelDirs.isModelFile(file.name)) refresh(TYPING_DELAY_MS)
            }
        }, this)
        refresh(0)
    }

    fun refresh(delayMs: Int = CHANGE_DELAY_MS) {
        alarm.cancelAllRequests()
        alarm.addRequest(::convert, delayMs)
    }

    fun knownRepo(name: String): String? = synchronized(repoOf) { repoOf[name] }

    private fun convert() {
        if (!running.compareAndSet(false, true)) {
            dirty.set(true)
            return
        }
        try {
            do {
                dirty.set(false)
                snapshot = build()
                listeners.forEach { runCatching(it).onFailure { e -> LOG.warn(e) } }
            } while (dirty.get() && !project.isDisposed)
        } finally {
            running.set(false)
        }
        if (dirty.get()) refresh(0)
    }

    private fun build(): Snapshot {
        val mirrors = try {
            mirror()
        } catch (e: Exception) {
            LOG.warn(e)
            return Snapshot("[]", emptyMap(), emptyMap(), "Cannot read the diagrams: ${e.message}")
        }
        if (mirrors.isEmpty()) return Snapshot("[]", emptyMap(), emptyMap())
        return try {
            parse(Converter.run(mirrors.map { it.repo to it.copy }), mirrors)
        } catch (e: Converter.Failure) {
            Snapshot("[]", emptyMap(), emptyMap(), e.message)
        } catch (e: ProcessCanceledException) {
            throw e
        } catch (e: Exception) {
            // Node that does not start, output that is not the expected JSON: show it rather than "Converting…" for ever.
            LOG.warn(e)
            Snapshot("[]", emptyMap(), emptyMap(), "The diagram converter failed: ${e.message ?: e}")
        }
    }

    private fun parse(json: String, mirrors: List<Mirror>): Snapshot {
        // Errors name the copies; point them back at the project's files (as written in JSON: Windows backslashes doubled).
        val real = mirrors.sortedByDescending { it.copy.toString().length }.fold(json) { s, m ->
            s.replace(m.copy.toString().replace("\\", "\\\\"), m.real).replace(m.copy.toString(), m.real)
        }
        val root = JsonParser.parseString(real).asJsonObject
        val models = root.getAsJsonObject("models").entrySet().associate { (k, v) -> k to v.toString() }
        val errors = root.getAsJsonArray("index").map { it.asJsonObject }.filter { it.has("error") }
            .associate { it.str("repo") to it.str("error") }
        synchronized(repoOf) {
            root.getAsJsonArray("index").map { it.asJsonObject }.filter { it.has("name") }.forEach { repoOf[it.str("name")] = it.str("repo") }
        }
        return Snapshot(root.getAsJsonArray("index").toString(), models, errors)
    }

    private class Mirror(val repo: String, val real: String, val copy: Path)

    /**
     * Copies each model folder to the IDE's system folder, with the editors' unsaved text instead of the file's, so the
     * diagram follows typing. The copies are small: only `docs/architecture`.
     */
    private fun mirror(): List<Mirror> {
        val contents = ApplicationManager.getApplication().runReadAction(Computable {
            if (project.isDisposed) return@Computable emptyList()
            val docs = FileDocumentManager.getInstance()
            ModelDirs.find(project).map { md ->
                val files = LinkedHashMap<String, ByteArray>()
                VfsUtilCore.iterateChildrenRecursively(md.dir, null) { f ->
                    if (!f.isDirectory && f.length <= MAX_FILE_BYTES) {
                        val rel = VfsUtilCore.getRelativePath(f, md.dir) ?: return@iterateChildrenRecursively true
                        val doc = docs.getCachedDocument(f)
                        files[rel] = if (doc != null && docs.isDocumentUnsaved(doc)) doc.text.toByteArray(f.charset) else f.contentsToByteArray()
                    }
                    true
                }
                md to files
            }
        })
        NioFiles.deleteRecursively(mirrorRoot)
        return contents.mapIndexed { i, (md, files) ->
            val copy = mirrorRoot.resolve(i.toString())
            files.forEach { (rel, bytes) ->
                val target = copy.resolve(rel)
                Files.createDirectories(target.parent)
                Files.write(target, bytes)
            }
            Mirror(md.repo, md.dir.path, copy)
        }
    }

    override fun dispose() {
        listeners.clear()
        NioFiles.deleteRecursively(mirrorRoot)
    }

    companion object {
        private val LOG = logger<DiagramService>()
        private const val CHANGE_DELAY_MS = 300
        private const val TYPING_DELAY_MS = 700
        private const val MAX_FILE_BYTES = 2L * 1024 * 1024

        private fun JsonObject.str(key: String) = get(key)?.asString.orEmpty()
    }
}
