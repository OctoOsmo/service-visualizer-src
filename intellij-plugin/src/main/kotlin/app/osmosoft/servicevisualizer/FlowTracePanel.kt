package app.osmosoft.servicevisualizer

import com.google.gson.Gson
import com.google.gson.JsonParser
import com.intellij.icons.AllIcons
import com.intellij.ide.util.PropertiesComponent
import com.intellij.openapi.project.DumbAwareToggleAction
import com.intellij.openapi.progress.ProcessCanceledException
import com.intellij.ide.ActivityTracker
import com.intellij.openapi.Disposable
import com.intellij.openapi.actionSystem.ActionManager
import com.intellij.openapi.actionSystem.ActionUpdateThread
import com.intellij.openapi.actionSystem.AnAction
import com.intellij.openapi.actionSystem.AnActionEvent
import com.intellij.openapi.actionSystem.CommonDataKeys
import com.intellij.openapi.actionSystem.DataContext
import com.intellij.openapi.actionSystem.DefaultActionGroup
import com.intellij.openapi.actionSystem.ex.ActionUtil
import com.intellij.openapi.actionSystem.ex.ComboBoxAction
import com.intellij.openapi.application.ApplicationManager
import com.intellij.openapi.application.ModalityState
import com.intellij.openapi.application.ReadAction
import com.intellij.openapi.components.service
import com.intellij.openapi.diagnostic.logger
import com.intellij.openapi.fileEditor.FileEditorManager
import com.intellij.openapi.project.DumbAware
import com.intellij.openapi.project.DumbAwareAction
import com.intellij.openapi.project.DumbService
import com.intellij.openapi.project.Project
import com.intellij.openapi.ui.SimpleToolWindowPanel
import com.intellij.openapi.util.Disposer
import com.intellij.openapi.vfs.VirtualFileManager
import com.intellij.openapi.wm.ToolWindow
import com.intellij.openapi.wm.ToolWindowManager
import com.intellij.psi.PsiDocumentManager
import com.intellij.psi.PsiElement
import com.intellij.psi.SmartPsiElementPointer
import com.intellij.psi.PsiFile
import com.intellij.psi.PsiManager
import com.intellij.psi.PsiTreeChangeAdapter
import com.intellij.psi.PsiTreeChangeEvent
import com.intellij.openapi.wm.ex.ToolWindowManagerListener
import com.intellij.ui.content.ContentManagerEvent
import com.intellij.ui.content.ContentManagerListener
import com.intellij.ui.AnimatedIcon
import com.intellij.ui.jcef.JBCefBrowser
import com.intellij.ui.jcef.JBCefBrowserBase
import com.intellij.ui.jcef.JBCefJSQuery
import com.intellij.util.Alarm
import com.intellij.util.concurrency.AppExecutorUtil
import org.jetbrains.concurrency.CancellablePromise
import org.cef.browser.CefBrowser
import org.cef.browser.CefFrame
import org.cef.handler.CefLoadHandlerAdapter
import com.intellij.openapi.actionSystem.toolbarLayout.ToolbarLayoutStrategy
import com.intellij.notification.NotificationGroupManager
import com.intellij.notification.NotificationType
import com.intellij.openapi.command.WriteCommandAction
import com.intellij.openapi.vfs.VfsUtil
import com.intellij.openapi.wm.ex.ToolWindowEx
import java.awt.event.ComponentAdapter
import java.awt.event.ComponentEvent
import javax.swing.Icon
import javax.swing.JComponent
import com.intellij.ui.ColorUtil
import com.intellij.util.ui.ColorIcon
import com.intellij.util.ui.JBUI

/**
 * The Flow Trace tab: one flow through the code, class by class and step by step, built by the IDE's analysis of the code
 * (a [FlowTracer]) from an endpoint, a listener, a timer or any method, and rebuilt as the code changes, unsaved edits included.
 */
internal class FlowTracePanel(private val project: Project, private val toolWindow: ToolWindow) : SimpleToolWindowPanel(true, true) {
    private val parent: Disposable = toolWindow.disposable
    private val server = project.service<DiagramService>().server
    private val browser = JBCefBrowser.createBuilder().build().also { Disposer.register(parent, it) }
    private val openQuery = JBCefJSQuery.create(browser as JBCefBrowserBase).also { Disposer.register(parent, it) }
    private val alarm = Alarm(Alarm.ThreadToUse.POOLED_THREAD, parent)

