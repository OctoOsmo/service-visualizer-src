package io.github.octoosmo.servicevisualizer

import com.intellij.openapi.project.Project
import com.intellij.openapi.project.guessProjectDir
import com.intellij.openapi.roots.ProjectRootManager
import com.intellij.openapi.vfs.VfsUtilCore
import com.intellij.openapi.vfs.VirtualFile

/** A folder of LikeC4 sources (`<repo>/docs/architecture`) and the repo it belongs to. */
data class ModelDir(val repo: String, val dir: VirtualFile)

object ModelDirs {
    const val PATH = "docs/architecture"

    /**
     * `docs/architecture` of every content root and of the folders directly inside it, so a project that is a folder of
     * repos works too. Only folders that have a `.c4` file count. Needs a read action.
     */
    fun find(project: Project): List<ModelDir> {
        val roots = (ProjectRootManager.getInstance(project).contentRoots.toList() + listOfNotNull(project.guessProjectDir())).distinct()
        val dirs = LinkedHashSet<VirtualFile>()
        for (root in roots) {
            root.findFileByRelativePath(PATH)?.let(dirs::add)
            root.children.orEmpty().filter { it.isDirectory && !it.name.startsWith(".") }.forEach { child ->
                child.findFileByRelativePath(PATH)?.let(dirs::add)
            }
        }
        return dirs.filter { it.isDirectory && hasModel(it) }.map { ModelDir(it.parent?.parent?.name ?: it.name, it) }
    }

    fun isModelFile(path: String) = path.endsWith(".c4")

    private fun hasModel(dir: VirtualFile): Boolean {
        var found = false
        VfsUtilCore.iterateChildrenRecursively(dir, null) {
            if (!it.isDirectory && isModelFile(it.name)) found = true
            !found
        }
        return found
    }
}
