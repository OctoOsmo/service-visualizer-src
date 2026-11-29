package io.github.octoosmo.servicevisualizer

import com.intellij.icons.AllIcons
import com.intellij.openapi.actionSystem.ActionManager
import com.intellij.openapi.actionSystem.ActionUpdateThread
import com.intellij.openapi.actionSystem.AnActionEvent
import com.intellij.openapi.actionSystem.DefaultActionGroup
import com.intellij.openapi.application.ApplicationManager
import com.intellij.openapi.components.service
import com.intellij.openapi.project.DumbAwareAction
import com.intellij.openapi.project.Project
import com.intellij.openapi.ui.SimpleToolWindowPanel
import com.intellij.openapi.Disposable
import com.intellij.openapi.util.Disposer
import com.intellij.openapi.ui.popup.JBPopup
import com.intellij.openapi.ui.popup.JBPopupFactory
import com.intellij.util.ui.JBUI
import com.intellij.ui.ColoredListCellRenderer
import com.intellij.ui.DoubleClickListener
import com.intellij.ui.ListSpeedSearch
import com.intellij.ui.ScrollPaneFactory
import com.intellij.ui.SimpleTextAttributes
import com.intellij.ui.components.JBList
import java.awt.event.KeyAdapter
import java.awt.event.KeyEvent
import java.awt.event.MouseEvent
import javax.swing.DefaultListModel
import javax.swing.JList

/** The Code Check popup: what the IDE sees in the code that the diagrams do not show; double-click opens the place. */
internal class CodeCheckPanel private constructor(
    private val project: Project,
    parent: Disposable,
    private val shownService: () -> String?,
) : SimpleToolWindowPanel(true, true) {
    private val check = project.service<CodeCheckService>()
    private val model = DefaultListModel<Finding>()
    private val list = JBList(model)
    private var popup: JBPopup? = null

    companion object {
        fun popup(project: Project, shownService: () -> String?): JBPopup {
            val holder = Disposer.newDisposable()
            val panel = CodeCheckPanel(project, holder, shownService)
            panel.preferredSize = JBUI.size(720, 320)
            val popup = JBPopupFactory.getInstance().createComponentPopupBuilder(panel, panel.list)
                .setTitle("Code Check")
                .setResizable(true)
                .setMovable(true)
                .setRequestFocus(true)
                .setDimensionServiceKey(project, "ServiceDiagramCodeCheck", false)
                .createPopup()
            Disposer.register(popup, holder)
            panel.popup = popup
            return popup
        }
    }

    init {
        list.cellRenderer = object : ColoredListCellRenderer<Finding>() {
            override fun customizeCellRenderer(list: JList<out Finding>, f: Finding, index: Int, selected: Boolean, focus: Boolean) {
                icon = when (f.kind) {
                    Finding.Kind.NOT_ON_DIAGRAM -> AllIcons.General.Warning
                    Finding.Kind.ENDPOINT -> AllIcons.Nodes.Method
                    Finding.Kind.MISSING_SOURCE -> AllIcons.General.Error
                    Finding.Kind.NOT_ANALYSED -> AllIcons.General.Information
                }
                if (services().size > 1) append("${f.service}  ", SimpleTextAttributes.GRAYED_BOLD_ATTRIBUTES)
                append("${f.kind.title}: ", SimpleTextAttributes.GRAYED_ATTRIBUTES)
                append(f.text, SimpleTextAttributes.REGULAR_BOLD_ATTRIBUTES)
                append("   ${f.detail}", SimpleTextAttributes.GRAYED_ATTRIBUTES)
            }
        }
        ListSpeedSearch.installOn(list) { "${it.text} ${it.detail}" }
        object : DoubleClickListener() {
            override fun onDoubleClick(event: MouseEvent): Boolean {
                openSelected()
                return true
            }
        }.installOn(list)
        list.addKeyListener(object : KeyAdapter() {
            override fun keyPressed(e: KeyEvent) {
                if (e.keyCode == KeyEvent.VK_ENTER) openSelected()
            }
        })
        setContent(ScrollPaneFactory.createScrollPane(list, true))

        val actions = DefaultActionGroup(
            object : DumbAwareAction("Check Again", "Compare the code with the diagrams again", AllIcons.Actions.Refresh) {
                override fun actionPerformed(e: AnActionEvent) = check.schedule(0)
            },
            object : DumbAwareAction("Fix with Agent…", "Have an AI agent update the diagram from these findings", Icons.AGENT) {
                override fun getActionUpdateThread() = ActionUpdateThread.EDT
                override fun update(e: AnActionEvent) {
                    e.presentation.isEnabled = service() != null
                }
                override fun actionPerformed(e: AnActionEvent) {
                    val s = service()
                    popup?.cancel()
                    Agent.start(project, s)
                }
            },
        )
        val toolbar = ActionManager.getInstance().createActionToolbar("ServiceDiagramCodeCheck", actions, true)
        toolbar.targetComponent = this
        setToolbar(toolbar.component)

        check.addListener(parent) { ApplicationManager.getApplication().invokeLater({ refresh() }, { project.isDisposed }) }
        check.start()
        refresh()
    }

    /** The service of the selected finding, else the shown one. */
    private fun service() = list.selectedValue?.service ?: shownService() ?: services().singleOrNull()

    private fun services() = check.findings.orEmpty().map { it.service }.toSet()

    private fun openSelected() {
        val f = list.selectedValue ?: return
        val file = f.file ?: return
        popup?.cancel()
        Navigation.open(project, file, f.offset)
    }

    private fun refresh() {
        val found = check.findings
        val shown = shownService()
        val sorted = found.orEmpty().sortedWith(compareBy({ it.service != shown }, { it.service }, { it.kind }, { it.text }))
        val selected = list.selectedValue
        model.clear()
        sorted.forEach(model::addElement)
        if (selected != null) list.setSelectedValue(sorted.firstOrNull { it == selected }, false)
        list.emptyText.text = when {
            !check.supported -> "Code Check needs the Java plugin"
            check.checking -> "Checking the code…"
            found == null -> "Waiting for the diagrams and indexing…"
            else -> "The code and the diagrams agree"
        }
    }
}
