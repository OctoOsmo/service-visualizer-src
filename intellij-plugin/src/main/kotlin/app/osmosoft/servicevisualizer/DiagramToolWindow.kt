package app.osmosoft.servicevisualizer

import com.google.gson.Gson
import com.intellij.icons.AllIcons
import com.intellij.ide.ActivityTracker
import com.intellij.ide.BrowserUtil
import com.intellij.ide.util.PropertiesComponent
import com.intellij.openapi.Disposable
import com.intellij.openapi.actionSystem.ActionManager
import com.intellij.openapi.actionSystem.ActionUpdateThread
import com.intellij.openapi.actionSystem.AnAction
import com.intellij.openapi.actionSystem.AnActionEvent
import com.intellij.openapi.actionSystem.DataContext
import com.intellij.openapi.actionSystem.DefaultActionGroup
import com.intellij.openapi.actionSystem.Presentation
import com.intellij.openapi.actionSystem.Separator
import com.intellij.openapi.actionSystem.ToggleAction
import com.intellij.openapi.actionSystem.ex.ActionUtil
import com.intellij.openapi.actionSystem.ex.ComboBoxAction
import com.intellij.openapi.diagnostic.logger
import com.intellij.openapi.actionSystem.toolbarLayout.ToolbarLayoutStrategy
import com.intellij.openapi.application.ApplicationManager
import com.intellij.openapi.components.service
import com.intellij.openapi.project.DumbAware
import com.intellij.openapi.project.DumbAwareAction
import com.intellij.openapi.project.DumbAwareToggleAction
import com.intellij.openapi.options.ShowSettingsUtil
import com.intellij.ui.IconManager
import com.intellij.openapi.project.Project
import com.intellij.openapi.ui.SimpleToolWindowPanel
import com.intellij.openapi.util.Disposer
import com.intellij.openapi.wm.ToolWindow
import com.intellij.openapi.wm.ex.ToolWindowEx
import com.intellij.openapi.wm.ToolWindowFactory
import com.intellij.ui.AnimatedIcon
import com.intellij.ui.ColorUtil
import com.intellij.ui.components.JBLabel
import com.intellij.ui.jcef.JBCefApp
import com.intellij.ui.jcef.JBCefBrowser
import com.intellij.ui.jcef.JBCefBrowserBase
import com.intellij.ui.jcef.JBCefJSQuery
import com.intellij.ui.content.ContentManagerEvent
import com.intellij.ui.content.ContentManagerListener
import com.intellij.util.ui.ColorIcon
import com.intellij.util.ui.JBUI
import org.cef.browser.CefBrowser
import org.cef.browser.CefFrame
import org.cef.CefSettings
import org.cef.handler.CefDisplayHandlerAdapter
import org.cef.handler.CefLoadHandler
import org.cef.handler.CefLoadHandlerAdapter
import java.awt.Dimension
import java.awt.event.ComponentAdapter
import java.awt.event.ComponentEvent
import java.net.URI
import java.net.URLDecoder
import java.nio.charset.StandardCharsets
import javax.swing.JComponent
import javax.swing.SwingConstants

class DiagramToolWindowFactory : ToolWindowFactory, DumbAware {
    override fun createToolWindowContent(project: Project, toolWindow: ToolWindow) {
        val factory = toolWindow.contentManager.factory
        val diagram = if (JBCefApp.isSupported()) {
            DiagramPanel(project, toolWindow)
        } else {
            JBLabel("This IDE runs without JCEF, the embedded browser the diagram needs.", SwingConstants.CENTER)
        }
        val tracing = JBCefApp.isSupported() && FlowTracePanel.supported
        toolWindow.contentManager.addContent(factory.createContent(diagram, if (tracing) MAP_TAB else null, false).apply { isCloseable = false })
        // Flow Trace: one flow through the code, class by class; built from the code by the IDE, so Java only for now.
        if (tracing) {
            toolWindow.contentManager.addContent(factory.createContent(FlowTracePanel(project, toolWindow), FlowTracePanel.TAB, false).apply { isCloseable = false })
        }
    }

    private companion object {
        const val MAP_TAB = "Service Map"
    }
}

