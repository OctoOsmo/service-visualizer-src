package app.osmosoft.servicevisualizer

import com.google.gson.JsonObject
import com.google.gson.JsonParser
import com.intellij.execution.configurations.GeneralCommandLine
import com.intellij.execution.process.KillableProcessHandler
import com.intellij.execution.process.ProcessEvent
import com.intellij.execution.process.ProcessListener
import com.intellij.ide.ActivityTracker
import com.intellij.notification.NotificationAction
import com.intellij.notification.NotificationGroupManager
import com.intellij.notification.NotificationType
import com.intellij.openapi.application.PathManager
import com.intellij.openapi.application.ApplicationManager
import com.intellij.openapi.util.Computable
import com.intellij.openapi.components.service
import com.intellij.openapi.diagnostic.logger
import com.intellij.openapi.fileEditor.OpenFileDescriptor
import com.intellij.openapi.options.ShowSettingsUtil
import com.intellij.openapi.progress.ProgressIndicator
import com.intellij.openapi.progress.ProgressManager
import com.intellij.openapi.progress.Task
import com.intellij.openapi.project.Project
import com.intellij.openapi.project.guessProjectDir
import com.intellij.openapi.ui.ComboBox
import com.intellij.openapi.ui.DialogWrapper
import com.intellij.openapi.ui.Messages
import com.intellij.openapi.util.Key
import com.intellij.openapi.vfs.LocalFileSystem
import com.intellij.openapi.vfs.VfsUtil
import com.intellij.openapi.vfs.VfsUtilCore
import com.intellij.openapi.vfs.VirtualFile
import com.intellij.ui.components.JBCheckBox
import com.intellij.ui.components.JBLabel
import com.intellij.util.execution.ParametersListUtil
import com.intellij.util.ui.JBUI
import java.awt.BorderLayout
import java.awt.event.ActionEvent
import java.io.File
import java.io.Writer
import java.nio.charset.StandardCharsets
import java.nio.file.Files
import java.nio.file.Path
import java.util.concurrent.ConcurrentHashMap
import javax.swing.AbstractAction
import javax.swing.Action
import javax.swing.JComponent
import javax.swing.JPanel

/**
 * Hands the diagram to an AI coding agent (Claude Code, Copilot CLI, Codex or Junie): it creates the diagram, or updates it from the
 * code and the Code Check findings, with the service-diagram skills. The agent runs in the background with a progress bar;
 * it edits the `.c4` files in the repo and the tool window redraws as it goes. Its output goes to a log file for debugging.
 */
object Agent {
    enum class Cli(val title: String, val exe: String, val home: String) {
        CLAUDE("Claude Code", "claude", ".claude"),
        COPILOT("Copilot CLI", "copilot", ".copilot"),
        CODEX("Codex", "codex", ".codex"),
        JUNIE("Junie", "junie", ".junie");

        fun command(path: String, text: String): GeneralCommandLine {
            // A Windows .cmd shim goes through cmd.exe, which cuts an argument at a line break.
            val prompt = if (path.endsWith(".cmd", true) || path.endsWith(".bat", true)) text.replace(Regex("\\s*\\n\\s*"), " ") else text
            // Runs without anyone to approve: the skills and the visualizer folder they use are outside the repo.
            val dirs = extraDirs().flatMap { listOf("--add-dir", it.toString()) }
            val extra = ParametersListUtil.parse(AgentSettings.get().args(this))
            return when (this) {
                // Events as they happen (plain -p prints only the final answer): the progress lines come through.
                CLAUDE -> GeneralCommandLine(path, "-p", prompt, "--permission-mode", "acceptEdits", "--allowedTools", "Bash", "--output-format", "stream-json", "--verbose")
                    .withParameters(dirs).withParameters(extra)
                COPILOT -> GeneralCommandLine(path, "-p", prompt, "--allow-all-tools", "--no-ask-user").withParameters(dirs).withParameters(extra)
                // Writes only in the repo (and the --add-dir folders); the prompt goes last.
                CODEX -> GeneralCommandLine(path, "exec", "--sandbox", "workspace-write", "--skip-git-repo-check").withParameters(dirs).withParameters(extra).withParameters(prompt)
                // No --add-dir; it is told where the skills are.
                JUNIE -> GeneralCommandLine(path, "--skip-update-check")
                    .withParameters(if (Files.isDirectory(skillsDir())) listOf("--skill-location", skillsDir().toString()) else emptyList())
                    .withParameters(extra)
                    .withParameters("--task", prompt)
            }
        }