    /** Puts the controls in the title bar or in a toolbar of their own, whichever fits (set up in init). */
    private var place: () -> Unit = {}
    /** The flow picker's text when [place] last ran: another one may no longer fit, or fit again. */
    private var placedFor: String? = null

    /** Read and written on the EDT. */
    private var entries: List<FlowEntry>? = null
    private var flows: List<BusinessFlows.Flow> = emptyList()
    private var current: FlowEntry? = null
    /** The business flow [current] was picked from, for the title. */
    private var currentFlow: String? = null
    /** The method the caret was in, when its whole flow is shown (traced from [current], an entry that reaches it). */
    private var focus: FlowEntry? = null
    /** The entries whose flows reach [focus], each with the business flow it starts, if any. */
    private var reaching: List<Pair<FlowEntry, String?>> = emptyList()
    private var byFlow: Boolean
        get() = PropertiesComponent.getInstance().getBoolean(BY_FLOW_KEY, true)
        set(v) = PropertiesComponent.getInstance().setValue(BY_FLOW_KEY, v, true)
    private var json: String? = null
    private var tracing = false
    private var loaded = false
    /** The code changed while the tab was hidden: rebuild when it is shown. */
    private var stale = false
    /** The list of entries is older than the code; reloaded when the list is opened, at most every [ENTRIES_EVERY_MS]. */
    private var entriesStale = false
    private var entriesLoadedAt = 0L