/** What the viewer reports after each change (see `svIdePost` in the viewer's App.jsx). */
internal class ViewerState(
    val model: String = "",
    val title: String? = null,
    val subtitle: String? = null,
    val flows: List<Flow> = emptyList(),
    val flow: String? = null,
    val level: Int = 1,
    val modules: Boolean = false,
    val legend: Boolean = false,
    val map: Boolean = false,
) {
    class Flow(val id: String = "", val label: String = "", val color: String? = null, val dead: Boolean = false, val steps: Int = 0)
}

/** What the diagram tab does when the diagrams are converted again; apart from the browser so it can be tested. */
internal object DiagramView {
    sealed interface Next {
        /** The same service: the page loads its model again, keeping the view. */
        data object Reload : Next
        data class Open(val name: String) : Next
        /** No diagrams, the status page shown: it says why, again. */
        data object ReloadStatus : Next
        data object Status : Next
    }

    /**
     * Stays on the service the page at [url] shows when it still has a diagram, or when its folder fails to build (the
     * viewer shows why, over the last good one); else the first service, else the status page.
     */
    fun next(url: String, base: String, snap: DiagramService.Snapshot, repoOf: (String) -> String?): Next {
        val current = modelIn(url, base)
        return when {
            current != null && (current in snap.models || repoOf(current)?.let { it in snap.errors } == true) -> Next.Reload
            snap.names.isNotEmpty() -> Next.Open(snap.names.first())
            url.endsWith("/status.html") -> Next.ReloadStatus
            else -> Next.Status
        }
    }

    /**
     * How wide the tool window must be for its title bar to hold everything on one line without squeezing: the window's
     * name, the tabs, the map's controls (as wide as the texts they show now: the service, the longest flow name) and the
     * diagram's own actions. Below it the map's controls go to a toolbar of their own. [measure]: a text's width in the
     * title bar's font; [px]: a size in unscaled pixels, scaled.
     */
    fun titleBarWidth(s: ViewerState?, windowTitle: String, tabs: List<String>, measure: (String) -> Int, px: (Int) -> Int): Int {
        val icon = px(28)        // an icon button with its margins
        val text = px(22)        // the padding of a text button or tab
        val combo = px(44)       // a combo's padding and arrow
        val flows = s?.flows.orEmpty()
        val service = measure(s?.title ?: s?.model ?: "") + px(16) + combo
        val flow = if (flows.isEmpty()) 0
        else (flows.map { if (it.dead) "✕ ${it.label}" else it.label } + "No flow").maxOf(measure) + px(14) + combo + 2 * icon
        val levels = listOf("Overview", if (s?.modules == true) "Modules" else "Components", "Details").sumOf { measure(it) + text }
        val viewer = service + flow + levels + 2 * icon + measure("Legend") + measure("Map") + 2 * text + 3 * px(10)
        // Code Check with a number of findings, the agent's longest text, the dropdown, Refresh, Open in Browser, Settings, the
        // tool window's menu and Hide.
        val diagram = measure("Code Check (99)") + measure("Agent running…").coerceAtLeast(measure("Update with Agent")) +
            2 * (px(16) + text) + 6 * icon
        val head = measure(windowTitle) + px(20) + tabs.sumOf { measure(it) + text }
        return head + viewer + diagram + px(24)
    }

    /**
     * The same for the Flow Trace tab: the flow picker as wide as its text now ([pickerText]), Previous and Next Flow,
     * Group by Flow, Trace from Caret, Rebuild, Save, and the tool window's own buttons (the map's Code Check and agent are
     * not shown there).
     */
    fun traceTitleBarWidth(pickerText: String, windowTitle: String, tabs: List<String>, measure: (String) -> Int, px: (Int) -> Int): Int {
        val icon = px(28)
        val text = px(22)
        val picker = measure(pickerText) + px(16) + px(44)
        val controls = picker + 3 * icon + measure("Trace from Caret") + px(16) + text + 2 * icon
        val head = measure(windowTitle) + px(20) + tabs.sumOf { measure(it) + text }
        return head + controls + 5 * icon + px(24)
    }