        /** The command from the settings, or the one found on the PATH. */
        fun executable(): String? = AgentSettings.get().path(this).takeIf { it.isNotBlank() }?.let { p -> p.takeIf { File(it).let { f -> f.isFile && f.canExecute() } } }
            ?: Converter.findExecutable(exe)

        private fun skillsDir(): Path = Path.of(System.getProperty("user.home"), home, "skills")

        /** The service-diagram skills this agent does not have. */
        fun missingSkills(): List<String> = SKILLS.filter { !Files.isRegularFile(skillsDir().resolve(it).resolve("SKILL.md")) }

        /** The agent's skills folder, the checkout the service-diagram skills link to (`<VIZ>/skill/<name>`) and the plugin's kit. */
        fun extraDirs(): List<Path> {
            val skills = skillsDir()
            if (!Files.isDirectory(skills)) return emptyList()
            val viz = SKILLS.mapNotNull { name ->
                runCatching { skills.resolve(name).toRealPath() }.getOrNull()
                    ?.takeIf { it.parent?.fileName?.toString() == "skill" }?.parent?.parent
            }
            return (listOf(skills) + viz + listOfNotNull(SkillKit.dir().takeIf { Files.isDirectory(it) })).distinct()
        }
    }

    private val SKILLS = SkillKit.SKILLS
    private val LOG = logger<Agent>()

    /** Repos an agent is working in now: one run per repo. */
    private val running = ConcurrentHashMap.newKeySet<String>()

    /** What to give the agent: the repo, the shown service (null: the repo has no diagram yet) and its findings. */
    class Target(val root: VirtualFile, val service: String?, val findings: List<Finding>)

    /** The service's repo, or the project's when no diagram is shown. */
    fun target(project: Project, service: String?): Target? = ApplicationManager.getApplication().runReadAction(Computable {
        val root = service?.let { Navigation.repoRoot(project, it) }
        when {
            root != null -> Target(root, service, project.service<CodeCheckService>().findings(service).filter { it.kind != Finding.Kind.NOT_ANALYSED })
            else -> project.guessProjectDir()?.let { Target(it, null, emptyList()) }
        }
    })

    fun isRunning(project: Project, service: String?): Boolean = running.isNotEmpty() &&
        ApplicationManager.getApplication().runReadAction(Computable { service?.let { Navigation.repoRoot(project, it) } ?: project.guessProjectDir() })?.path in running

    /** The prompt from the template in the settings: `{repo}`, `{service}` and `{findings}` are filled in. */
    fun prompt(t: Target): String {
        val template = if (t.service == null) AgentSettings.get().createPrompt else AgentSettings.get().updatePrompt
        return template.replace("{repo}", t.root.name).replace("{service}", t.service ?: "").replace("{findings}", findings(t)).trim() +
            "\n\n" + PROGRESS_NOTE
    }

    /** Asks the agent for the lines [progress] reads: the IDE shows them as the progress bar. */
    private val PROGRESS_NOTE = """
        While you work, report progress for the IDE's progress bar: when you start and after each step, print a line of its own
        `PROGRESS <n>% <what you are doing now>`, where n is your estimate of how much of the whole task is done (0 to 100, never
        lower than before).
    """.trimIndent()

    private val PROGRESS = Regex("""PROGRESS:?\s+(\d{1,3})\s*%\s*[-:·]?\s*(.*)""")

    /** A progress line from the agent: the share done (0..100) and the step, or null for any other line. */
    fun progress(line: String): Pair<Int, String>? = PROGRESS.find(line.replace("`", "").replace("*", ""))?.let { m ->
        m.groupValues[1].toInt().coerceIn(0, 100) to m.groupValues[2].trim()
    }