    init {
        setContent(browser.component)
        // The trackpad as on the diagram: JCEF's off-screen browser gets neither pinch nor fine scroll deltas.
        MacTrackpad.pinch(browser.component) { x, y, f -> command("{type:'pinch',x:$x,y:$y,f:$f}") }
        MacTrackpad.wheel(browser.cefBrowser.uiComponent as? JComponent ?: browser.component) { w ->
            loaded && json != null && run {
                command("{type:'wheel',x:${w.x},y:${w.y},dx:${w.dx},dy:${w.dy},ctrl:${w.ctrl},meta:${w.meta},touch:${w.touch}}")
                true
            }
        }
        openQuery.addHandler { s ->
            runCatching { JsonParser.parseString(s).asJsonObject }.getOrNull()?.let { o ->
                val url = o.get("file")?.asString ?: return@let
                val offset = o.get("offset")?.asInt ?: 0
                ApplicationManager.getApplication().invokeLater({
                    VirtualFileManager.getInstance().findFileByUrl(url)?.let { Navigation.open(project, it, offset) }
                }, { project.isDisposed })
            }
            null
        }
        browser.jbCefClient.addLoadHandler(object : CefLoadHandlerAdapter() {
            override fun onLoadEnd(b: CefBrowser, frame: CefFrame, httpStatusCode: Int) {
                if (!frame.isMain) return
                val open = openQuery.inject("s", "function(r) {}", "function(c, m) {}")
                b.executeJavaScript("window.svIdeOpen = s => { $open };", b.url, 0)
                ApplicationManager.getApplication().invokeLater({
                    loaded = true
                    push()
                }, { project.isDisposed })
            }
        }, browser.cefBrowser)
        browser.loadURL("${server.base}trace.html?ide=1&${AgentSettings.get().motionQuery}")
        ApplicationManager.getApplication().messageBus.connect(parent).subscribe(MotionListener.TOPIC, MotionListener {
            browser.cefBrowser.executeJavaScript(AgentSettings.get().motionJs, browser.cefBrowser.url, 0)
        })

        // The picker goes last: its width follows the flow's name, and the buttons must not move when it changes.
        val controls = listOf<AnAction>(GroupByFlowAction(), TraceCaretAction(), RefreshAction(), SaveTracesAction(), StepFlowAction(-1), StepFlowAction(1), EntryCombo())
        val toolbar = ActionManager.getInstance().createActionToolbar("ServiceDiagramFlowTrace", DefaultActionGroup(controls), true)
        toolbar.targetComponent = this
        toolbar.layoutStrategy = ToolbarLayoutStrategy.WRAP_STRATEGY
        // As on the map: the controls follow the tabs in the title bar while they fit, else they get a toolbar of their own.
        var inTitle: Boolean? = null
        place = place@{
            val shown = toolWindow.contentManager.selectedContent?.component === this
            // The tab shown sets the title bar's controls; this one sets them again when shown.
            if (!shown) {
                inTitle = null
                return@place
            }
            val fm = getFontMetrics(JBUI.Fonts.label())
            val need = DiagramView.traceTitleBarWidth(pickerText(), toolWindow.stripeTitle,
                toolWindow.contentManager.contents.mapNotNull { it.displayName }, fm::stringWidth, JBUI::scale)
            val wide = width >= need
            if (wide != inTitle) {
                inTitle = wide
                (toolWindow as? ToolWindowEx)?.setTabActions(*(if (wide) controls else emptyList()).toTypedArray())
                setToolbar(if (wide) null else toolbar.component)
            }
        }
        place()
        addComponentListener(object : ComponentAdapter() {
            override fun componentResized(e: ComponentEvent) = place()
        })

        // Fresh code: rebuild the trace shortly after Java or Kotlin code stops changing; other files do not change a trace.
        PsiManager.getInstance(project).addPsiTreeChangeListener(object : PsiTreeChangeAdapter() {
            override fun childAdded(e: PsiTreeChangeEvent) = changed(e)
            override fun childRemoved(e: PsiTreeChangeEvent) = changed(e)
            override fun childReplaced(e: PsiTreeChangeEvent) = changed(e)
            override fun childMoved(e: PsiTreeChangeEvent) = changed(e)
            override fun childrenChanged(e: PsiTreeChangeEvent) = changed(e)
            override fun propertyChanged(e: PsiTreeChangeEvent) = changed(e)
        }, parent)
        // A hidden tab is rebuilt when it is shown again.
        toolWindow.contentManager.addContentManagerListener(object : ContentManagerListener {
            override fun selectionChanged(event: ContentManagerEvent) {
                place()
                whenShown()
            }
        })
        project.messageBus.connect(parent).subscribe(ToolWindowManagerListener.TOPIC, object : ToolWindowManagerListener {
            override fun stateChanged(manager: ToolWindowManager) = whenShown()
        })
        DumbService.getInstance(project).runWhenSmart { loadEntries() }
        // The diagrams' flows change with the .c4 files.
        project.service<DiagramService>().addListener(parent) {
            ApplicationManager.getApplication().invokeLater({ loadEntries() }, { project.isDisposed })
        }
    }

    /** Traces [entry] and shows it. */
    fun show(entry: FlowEntry, flow: String? = null) {
        focus = null
        reaching = emptyList()
        current = entry
        // An entry traced from the caret is named and coloured as the diagram's flow it starts, as when picked from the list.
        currentFlow = flow ?: entry.pointer.element?.let { el -> flows.firstOrNull { f -> f.entries.any { it.pointer.element == el } }?.label }
        trace()
    }

    /**
     * Shows the flow the caret's [at] is in: the whole of it, from an entry that reaches it (one of a business flow first),
     * with [at] marked; or from [at] on when [at] is an entry itself or no entry reaches it.
     */
    fun showCaret(at: FlowEntry) {
        if (at.kind != "method") return show(at)
        focus = at
        reaching = emptyList()
        current = at
        currentFlow = null
        tracing = true
        ActivityTracker.getInstance().inc()
        val known = flows
        val listed = entries.orEmpty()
        ReadAction.nonBlocking<List<Pair<FlowEntry, String?>>> {
            guarded { reachingFrom(at, known, listed) }.getOrDefault(emptyList())
        }
            .inSmartMode(project)
            .expireWith(parent)
            .coalesceBy(this, "reaching")
            .finishOnUiThread(ModalityState.any()) { found ->
                if (focus !== at) return@finishOnUiThread
                reaching = found
                found.firstOrNull()?.let { (e, f) ->
                    current = e
                    currentFlow = f
                }
                trace()
            }
            .submit(AppExecutorUtil.getAppExecutorService())
    }