    /** The service a viewer page of this project's server ([base]) shows: its `model` parameter. */
    fun modelIn(url: String, base: String): String? {
        if (!url.startsWith(base) || url.contains("/status.html")) return null
        val query = runCatching { URI(url).rawQuery }.getOrNull() ?: return null
        return query.split('&').map { it.split('=', limit = 2) }.firstOrNull { it[0] == "model" && it.size == 2 }
            ?.let { URLDecoder.decode(it[1], StandardCharsets.UTF_8) }
    }
}

/**
 * The viewer in an embedded browser, with its controls in the tool window title bar (or a toolbar below it when the window is narrow); reloads the diagram, keeping the
 * view, after each conversion.
 */
private val LOG = logger<DiagramPanel>()

private class DiagramPanel(private val project: Project, private val toolWindow: ToolWindow) : SimpleToolWindowPanel(true, true) {
    private val parent: Disposable = toolWindow.disposable
    private val diagrams = project.service<DiagramService>()
    private val browser = JBCefBrowser.createBuilder().build().also { Disposer.register(parent, it) }
    private val bridge = JBCefJSQuery.create(browser as JBCefBrowserBase).also { Disposer.register(parent, it) }
    private val openQuery = JBCefJSQuery.create(browser as JBCefBrowserBase).also { Disposer.register(parent, it) }
    private val props = PropertiesComponent.getInstance()
    private val codeCheck = project.service<CodeCheckService>()

    /** The viewer's state, null while no diagram is shown. Read and written on the EDT. */
    private var state: ViewerState? = null
    /** Puts the map's controls in the title bar or in a toolbar of their own, whichever fits (set up in init). */
    private var place: () -> Unit = {}

    val shownModel get() = state?.model

    /** Actions on the project's diagrams rather than the view, after the viewer's controls in the title bar. */
    private val diagramActions: List<AnAction> = listOf(
        object : DumbAwareAction("Reload from Files", "Read the project's .c4 files again", AllIcons.Actions.Refresh) {
            override fun actionPerformed(e: AnActionEvent) = diagrams.refresh(0)
        },
        object : DumbAwareAction("Open in Browser", "Open this diagram, or the flow trace shown, in the default browser", AllIcons.General.Web) {
            override fun actionPerformed(e: AnActionEvent) {
                // On the Flow Trace tab, the trace shown (the map when there is none).
                val trace = (toolWindow.contentManager.selectedContent?.component as? FlowTracePanel)?.pageUrl(diagrams.server.base)
                BrowserUtil.browse(trace ?: state?.let { diagrams.server.modelUrl(it.model) } ?: diagrams.server.base)
            }
        },
        object : DumbAwareAction("Settings…", "Service Visualizer settings: agent, prompts, diagram skills, Code Check and flow order", AllIcons.General.Settings) {
            override fun actionPerformed(e: AnActionEvent) = ShowSettingsUtil.getInstance().showSettingsDialog(project, AgentConfigurable::class.java)
        },
    )