    /** One event of Claude Code's stream-json output as readable lines (null: nothing to show); other lines as they are. */
    fun readable(line: String): String? {
        if (!line.startsWith("{")) return line
        val event = runCatching { JsonParser.parseString(line).asJsonObject }.getOrNull() ?: return line
        fun JsonObject.str(key: String) = get(key)?.takeIf { it.isJsonPrimitive }?.asString
        return when (event.str("type")) {
            "assistant" -> event.getAsJsonObject("message")?.getAsJsonArray("content")?.mapNotNull { it as? JsonObject }?.mapNotNull { c ->
                when (c.str("type")) {
                    "text" -> c.str("text")
                    "tool_use" -> {
                        val input = c.getAsJsonObject("input")
                        val what = listOf("description", "command", "file_path", "pattern", "path", "skill").firstNotNullOfOrNull { input?.str(it) }
                        "● ${c.str("name")}" + (what?.let { " ${it.lines().first().take(MAX_LINE)}" } ?: "")
                    }
                    else -> null
                }
            }?.joinToString("\n")?.takeIf { it.isNotBlank() }
            "result" -> event.str("result")?.let { "\n$it" }
            else -> null
        }
    }

    private fun findings(t: Target): String = if (t.findings.isEmpty()) "" else buildString {
        appendLine("The IDE's code analysis found these differences between the code and the diagram; resolve each one")
        appendLine("(add or extend the component, fix the source path, or mention the endpoint), unless the code shows it is not")
        appendLine("worth a place on the diagram:")
        t.findings.groupBy { it.kind }.forEach { (kind, list) ->
            appendLine("${kind.title}:")
            list.forEach { f -> appendLine("- ${f.text} (${f.detail}${f.file?.let { " · " + (VfsUtilCore.getRelativePath(it, t.root) ?: it.path) } ?: ""})") }
        }
    }

    /** Asks which agent, then runs it in the repo in the background. */
    fun start(project: Project, service: String?) {
        val t = target(project, service) ?: return
        if (t.root.path in running) return
        val agents = Cli.entries.mapNotNull { cli -> cli.executable()?.let { cli to it } }
        if (agents.isEmpty()) {
            val open = Messages.showOkCancelDialog(
                project,
                "None of ${Cli.entries.joinToString { it.exe }} is on the PATH. If one is installed elsewhere, set its command in the settings.",
                "Diagram Agent", "Open Settings", "Cancel", Messages.getWarningIcon(),
            )
            if (open == Messages.OK) ShowSettingsUtil.getInstance().showSettingsDialog(project, AgentConfigurable::class.java)
            return
        }
        val settings = AgentSettings.get()
        val (cli, path) = agents.firstOrNull { !settings.ask && it.first.name == settings.agent } ?: run {
            val dialog = AgentDialog(project, t, agents)
            if (!dialog.showAndGet()) return
            dialog.agent ?: return
        }
        settings.agent = cli.name
        val missing = cli.missingSkills()
        if (missing.isNotEmpty()) {
            val answer = Messages.showYesNoCancelDialog(
                project,
                "${cli.title} does not have the ${missing.joinToString()} skill${if (missing.size > 1) "s" else ""} in ~/${cli.home}/skills, " +
                    "so it will not follow the diagram conventions.\n\nInstall the skills that come with this plugin? " +
                    "They go to ~/.service-visualizer and are linked into the skills folder of each agent you have.",
                "Diagram Agent", "Install", "Run Anyway", "Cancel", Messages.getWarningIcon(),
            )
            if (answer == Messages.CANCEL) return
            if (answer == Messages.YES && !installSkills(project)) return
        }
        run(project, t, cli, path)
    }