    private fun reachingFrom(at: FlowEntry, known: List<BusinessFlows.Flow>, listed: List<FlowEntry>): List<Pair<FlowEntry, String?>> {
            val element = at.pointer.element ?: return emptyList()
            val found = FlowTracer.EP.extensionList.flatMap { it.entriesReaching(project, element) }
            // The very entries of the list (same objects), so the list can mark them.
            return found.map { e ->
                val el = e.pointer.element
                val flow = known.firstOrNull { f -> f.entries.any { it.pointer.element == el } }
                val same = flow?.entries?.firstOrNull { it.pointer.element == el } ?: listed.firstOrNull { it.pointer.element == el } ?: e
                same to flow?.label
            }
                .sortedWith(compareBy({ it.second == null }, { ENTRY_ORDER.indexOf(it.first.kind).let { i -> if (i < 0) 99 else i } }))
    }

    private fun changed(e: PsiTreeChangeEvent) {
        val file = e.file ?: e.child as? PsiFile ?: e.element as? PsiFile
        // A file of another language changed; a directory change (a file added, moved or removed) may be code.
        if (file != null && file.language.id !in CODE_LANGUAGES) return
        schedule()
    }

    private val shown get() = toolWindow.isVisible && toolWindow.contentManager.selectedContent?.component === this

    private fun whenShown() {
        if (!stale || !shown) return
        stale = false
        if (current != null) trace()
    }

    /** After an edit: the trace is rebuilt (now, or when the tab is shown); the list only when it is next opened. */
    private fun schedule() {
        entriesStale = true
        alarm.cancelAllRequests()
        alarm.addRequest({
            ApplicationManager.getApplication().invokeLater({
                if (!shown) stale = true
                else if (current != null) trace()
            }, { project.isDisposed })
        }, REBUILD_DELAY_MS)
    }

    /** The list keeps the entries it has until the new ones are ready. */
    private fun loadEntries() {
        entriesStale = false
        entriesLoadedAt = System.currentTimeMillis()
        ReadAction.nonBlocking<Pair<List<FlowEntry>, List<BusinessFlows.Flow>>?> {
            guarded {
                val all = FlowTracer.EP.extensionList.flatMap { it.entries(project) }
                all to runCatching { BusinessFlows.match(project, all) }.onFailure { if (it is ProcessCanceledException) throw it else LOG.warn(it) }.getOrDefault(emptyList())
            }.getOrNull()
        }
            .inSmartMode(project)
            .expireWith(parent)
            .coalesceBy(this, "entries")
            .finishOnUiThread(ModalityState.any()) {
                if (it == null) {
                    if (entries == null) entries = emptyList()
                } else {
                    entries = it.first
                    flows = it.second
                }
                ActivityTracker.getInstance().inc()
            }
            .submit(AppExecutorUtil.getAppExecutorService())
    }

    /** Reloads the list if the code changed since; not more often than every [ENTRIES_EVERY_MS]. */
    private fun refreshEntries() {
        if (entriesStale && System.currentTimeMillis() - entriesLoadedAt > ENTRIES_EVERY_MS) loadEntries()
    }

    private fun trace() {
        val pointer = current?.pointer ?: return
        val at = focus?.takeIf { it !== current }?.pointer
        tracing = true
        ActivityTracker.getInstance().inc()
        ReadAction.nonBlocking<String> {
            guarded {
                val element = pointer.element ?: return@guarded GONE
                FlowTracer.EP.extensionList.firstNotNullOfOrNull { it.trace(project, element, at?.element) }?.let { Gson().toJson(it) } ?: GONE
            }.getOrElse { Gson().toJson(mapOf("error" to (it.message ?: it.javaClass.simpleName))) }
        }
            .inSmartMode(project)
            .expireWith(parent)
            .coalesceBy(this, "trace")
            .finishOnUiThread(ModalityState.any()) { result ->
                tracing = false
                json = result
                push()
                ActivityTracker.getInstance().inc()
            }
            .submit(AppExecutorUtil.getAppExecutorService())
    }

