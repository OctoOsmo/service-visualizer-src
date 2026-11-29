package io.github.octoosmo.servicevisualizer

import com.intellij.ide.projectView.ProjectView
import com.intellij.openapi.application.ApplicationManager
import com.intellij.openapi.application.ReadAction
import com.intellij.openapi.components.service
import com.intellij.openapi.fileEditor.OpenFileDescriptor
import com.intellij.openapi.project.Project
import com.intellij.openapi.ui.MessageType
import com.intellij.openapi.vfs.VirtualFile
import com.intellij.openapi.wm.ToolWindowId
import com.intellij.openapi.wm.ToolWindowAnchor
import com.intellij.openapi.wm.ToolWindowManager
import com.intellij.openapi.wm.ToolWindowType
import com.intellij.openapi.wm.WindowManager
import com.intellij.psi.PsiManager
import com.intellij.util.concurrency.AppExecutorUtil

/** Opens the code behind a diagram element. */
object Navigation {
    /** The repo the diagram of [service] lives in (`<repo>/docs/architecture`). Needs a read action. */
    fun repoRoot(project: Project, service: String): VirtualFile? {
        val repo = project.service<DiagramService>().knownRepo(service) ?: return null
        return ModelDirs.find(project).firstOrNull { it.repo == repo }?.dir?.parent?.parent
    }

    /** Opens the file a `source` entry of [service] names, or selects its folder in the Project view. */
    fun openSource(project: Project, service: String, entry: String) {
        ReadAction.nonBlocking<VirtualFile?> { repoRoot(project, service)?.let { SourceIndex(it).resolve(entry).firstOrNull() } }
            .expireWith(project.service<DiagramService>())
            .finishOnUiThread(com.intellij.openapi.application.ModalityState.nonModal()) { file ->
                if (file == null) notFound(project, entry) else open(project, file, 0)
            }
            .submit(AppExecutorUtil.getAppExecutorService())
    }

    fun open(project: Project, file: VirtualFile, offset: Int) {
        if (!file.isValid) return
        hideIfCoveringEditor(project)
        if (!file.isDirectory) {
            OpenFileDescriptor(project, file, offset).navigate(true)
            return
        }
        val window = ToolWindowManager.getInstance(project).getToolWindow(ToolWindowId.PROJECT_VIEW) ?: return
        window.activate {
            val dir = PsiManager.getInstance(project).findDirectory(file)
            ProjectView.getInstance(project).select(dir, file, true)
        }
    }

    /** A diagram that fills the IDE would hide the code just opened; one beside the editor stays. */
    private fun hideIfCoveringEditor(project: Project) {
        val manager = ToolWindowManager.getInstance(project)
        val window = manager.getToolWindow(DIAGRAM_TOOL_WINDOW)?.takeIf { it.isVisible } ?: return
        val frame = WindowManager.getInstance().getFrame(project) ?: return
        if (manager.isMaximized(window)) {
            manager.setMaximized(window, false)
        } else {
            val c = window.component
            val covering = when (window.anchor) {
                ToolWindowAnchor.TOP, ToolWindowAnchor.BOTTOM -> c.height >= frame.height * COVERING
                else -> c.width >= frame.width * COVERING
            }
            if (window.type != ToolWindowType.DOCKED || !covering) return
        }
        window.hide()
    }

    private fun notFound(project: Project, entry: String) {
        val window = ToolWindowManager.getInstance(project)
        ApplicationManager.getApplication().invokeLater {
            window.notifyByBalloon(DIAGRAM_TOOL_WINDOW, MessageType.WARNING, "No file or folder of the repo ends with <b>$entry</b>")
        }
    }

    const val DIAGRAM_TOOL_WINDOW = "Service Diagram"
    private const val COVERING = 0.8
}