    /** Installs the plugin's skills with a progress dialog; false (after telling why) when it fails. */
    fun installSkills(project: Project?): Boolean {
        val result = runCatching {
            ProgressManager.getInstance().runProcessWithProgressSynchronously<SkillKit.Result, Exception>(
                { SkillKit.install() }, "Installing Diagram Skills", false, project,
            )
        }
        result.exceptionOrNull()?.let {
            LOG.warn("Cannot install the diagram skills", it)
            Messages.showErrorDialog(project, "Cannot install the diagram skills: ${it.message}", "Diagram Agent")
            return false
        }
        val kept = result.getOrThrow().kept
        if (kept.isNotEmpty()) {
            NotificationGroupManager.getInstance().getNotificationGroup(NOTIFICATIONS)
                .createNotification(
                    "Diagram skills installed",
                    "Kept your own copies: ${kept.joinToString { it.toString().replace(SkillKit.home().toString(), "~") }}",
                    NotificationType.INFORMATION,
                )
                .notify(project)
        }
        return true
    }

    private fun run(project: Project, t: Target, cli: Cli, path: String) {
        val what = t.service?.let { "Updating the diagram of $it" } ?: "Creating the diagram of ${t.root.name}"
        val prompt = prompt(t)
        val cmd = cli.command(path, prompt)
            .withParentEnvironmentType(GeneralCommandLine.ParentEnvironmentType.CONSOLE)
            .withCharset(StandardCharsets.UTF_8)
            .withWorkDirectory(t.root.path)
        val log = logFile(t)
        running += t.root.path
        ActivityTracker.getInstance().inc()
        object : Task.Backgroundable(project, "$what with ${cli.title}", true) {
            var exit: Int? = null

            override fun run(indicator: ProgressIndicator) {
                indicator.isIndeterminate = true
                val title = "$what with ${cli.title}"
                indicator.text = "$title…"
                val started = System.currentTimeMillis()
                // Skills installed from the plugin follow its updates.
                SkillKit.refresh()
                Files.createDirectories(log.parent)
                Files.newBufferedWriter(log, StandardCharsets.UTF_8).use { out ->
                    out.write("$ ${cmd.commandLineString}\n\n")
                    val handler = KillableProcessHandler(cmd)
                    val output = Output(out, indicator)
                    handler.addProcessListener(output)
                    handler.startNotify()
                    while (!handler.waitFor(POLL_MS)) {
                        indicator.text = "$title… " + listOfNotNull(output.done?.let { "$it%" }, elapsed(System.currentTimeMillis() - started)).joinToString(" · ")
                        if (indicator.isCanceled) {
                            // A soft stop first (the CLI tidies up), then a hard one if it ignores it.
                            handler.destroyProcess()
                            if (!handler.waitFor(STOP_MS)) handler.killProcess()
                            handler.waitFor(STOP_MS)
                        }
                    }
                    exit = handler.exitCode
                    out.write("\n[exit ${exit}]\n")
                }
            }

            override fun onFinished() {
                running -= t.root.path
                ActivityTracker.getInstance().inc()
                VfsUtil.markDirtyAndRefresh(true, true, true, t.root.findFileByRelativePath(ModelDirs.PATH) ?: t.root)
                project.service<DiagramService>().refresh(0)
            }

            override fun onSuccess() = when (exit) {
                0 -> notify(project, NotificationType.INFORMATION, "${cli.title} has finished", "Review the diagram changes before committing.", log)
                else -> notify(project, NotificationType.ERROR, "${cli.title} failed", "Exit code $exit.", log)
            }

            override fun onCancel() = notify(project, NotificationType.WARNING, "${cli.title} stopped", "The diagram may be half updated.", log)

            override fun onThrowable(error: Throwable) {
                LOG.warn("Agent failed", error)
                notify(project, NotificationType.ERROR, "${cli.title} did not start", error.message ?: error.toString(), log)
            }
        }.queue()
    }

    private fun elapsed(ms: Long): String = (ms / 1000).let { if (it < 60) "$it s" else "${it / 60} min" }

    /**
     * Writes the agent's output to the log and shows its latest line under the progress bar; its PROGRESS lines fill the bar.
     * The output comes in chunks, so it is taken line by line.
     */
    private class Output(private val out: Writer, private val indicator: ProgressIndicator) : ProcessListener {
        private val partial = StringBuilder()

        @Volatile var done: Int? = null

        override fun onTextAvailable(event: ProcessEvent, outputType: Key<*>) = synchronized(partial) {
            partial.append(event.text)
            while (true) {
                val end = partial.indexOf("\n").takeIf { it >= 0 } ?: break
                line(partial.substring(0, end).trimEnd('\r'))
                partial.delete(0, end + 1)
            }
        }