    /**
     * The trace shown, as the Flow Trace page of the viewer at [site] (the published site or the plugin's own server),
     * with its flow of the diagram if it starts one; null while no trace is shown.
     */
    fun pageUrl(site: String): String? {
        val trace = json?.takeIf { current != null }?.let { runCatching { JsonParser.parseString(it) }.getOrNull() } ?: return null
        if (!trace.isJsonObject || trace.asJsonObject.has("error") || trace.asJsonObject.has("gone")) return null
        val flow = flows.firstOrNull { it.label == currentFlow }
        return SiteLink.traceUrl(site, flow?.service, flow?.id, flow?.label, trace)
    }

    private fun command(js: String) = browser.cefBrowser.executeJavaScript("window.svCommand && svCommand($js)", browser.cefBrowser.url, 0)

    private fun push() {
        val j = json ?: return
        if (!loaded) return
        browser.cefBrowser.executeJavaScript("window.svTrace && svTrace($j)", browser.cefBrowser.url, 0)
    }

    /** The traced entry; the list has every endpoint, listener and timer of the project, typing filters it. */
    /** The flow picker's text: the flow and its entry, and the caret's method when traced from the caret. */
    private fun pickerText(): String {
        val c = current ?: return "Choose a flow to trace…"
        val f = focus
        return when {
            // The same title as the flow picked from the list, and where the caret is in it.
            f != null && f !== c -> listOfNotNull(currentFlow, c.label, if (currentFlow == null) c.owner else null, "● ${f.label}").joinToString("  ·  ")
            f != null && reaching.isEmpty() && !tracing -> "${f.label}  ·  not reached from any entry point"
            // The entry's class is in the trace's ENTRY card; named only when there is no flow name.
            else -> listOfNotNull(currentFlow, c.label, if (currentFlow == null) c.owner else null).joinToString("  ·  ")
        }
    }

    private inner class EntryCombo : ComboBoxAction(), DumbAware {
        override fun getActionUpdateThread() = ActionUpdateThread.EDT

        override fun update(e: AnActionEvent) {
            val c = current
            val text = pickerText()
            e.presentation.text = text
            if (text != placedFor) {
                placedFor = text
                ApplicationManager.getApplication().invokeLater({ place() }, { project.isDisposed })
            }
            e.presentation.icon = when {
                tracing -> AnimatedIcon.Default.INSTANCE
                // The flow's colour, as in the list and on the map.
                c != null -> flows.firstOrNull { it.label == currentFlow }?.let { dot(it) } ?: icon(c.kind)
                else -> AllIcons.Actions.Find
            }
            e.presentation.description = "Trace a flow from an endpoint, a listener or a timer"
            e.presentation.isEnabled = entries != null
        }

        override fun createPopupActionGroup(button: JComponent, context: DataContext): DefaultActionGroup {
            refreshEntries()
            val group = DefaultActionGroup()
            val all = entries.orEmpty()
            if (all.isEmpty()) {
                group.add(disabled("No endpoints, listeners or timers found in the Java or Kotlin code"))
            }
            focus?.let { f ->
                val outside = reaching.filter { it.second == null }
                if (outside.isNotEmpty()) {
                    // The diagram's flows through the method are marked in the list below; here only what is in none of them.
                    group.addSeparator("Through ${f.label}")
                    outside.forEach { (e, flow) ->
                        group.add(object : DumbAwareAction(listOfNotNull(flow, e.label).joinToString("  ·  "), "${e.label}  ·  ${e.owner}", icon(e.kind)) {
                            override fun actionPerformed(ev: AnActionEvent) {
                                current = e
                                currentFlow = flow
                                trace()
                            }
                        })
                    }
                }
            }
            if (byFlow && flows.isNotEmpty()) {
                // The same list as the map's flows, each tracing from where it starts in the code.
                val services = flows.map { it.service }.distinct().size
                var service: String? = null
                for (flow in flows) {
                    if (services > 1 && flow.service != service) group.addSeparator(flow.service)
                    service = flow.service
                    val name = (if (flow.dead) "✕ " else "") + flow.label
                    when (flow.entries.size) {
                        0 -> group.add(disabled(name, dot(flow), "Its entry point was not found in the code"))
                        1 -> group.add(item(flow.entries[0], flow.label, name, dot(flow)))
                        else -> group.add(DefaultActionGroup(name, true).apply {
                            templatePresentation.icon = dot(flow)
                            flow.entries.forEach { add(item(it, flow.label)) }
                        })
                    }
                }
                val inFlows = flows.flatMap { it.entries }.toSet()
                val rest = all.filter { it !in inFlows }
                if (rest.isNotEmpty()) {
                    group.addSeparator("Not in any flow of the diagram")
                    rest.sortedWith(compareBy({ it.kind }, { it.label })).forEach { group.add(item(it, null)) }
                }
            } else {
                for ((kind, list) in all.groupBy { it.kind }) {
                    group.addSeparator(KIND_TITLES[kind] ?: kind)
                    list.sortedBy { it.label }.forEach { group.add(item(it, null)) }
                }
            }
            return group
        }

        override fun shouldShowDisabledActions() = true

        /** An entry; one whose flow goes through the caret's method is marked, and keeps the mark when picked. */
        private fun item(entry: FlowEntry, flow: String?, text: String = "${entry.label}  ·  ${entry.owner}", icon: Icon = icon(entry.kind)): AnAction {
            val through = focus != null && reaching.any { it.first === entry }
            return object : DumbAwareAction(if (through) "$text  ●" else text, "${entry.label}  ·  ${entry.owner}" + if (through) "  ·  goes through ${focus?.label}" else "", icon) {
                override fun actionPerformed(e: AnActionEvent) {
                    if (!through) return show(entry, flow)
                    current = entry
                    currentFlow = flow
                    trace()
                }
            }
        }

        private fun dot(f: BusinessFlows.Flow): Icon =
            ColorIcon(JBUI.scale(10), f.color?.let { runCatching { ColorUtil.fromHex(it) }.getOrNull() } ?: java.awt.Color.GRAY)

        private fun disabled(text: String, icon: Icon? = null, description: String? = null) = object : DumbAwareAction(text, description, icon) {
            override fun actionPerformed(e: AnActionEvent) {}
            override fun getActionUpdateThread() = ActionUpdateThread.BGT
            override fun update(e: AnActionEvent) {
                e.presentation.isEnabled = false
            }
        }
    }