    init {
        setContent(browser.component)
        MacTrackpad.pinch(browser.component) { x, y, f -> command("{type:'pinch',x:$x,y:$y,f:$f}") }
        MacTrackpad.wheel(browser.cefBrowser.uiComponent as? JComponent ?: browser.component) { w ->
            state != null && run {
                command("{type:'wheel',x:${w.x},y:${w.y},dx:${w.dx},dy:${w.dy},ctrl:${w.ctrl},meta:${w.meta},touch:${w.touch}}")
                true
            }
        }
        ApplicationManager.getApplication().messageBus.connect(parent)
            .subscribe(FlowSortListener.TOPIC, FlowSortListener { command("{type:'sort',by:'${it.id}'}") })
        ApplicationManager.getApplication().messageBus.connect(parent).subscribe(MotionListener.TOPIC, MotionListener {
            browser.cefBrowser.executeJavaScript(AgentSettings.get().motionJs, browser.cefBrowser.url, 0)
        })
        bridge.addHandler { json ->
            val s = runCatching { Gson().fromJson(json, ViewerState::class.java) }.getOrNull()
            ApplicationManager.getApplication().invokeLater({ showState(s) }, { project.isDisposed })
            null
        }
        openQuery.addHandler { entry ->
            state?.model?.let { Navigation.openSource(project, it, entry) }
            null
        }
        browser.jbCefClient.addLoadHandler(object : CefLoadHandlerAdapter() {
            override fun onLoadStart(b: CefBrowser, frame: CefFrame, type: org.cef.network.CefRequest.TransitionType) {
                if (frame.isMain) ApplicationManager.getApplication().invokeLater({ showState(null) }, { project.isDisposed })
            }

            override fun onLoadEnd(b: CefBrowser, frame: CefFrame, httpStatusCode: Int) {
                if (!frame.isMain) return
                val post = bridge.inject("s", "function(r) {}", "function(c, m) {}")
                val open = openQuery.inject("s", "function(r) {}", "function(c, m) {}")
                b.executeJavaScript("window.svIdePost = s => { $post }; window.svIdeOpen = s => { $open }; dispatchEvent(new Event('sv-ide'));", b.url, 0)
            }

            override fun onLoadError(b: CefBrowser, frame: CefFrame, code: CefLoadHandler.ErrorCode, text: String, url: String) {
                if (frame.isMain) LOG.warn("Viewer did not load $url: $code $text")
            }
        }, browser.cefBrowser)
        // The viewer's console in idea.log: errors always, the rest with debug logging on.
        browser.jbCefClient.addDisplayHandler(object : CefDisplayHandlerAdapter() {
            override fun onConsoleMessage(b: CefBrowser, level: CefSettings.LogSeverity, message: String, source: String, line: Int): Boolean {
                val text = "Viewer console: $message ($source:$line)"
                if (level == CefSettings.LogSeverity.LOGSEVERITY_ERROR || level == CefSettings.LogSeverity.LOGSEVERITY_FATAL) LOG.warn(text) else LOG.debug(text)
                return false
            }
        }, browser.cefBrowser)

        val viewer = viewerActions()
        val toolbar = ActionManager.getInstance().createActionToolbar("ServiceDiagram", DefaultActionGroup(viewer), true)
        toolbar.targetComponent = this
        toolbar.layoutStrategy = ToolbarLayoutStrategy.WRAP_STRATEGY
        // The viewer's controls follow the title on the left; the title bar does not wrap, so in a narrow window they move to a
        // toolbar of their own that does.
        toolWindow.setTitleActions(diagramActions)
        var inTitle: Boolean? = null
        place = place@{
            // The title bar is the tool window's, shared by its tabs: the map's controls go there only while the map is shown,
            // and only while they fit with the rest (the title bar squeezes what does not fit, and hides the tabs).
            val shown = toolWindow.contentManager.selectedContent?.component === this
            // The tab shown sets the title bar's controls (the Flow Trace tab its own); this one sets them again when shown.
            if (!shown) {
                inTitle = null
                return@place
            }
            val fm = getFontMetrics(JBUI.Fonts.label())
            val need = DiagramView.titleBarWidth(state, toolWindow.stripeTitle, toolWindow.contentManager.contents.mapNotNull { it.displayName },
                fm::stringWidth, JBUI::scale)
            val wide = width >= need
            if (wide != inTitle) {
                inTitle = wide
                (toolWindow as? ToolWindowEx)?.setTabActions(*(if (wide) viewer else emptyList()).toTypedArray())
                setToolbar(if (wide) null else toolbar.component)
            }
        }
        place()
        addComponentListener(object : ComponentAdapter() {
            override fun componentResized(e: ComponentEvent) = place()
        })
        toolWindow.contentManager.addContentManagerListener(object : ContentManagerListener {
            override fun selectionChanged(event: ContentManagerEvent) = place()
        })

        browser.loadURL(diagrams.server.statusUrl)
        diagrams.addListener(parent) { ApplicationManager.getApplication().invokeLater({ showDiagram() }, { project.isDisposed }) }
        diagrams.start()
        diagrams.snapshot?.let { showDiagram() }
        codeCheck.addListener(parent) { ActivityTracker.getInstance().inc() }
        codeCheck.start()
    }

    private fun showState(s: ViewerState?) {
        state = s
        // Another service or other flows: other texts in the title bar, which may no longer fit (or fit again).
        place()
        if (s != null) {
            props.setValue(LEGEND_KEY, s.legend)
            props.setValue(MAP_KEY, s.map)
        }
        ActivityTracker.getInstance().inc()
    }

