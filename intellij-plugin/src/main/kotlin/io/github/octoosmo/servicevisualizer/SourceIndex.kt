package io.github.octoosmo.servicevisualizer

import com.intellij.openapi.vfs.VfsUtilCore
import com.intellij.openapi.vfs.VirtualFile

/**
 * Files of one repo, to resolve the `source` entries of a diagram: `web/OrderController.java` is the file whose path
 * ends with it, `client/payment/` the folder. Paths are written relative to the main package, so only the end is matched.
 * Needs a read action; not thread-safe (one per check).
 */
class SourceIndex(val root: VirtualFile) {
    /** Paths are built once: `VirtualFile.getPath` walks up the tree each time, and a check resolves every entry per class. */
    private val files = ArrayList<Pair<String, VirtualFile>>()
    private val dirs = ArrayList<Pair<String, VirtualFile>>()
    private val resolved = HashMap<String, List<VirtualFile>>()

    init {
        VfsUtilCore.iterateChildrenRecursively(root, { !it.isDirectory || !skip(it) }) {
            (if (it.isDirectory) dirs else files) += it.path to it
            true
        }
    }

    /** Build output folders are skipped outside a source tree only: under `src/` the same names are packages. */
    private fun skip(dir: VirtualFile) =
        dir.name in SKIP || (dir.name in OUTPUT && VfsUtilCore.getRelativePath(dir, root).orEmpty().split('/').dropLast(1).none { it == "src" })

    /** The files or folders an entry names; main sources first, then the shortest path. */
    fun resolve(entry: String): List<VirtualFile> = resolved.getOrPut(entry) {
        val e = entry.trim().removePrefix("./").trim('/')
        if (e.isEmpty()) return@getOrPut emptyList()
        val suffix = "/$e"
        val pool = if (entry.trim().endsWith("/")) dirs.asSequence() else files.asSequence() + dirs.asSequence()
        pool.filter { it.first.endsWith(suffix) }
            .sortedWith(compareBy({ !it.first.contains("/src/main/") }, { it.first.length }))
            .map { it.second }
            .toList()
    }

    /** Whether [file] is one of the [entries] or inside one of their folders. */
    fun covers(entries: List<String>, file: VirtualFile) =
        entries.any { e -> resolve(e).any { it == file || (it.isDirectory && VfsUtilCore.isAncestor(it, file, false)) } }

    companion object {
        private val SKIP = setOf("node_modules", ".git", ".gradle", ".idea", ".bsp", ".metals")

        private val OUTPUT = setOf("build", "target", "out", "bin")


        fun entries(source: String?) = source.orEmpty().split(',').map { it.trim() }.filter { it.isNotEmpty() }
    }
}