    /**
     * Traces the previous ([d] -1) or next flow of the diagram, in the list's order, wrapping around, as on the map;
     * flows not found in the code are skipped. From no flow of the diagram, Next starts at the first, Previous at the last.
     */
    private inner class StepFlowAction(private val d: Int) : DumbAwareAction(
        if (d > 0) "Next Flow" else "Previous Flow", if (d > 0) "Trace the next flow of the diagram" else "Trace the previous flow of the diagram",
        if (d > 0) AllIcons.Actions.Forward else AllIcons.Actions.Back,
    ) {
        private val traceable get() = flows.filter { it.entries.isNotEmpty() }

        override fun getActionUpdateThread() = ActionUpdateThread.EDT
        override fun update(e: AnActionEvent) {
            val list = traceable
            val k = list.indexOfFirst { it.label == currentFlow }
            e.presentation.isEnabled = list.size > 1 || (list.size == 1 && k < 0)
            if (e.presentation.isEnabled) {
                e.presentation.description = "${templatePresentation.description}: ${list[next(list, k)].label}"
            }
        }

        override fun actionPerformed(e: AnActionEvent) {
            val list = traceable
            if (list.isEmpty()) return
            val f = list[next(list, list.indexOfFirst { it.label == currentFlow })]
            show(f.entries[0], f.label)
        }

        private fun next(list: List<BusinessFlows.Flow>, k: Int) = ((if (k < 0) (if (d > 0) -1 else 0) else k) + d + list.size) % list.size
    }

    /** The list by the business flows of the diagram, or by the kind of entry (endpoints, listeners, timers). */
    private inner class GroupByFlowAction : DumbAwareToggleAction(
        "Group by Business Flow", "List the flows of the diagram with the entry points they start from; off: endpoints, listeners and timers", AllIcons.Actions.GroupBy,
    ) {
        override fun getActionUpdateThread() = ActionUpdateThread.EDT
        override fun update(e: AnActionEvent) {
            super.update(e)
            e.presentation.isEnabled = flows.isNotEmpty()
            if (flows.isEmpty()) e.presentation.description = "The diagram of this project has no flows yet"
        }

        override fun isSelected(e: AnActionEvent) = byFlow && flows.isNotEmpty()
        override fun setSelected(e: AnActionEvent, state: Boolean) {
            byFlow = state
        }
    }