    private fun command(js: String) {
        if (state == null) return
        browser.cefBrowser.executeJavaScript("window.svCommand && svCommand($js)", browser.cefBrowser.url, 0)
    }

    private fun viewerUrl(name: String) =
        "${diagrams.server.modelUrl(name)}&ide=1&legend=${if (props.getBoolean(LEGEND_KEY)) 1 else 0}&map=${if (props.getBoolean(MAP_KEY)) 1 else 0}&sort=${AgentSettings.get().flowSort.id}&${AgentSettings.get().motionQuery}"

    private fun viewerActions(): List<AnAction> = listOf(
        ServiceCombo(),
        FlowCombo(),
        object : ViewerAction("Previous Flow", "Highlight the previous flow ([)", AllIcons.Actions.Back) {
            override fun actionPerformed(e: AnActionEvent) = command("{type:'step',d:-1}")
            override fun update(e: AnActionEvent) {
                e.presentation.isEnabled = state?.flows?.isNotEmpty() == true
            }
        },
        object : ViewerAction("Next Flow", "Highlight the next flow (])", AllIcons.Actions.Forward) {
            override fun actionPerformed(e: AnActionEvent) = command("{type:'step',d:1}")
            override fun update(e: AnActionEvent) {
                e.presentation.isEnabled = state?.flows?.isNotEmpty() == true
            }
        },
        Separator.create(),
        LevelAction(1, "Overview"),
        object : LevelAction(2, "Components") {
            override fun update(e: AnActionEvent) {
                super.update(e)
                val text = if (state?.modules == true) "Modules" else "Components"
                e.presentation.text = text
                e.presentation.description = "Fly to the $text level (2)"
            }
        },
        LevelAction(3, "Details"),
        Separator.create(),
        object : ViewerAction("Zoom Out", "Zoom out (-)", AllIcons.General.ZoomOut) {
            override fun actionPerformed(e: AnActionEvent) = command("{type:'zoom',f:${1 / ZOOM_STEP}}")
        },
        object : ViewerAction("Zoom In", "Zoom in (+)", AllIcons.General.ZoomIn) {
            override fun actionPerformed(e: AnActionEvent) = command("{type:'zoom',f:$ZOOM_STEP}")
        },
        Separator.create(),
        TextToggle("Legend", "Show the legend: link types and node shapes", { it.legend }) { on -> command("{type:'legend',on:$on}") },
        TextToggle("Map", "Show the minimap (M)", { it.map }) { on -> command("{type:'map',on:$on}") },
        Separator.create(),
        CodeCheckAction(),
        AgentAction(),
    )

    /**
     * Next to Code Check, as it fixes what Code Check finds: creates the diagram (none shown) or updates the shown one; with a
     * badge when Code Check found differences, a spinner while the agent runs.
     */
    private inner class AgentAction : DumbAwareAction("Update with Agent", null, Icons.AGENT) {
        private val agentWithBadge by lazy { IconManager.getInstance().withIconBadge(Icons.AGENT, JBUI.CurrentTheme.IconBadge.WARNING) }

        init {
            templatePresentation.putClientProperty(ActionUtil.SHOW_TEXT_IN_TOOLBAR, true)
        }

        override fun getActionUpdateThread() = ActionUpdateThread.BGT

        override fun update(e: AnActionEvent) {
            val p = e.presentation
            val model = state?.model
            val busy = Agent.isRunning(project, model)
            val count = model?.let { m -> codeCheck.findings(m).count { it.kind != Finding.Kind.NOT_ANALYSED } } ?: 0
            p.isEnabled = !busy
            p.text = when {
                busy -> "Agent running…"
                model == null -> "Create with Agent"
                else -> "Update with Agent"
            }
            p.icon = when {
                busy -> AnimatedIcon.Default.INSTANCE
                count > 0 -> agentWithBadge
                else -> Icons.AGENT
            }
            p.description = when {
                busy -> "An AI agent is working on the diagram; the progress is in the status bar"
                model == null -> "Have an AI agent (Claude Code, Copilot CLI, Codex or Junie) create the diagram from the code"
                count > 0 -> "Fix $count Code Check finding${if (count > 1) "s" else ""} of $model with an AI agent (Claude Code, Copilot CLI, Codex or Junie)"
                else -> "Have an AI agent (Claude Code, Copilot CLI, Codex or Junie) update the diagram of $model from the code"
            }
        }

        override fun actionPerformed(e: AnActionEvent) = Agent.start(project, state?.model)
    }