        override fun processTerminated(event: ProcessEvent) = synchronized(partial) {
            if (partial.isNotEmpty()) line(partial.toString())
            partial.setLength(0)
        }

        private fun line(raw: String) {
            val text = readable(raw) ?: return
            out.write(text + "\n")
            out.flush()
            if (LOG.isDebugEnabled) LOG.debug("agent: $text")
            for (l in text.lines()) {
                val p = progress(l)
                if (p != null) {
                    if (p.first >= (done ?: 0)) {
                        done = p.first
                        indicator.isIndeterminate = false
                        indicator.fraction = p.first / 100.0
                    }
                    if (p.second.isNotEmpty()) indicator.text2 = p.second.take(MAX_LINE)
                } else if (l.isNotBlank() && done == null) {
                    // Until the agent reports a step, its latest line.
                    indicator.text2 = l.trim().take(MAX_LINE)
                }
            }
        }
    }

    private fun logFile(t: Target): Path =
        Path.of(PathManager.getLogPath(), "service-visualizer", "agent-${(t.service ?: t.root.name).replace(Regex("[^A-Za-z0-9._-]"), "_")}.log")

    private fun notify(project: Project, type: NotificationType, title: String, text: String, log: Path) {
        NotificationGroupManager.getInstance().getNotificationGroup(NOTIFICATIONS)
            .createNotification(title, text, type)
            .addAction(NotificationAction.createSimple("Open Log") {
                LocalFileSystem.getInstance().refreshAndFindFileByNioFile(log)?.let { OpenFileDescriptor(project, it).navigate(true) }
            })
            .notify(project)
    }

    private const val NOTIFICATIONS = "Service Visualizer"
    private const val POLL_MS = 200L
    private const val STOP_MS = 5_000L
    private const val MAX_LINE = 120
}

/** Only the choice of agent; the prompt is in Settings | Tools | Service Visualizer. */
private class AgentDialog(
    private val project: Project,
    private val target: Agent.Target,
    private val agents: List<Pair<Agent.Cli, String>>,
) : DialogWrapper(project) {
    private val combo = ComboBox(agents.map { it.first.title }.toTypedArray()).apply {
        selectedIndex = agents.indexOfFirst { it.first.name == AgentSettings.get().agent }.coerceAtLeast(0)
    }

    private val always = JBCheckBox("Always run this agent without asking").apply {
        toolTipText = "Change it in Settings | Tools | Service Visualizer"
    }

    val agent get() = agents.getOrNull(combo.selectedIndex)

    override fun doOKAction() {
        if (always.isSelected) AgentSettings.get().ask = false
        super.doOKAction()
    }

    init {
        title = if (target.service == null) "Create Diagram with Agent" else "Update Diagram with Agent"
        setOKButtonText("Run")
        init()
    }

    override fun createCenterPanel(): JComponent = JPanel(BorderLayout(0, JBUI.scale(8))).apply {
        val top = JPanel(BorderLayout(JBUI.scale(8), 0))
        top.add(JBLabel("Agent:"), BorderLayout.WEST)
        top.add(combo, BorderLayout.CENTER)
        add(top, BorderLayout.NORTH)
        val what = target.service?.let { "updates the diagram of $it from the code" + if (target.findings.isEmpty()) "" else " and the ${target.findings.size} Code Check findings" }
            ?: "creates the diagram of ${target.root.name}"
        add(
            JBLabel("<html>The agent $what. It works in ${target.root.path} without asking for approval;<br>review its changes before committing.</html>")
                .apply { foreground = JBUI.CurrentTheme.ContextHelp.FOREGROUND },
            BorderLayout.CENTER,
        )
        add(always, BorderLayout.SOUTH)
    }

    override fun createLeftSideActions(): Array<Action> = arrayOf(object : AbstractAction("Prompt…") {
        override fun actionPerformed(e: ActionEvent) = ShowSettingsUtil.getInstance().showSettingsDialog(project, AgentConfigurable::class.java)
    })

    override fun getPreferredFocusedComponent() = combo
}