    /** Traces from the method under the caret in the editor. */
    private inner class TraceCaretAction : DumbAwareAction("Trace from Caret", "Trace the flow from the method under the caret in the editor", AllIcons.Actions.Execute) {
        init {
            templatePresentation.putClientProperty(ActionUtil.SHOW_TEXT_IN_TOOLBAR, true)
        }

        override fun getActionUpdateThread() = ActionUpdateThread.EDT

        override fun update(e: AnActionEvent) {
            e.presentation.isEnabled = project.getService(FileEditorManager::class.java).selectedTextEditor != null
        }

        override fun actionPerformed(e: AnActionEvent) {
            val editor = project.getService(FileEditorManager::class.java).selectedTextEditor ?: return
            val offset = editor.caretModel.offset
            traceAt(project, editor.document, offset) { entry -> showCaret(entry) }
        }
    }

    private inner class RefreshAction : DumbAwareAction("Rebuild", "Trace the flow again", AllIcons.Actions.Refresh) {
        override fun getActionUpdateThread() = ActionUpdateThread.EDT
        override fun update(e: AnActionEvent) {
            e.presentation.isEnabled = current != null && !tracing
        }

        override fun actionPerformed(e: AnActionEvent) {
            trace()
            loadEntries()
        }
    }

    /**
     * Saves the traces of every business flow of the diagrams next to them (`<service>.traces.json`), for the site; made
     * by hand before a merge request, with the diagram.
     */
    private inner class SaveTracesAction : DumbAwareAction(
        "Save Flow Traces for the Site", "Trace every flow of the diagram and save the traces next to it (<service>.traces.json), to commit with the diagram",
        AllIcons.Actions.MenuSaveall,
    ) {
        private var saving = false

        override fun getActionUpdateThread() = ActionUpdateThread.EDT
        override fun update(e: AnActionEvent) {
            e.presentation.isEnabled = flows.isNotEmpty() && !saving
            if (flows.isEmpty()) e.presentation.description = "The diagram of this project has no flows yet"
        }

        override fun actionPerformed(e: AnActionEvent) {
            saving = true
            ReadAction.nonBlocking<List<PublishedTraces.File>> {
                guarded {
                    val all = FlowTracer.EP.extensionList.flatMap { it.entries(project) }
                    PublishedTraces.build(project, BusinessFlows.match(project, all))
                }.getOrDefault(emptyList())
            }
                .inSmartMode(project)
                .expireWith(parent)
                .finishOnUiThread(ModalityState.defaultModalityState()) { files ->
                    saving = false
                    val written = files.filter { it.traced.isNotEmpty() }
                    WriteCommandAction.runWriteCommandAction(project, "Save Flow Traces", null, {
                        for (f in written) {
                            val file = f.dir.findChild(f.name) ?: f.dir.createChildData(this, f.name)
                            VfsUtil.saveText(file, f.text)
                        }
                    })
                    val text = if (written.isEmpty()) "No flow of the diagram was found in the code." else written.joinToString("<br>") { f ->
                        "${f.name}: ${f.traced.size} flows" + if (f.missing.isEmpty()) "" else "; not found in the code: ${f.missing.joinToString(", ")}"
                    }
                    NotificationGroupManager.getInstance().getNotificationGroup("Service Visualizer")
                        .createNotification("Flow traces saved", text, if (written.isEmpty()) NotificationType.WARNING else NotificationType.INFORMATION)
                        .notify(project)
                }
                .submit(AppExecutorUtil.getAppExecutorService())
        }
    }