    /** The Code Check status (✓, ⚠ with the number of differences, or a spinner); opens the list of differences. */
    private inner class CodeCheckAction : DumbAwareAction("Code Check") {
        init {
            templatePresentation.putClientProperty(ActionUtil.SHOW_TEXT_IN_TOOLBAR, true)
        }

        override fun getActionUpdateThread() = ActionUpdateThread.EDT

        override fun update(e: AnActionEvent) {
            val p = e.presentation
            p.isVisible = codeCheck.supported
            val found = codeCheck.findings
            val count = found?.size ?: 0
            p.text = if (count > 0) "Code Check ($count)" else "Code Check"
            p.icon = when {
                codeCheck.checking -> AnimatedIcon.Default.INSTANCE
                found == null -> AllIcons.General.Information
                found.isEmpty() -> AllIcons.General.InspectionsOK
                found.any { it.kind != Finding.Kind.NOT_ANALYSED } -> AllIcons.General.Warning
                else -> AllIcons.General.Information
            }
            p.description = when {
                codeCheck.checking -> "Checking the code against the diagrams…"
                found == null -> "Waiting for the diagrams and indexing"
                found.isEmpty() -> "The code and the diagrams agree"
                else -> "$count differences between the code and the diagrams — click to see them"
            }
        }

        override fun actionPerformed(e: AnActionEvent) {
            val popup = CodeCheckPanel.popup(project) { state?.model }
            val button = e.inputEvent?.component as? JComponent
            if (button != null) popup.showUnderneathOf(button) else popup.showInFocusCenter()
        }
    }

    private abstract inner class ViewerAction(text: String, description: String, icon: javax.swing.Icon?) :
        DumbAwareAction(text, description, icon) {
        override fun getActionUpdateThread() = ActionUpdateThread.EDT
        override fun update(e: AnActionEvent) {
            e.presentation.isEnabled = state != null
        }
    }

    private open inner class LevelAction(private val level: Int, text: String) :
        TextToggle(text, "Fly to the $text level ($level)", { it.level == level }, { command("{type:'level',n:$level}") })

    /** A toggle shown as text in the toolbar, selected from the viewer's state. */
    private open inner class TextToggle(
        text: String,
        description: String,
        private val selected: (ViewerState) -> Boolean,
        private val set: (Boolean) -> Unit,
    ) : DumbAwareToggleAction(text, description, null) {
        init {
            templatePresentation.putClientProperty(ActionUtil.SHOW_TEXT_IN_TOOLBAR, true)
        }

        override fun getActionUpdateThread() = ActionUpdateThread.EDT
        override fun isSelected(e: AnActionEvent) = state?.let(selected) == true
        override fun setSelected(e: AnActionEvent, on: Boolean) = set(on)
        override fun update(e: AnActionEvent) {
            super.update(e)
            e.presentation.isEnabled = state != null
        }
    }

    /** The shown service; lists every diagram of the project, and the folders whose model does not build. */
    private inner class ServiceCombo : ComboBoxAction(), DumbAware {
        override fun getActionUpdateThread() = ActionUpdateThread.EDT

        override fun update(e: AnActionEvent) {
            val s = state
            val snap = diagrams.snapshot
            e.presentation.isVisible = s != null
            e.presentation.text = s?.title ?: s?.model
            e.presentation.description = listOfNotNull(s?.subtitle, "Switch service").joinToString(" · ")
            e.presentation.icon = AllIcons.Nodes.Module
            e.presentation.isEnabled = snap != null && (snap.names.size > 1 || snap.errors.isNotEmpty())
        }

        override fun createPopupActionGroup(button: JComponent, context: DataContext): DefaultActionGroup {
            val snap = diagrams.snapshot ?: return DefaultActionGroup()
            val group = DefaultActionGroup()
            snap.names.sorted().forEach { name ->
                group.add(object : DumbAwareAction(name, null, if (name == state?.model) AllIcons.Actions.Checked else null) {
                    override fun actionPerformed(e: AnActionEvent) = browser.loadURL(viewerUrl(name))
                })
            }
            if (snap.errors.isNotEmpty()) group.addSeparator("Do not build")
            snap.errors.forEach { (repo, error) ->
                group.add(object : DumbAwareAction("$repo: model does not build", error, AllIcons.General.Error) {
                    override fun actionPerformed(e: AnActionEvent) {}
                    override fun getActionUpdateThread() = ActionUpdateThread.BGT
                    override fun update(e: AnActionEvent) {
                        e.presentation.isEnabled = false
                    }
                })
            }
            return group
        }
    }

    /** The highlighted flow, in its colour; the list shows every flow with its number of steps. */
    private inner class FlowCombo : ComboBoxAction(), DumbAware {
        override fun getActionUpdateThread() = ActionUpdateThread.EDT

        override fun update(e: AnActionEvent) {
            val s = state
            e.presentation.isVisible = s != null && s.flows.isNotEmpty()
            val f = s?.flows?.firstOrNull { it.id == s.flow }
            e.presentation.text = f?.let { label(it) } ?: "No flow"
            e.presentation.icon = f?.let { dot(it) } ?: EMPTY_DOT
            e.presentation.description = "Highlight a flow ([ and ] step through them)"
        }

        /** As wide as the longest flow name, so stepping through flows does not move the arrows next to it. */
        override fun createComboBoxButton(presentation: Presentation): ComboBoxButton = object : ComboBoxButton(presentation) {
            override fun getPreferredSize(): Dimension {
                val size = super.getPreferredSize()
                val names = state?.flows?.map { label(it) }.orEmpty() + "No flow"
                val fm = getFontMetrics(font)
                size.width += names.maxOf { fm.stringWidth(it) } - fm.stringWidth(text.orEmpty())
                return size
            }
        }

        override fun createPopupActionGroup(button: JComponent, context: DataContext): DefaultActionGroup {
            val s = state ?: return DefaultActionGroup()
            val group = DefaultActionGroup()
            group.add(object : DumbAwareAction("No flow", "Show the whole diagram", EMPTY_DOT) {
                override fun actionPerformed(e: AnActionEvent) = command("{type:'flow',id:null}")
            })
            group.addSeparator()
            s.flows.forEachIndexed { i, f ->
                val key = if (i < 6) "  (${i + 4})" else ""
                group.add(object : DumbAwareAction("${label(f)}$key", "${if (f.dead) "Unused · " else ""}${f.steps} steps", dot(f)) {
                    override fun actionPerformed(e: AnActionEvent) = command("{type:'flow',id:${Gson().toJson(f.id)}}")
                })
            }
            return group
        }

        private fun label(f: ViewerState.Flow) = if (f.dead) "✕ ${f.label}" else f.label
        private fun dot(f: ViewerState.Flow) =
            ColorIcon(JBUI.scale(10), runCatching { ColorUtil.fromHex(f.color ?: "") }.getOrNull() ?: java.awt.Color.GRAY)
    }

    /** Stays on the shown service when it still exists (or its folder fails to build: the viewer shows why). */
    private fun showDiagram() {
        val snap = diagrams.snapshot ?: return
        val url = browser.cefBrowser.url.orEmpty()
        when (val next = DiagramView.next(url, diagrams.server.base, snap, diagrams::knownRepo)) {
            DiagramView.Next.Reload -> browser.cefBrowser.executeJavaScript("dispatchEvent(new Event('sv-reload'))", url, 0)
            is DiagramView.Next.Open -> browser.loadURL(viewerUrl(next.name))
            DiagramView.Next.ReloadStatus -> browser.cefBrowser.reload()
            DiagramView.Next.Status -> browser.loadURL(diagrams.server.statusUrl)
        }
        ActivityTracker.getInstance().inc()
    }

    private companion object {
        const val LEGEND_KEY = "service.visualizer.legend"
        const val MAP_KEY = "service.visualizer.map"
        const val ZOOM_STEP = 1.6
        val EMPTY_DOT = ColorIcon(JBUI.scale(10), java.awt.Color.GRAY, true)
    }
}