    companion object {
        const val TAB = "Flow Trace"
        private const val REBUILD_DELAY_MS = 800
        private const val ENTRIES_EVERY_MS = 5_000L
        private val CODE_LANGUAGES = setOf("JAVA", "kotlin")

        /**
         * Runs [block]; an error of the tracer (not a cancellation, which goes on up) is logged and returned, so the panel
         * never waits for a result that does not come.
         */
        internal fun <T> guarded(block: () -> T): Result<T> = try {
            Result.success(block())
        } catch (e: ProcessCanceledException) {
            throw e
        } catch (e: Exception) {
            LOG.warn("Flow Trace failed", e)
            Result.failure(e)
        }
        private val LOG = logger<FlowTracePanel>()
        /** Shown when the traced method no longer exists. */
        private const val GONE = """{"gone":true}"""
        private const val BY_FLOW_KEY = "app.osmosoft.service-visualizer.flowTrace.byFlow"
        /** Which entry a method's whole flow is shown from first, after those that start a business flow. */
        private val ENTRY_ORDER = listOf("http", "lambda", "jms", "timer", "handler", "method")
        private val KIND_TITLES = mapOf("http" to "HTTP endpoints", "lambda" to "Lambda functions", "jms" to "JMS listeners", "timer" to "Timers", "handler" to "Handlers", "method" to "Methods")

        fun icon(kind: String) = when (kind) {
            "http" -> AllIcons.Nodes.Controller
            "jms" -> AllIcons.Nodes.Interface
            "timer" -> AllIcons.Actions.StartDebugger
            "handler" -> AllIcons.Nodes.Lambda
            "lambda" -> AllIcons.Nodes.Function
            else -> AllIcons.Nodes.Method
        }

        val supported get() = FlowTracer.EP.extensionList.isNotEmpty()

        /** Finds the flow entry for [offset] of [document] in the background, then hands it to [then] on the EDT. */
        fun traceAt(project: Project, document: com.intellij.openapi.editor.Document, offset: Int, then: (FlowEntry) -> Unit): CancellablePromise<FlowEntry?> =
            ReadAction.nonBlocking<FlowEntry?> {
                val file = PsiDocumentManager.getInstance(project).getPsiFile(document) ?: return@nonBlocking null
                // The caret's offset is in the text as typed: the code is read once it is committed (withDocumentsCommitted).
                val element: PsiElement = file.findElementAt(offset) ?: return@nonBlocking null
                guarded { FlowTracer.EP.extensionList.firstNotNullOfOrNull { it.entryAt(element) } }.getOrNull()
            }
                .withDocumentsCommitted(project)
                .inSmartMode(project)
                .finishOnUiThread(ModalityState.nonModal()) { entry ->
                    if (entry != null) then(entry)
                    else ToolWindowManager.getInstance(project).notifyByBalloon(
                        Navigation.DIAGRAM_TOOL_WINDOW, com.intellij.openapi.ui.MessageType.INFO,
                        "Put the caret inside a method of the project's Java or Kotlin code to trace its flow",
                    )
                }
                .submit(AppExecutorUtil.getAppExecutorService())

        /** Opens the Flow Trace tab and traces [entry] in it. */
        fun open(project: Project, entry: FlowEntry) {
            val window = ToolWindowManager.getInstance(project).getToolWindow(Navigation.DIAGRAM_TOOL_WINDOW) ?: return
            window.activate {
                val content = window.contentManager.findContent(TAB) ?: return@activate
                window.contentManager.setSelectedContent(content)
                (content.component as? FlowTracePanel)?.showCaret(entry)
            }
        }
    }
}

/** Editor and project view action: trace the flow from the method under the caret. */
class TraceFlowAction : DumbAwareAction() {
    override fun getActionUpdateThread() = ActionUpdateThread.BGT

    override fun update(e: AnActionEvent) {
        val editor = e.getData(CommonDataKeys.EDITOR)
        e.presentation.isEnabledAndVisible = e.project != null && editor != null && FlowTracePanel.supported &&
            e.getData(CommonDataKeys.PSI_FILE)?.language?.id in setOf("JAVA", "kotlin")
    }

    override fun actionPerformed(e: AnActionEvent) {
        val project = e.project ?: return
        val editor = e.getData(CommonDataKeys.EDITOR) ?: return
        FlowTracePanel.traceAt(project, editor.document, editor.caretModel.offset) { FlowTracePanel.open(project, it) }
    }
}
