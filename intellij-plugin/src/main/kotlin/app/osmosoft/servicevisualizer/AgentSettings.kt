package app.osmosoft.servicevisualizer

import com.intellij.openapi.application.ApplicationManager
import com.intellij.openapi.components.BaseState
import com.intellij.openapi.components.SimplePersistentStateComponent
import com.intellij.openapi.components.State
import com.intellij.openapi.components.Storage
import com.intellij.openapi.components.service
import com.intellij.openapi.components.serviceIfCreated
import com.intellij.openapi.project.ProjectManager
import java.io.File
import com.intellij.openapi.options.BoundConfigurable
import com.intellij.openapi.fileChooser.FileChooserDescriptorFactory
import com.intellij.ui.dsl.listCellRenderer.textListCellRenderer
import com.intellij.ui.components.JBTextField
import com.intellij.ui.dsl.builder.Align
import com.intellij.ui.dsl.builder.AlignX
import com.intellij.ui.dsl.builder.bindItem
import com.intellij.ui.dsl.builder.bindSelected
import com.intellij.ui.dsl.builder.Cell
import com.intellij.ui.dsl.builder.bindText
import com.intellij.ui.dsl.builder.panel
import com.intellij.ui.dsl.builder.rows
import com.intellij.util.messages.Topic
import javax.swing.JEditorPane

/** How the viewer orders the flows; [id] is the viewer's `sort` value. */
enum class FlowSort(val id: String, val title: String) {
    NAME("name", "Alphabetical (A–Z)"),
    SIZE("size", "Largest first (most steps)"),
    MODEL("model", "As in the .c4 file"),
}

/** Tells the open diagrams that the flow order changed. */
fun interface FlowSortListener {
    fun changed(sort: FlowSort)

    companion object {
        @Topic.AppLevel
        val TOPIC = Topic(FlowSortListener::class.java)
    }
}

/** Where dots run along the links of the map and the trace; [id] is the viewer's `dots` value. */
enum class LinkMotion(val id: String, val title: String) {
    PICKED("picked", "On what is picked or hovered"),
    ALL("all", "On every link while nothing is picked"),
    OFF("off", "Off"),
}

/** Tells the open map and trace that the animation settings changed. */
fun interface MotionListener {
    fun changed()

    companion object {
        @Topic.AppLevel
        val TOPIC = Topic(MotionListener::class.java)
    }
}

/**
 * The agent (which one, whether to ask, its command and extra arguments), the prompts it gets (blank means the default),
 * whether Code Check follows code changes, the viewer's flow order and its animation.
 */
@State(name = "ServiceVisualizerAgent", storages = [Storage("service-visualizer.xml")])
class AgentSettings : SimplePersistentStateComponent<AgentSettings.S>(S()) {
    class S : BaseState() {
        var agent by string()
        var createPrompt by string()
        var updatePrompt by string()
        var ask by property(true)
        var paths by map<String, String>()
        var args by map<String, String>()
        var autoCheck by property(true)
        var flowSort by string()
        var linkMotion by string()
        var fly by property(true)

        /** A change inside one of the maps, which the map properties do not count themselves. */
        fun changed() = incrementModificationCount()
    }

    /** Show the agent dialog before each run; otherwise [agent] runs straight away. */
    var ask: Boolean
        get() = state.ask
        set(value) { state.ask = value }

    /** Run Code Check again when the code changes (it always runs when a diagram changes). */
    var autoCheck: Boolean
        get() = state.autoCheck
        set(value) {
            val on = value && !state.autoCheck
            state.autoCheck = value
            // The code may have changed while it was off.
            if (on) ProjectManager.getInstance().openProjects.forEach { it.serviceIfCreated<CodeCheckService>()?.schedule(0) }
        }

    var flowSort: FlowSort
        get() = FlowSort.entries.firstOrNull { it.id == state.flowSort } ?: FlowSort.NAME
        set(value) {
            if (value == flowSort) return
            state.flowSort = value.id
            ApplicationManager.getApplication().messageBus.syncPublisher(FlowSortListener.TOPIC).changed(value)
        }

    var linkMotion: LinkMotion
        get() = LinkMotion.entries.firstOrNull { it.id == state.linkMotion } ?: LinkMotion.PICKED
        set(value) {
            if (value == linkMotion) return
            state.linkMotion = value.id
            motionChanged()
        }

    /** Zooming to a level or a component of the map flies there smoothly; off: it jumps. */
    var fly: Boolean
        get() = state.fly
        set(value) {
            if (value == fly) return
            state.fly = value
            motionChanged()
        }

    private fun motionChanged() = ApplicationManager.getApplication().messageBus.syncPublisher(MotionListener.TOPIC).changed()

    /** The animation settings in a viewer page's address. */
    val motionQuery get() = "dots=${linkMotion.id}&fly=${if (fly) 1 else 0}"

    /** Hands the animation settings to a viewer page that is already open. */
    val motionJs get() = "window.__svMotion = {dots: '${linkMotion.id}', fly: $fly}; dispatchEvent(new Event('sv-motion'));"

    /** The agent's command when it is not on the PATH; blank: look it up. */
    fun path(cli: Agent.Cli): String = state.paths[cli.name].orEmpty()

    fun setPath(cli: Agent.Cli, value: String) = put(state.paths, cli, value)

    /** Arguments added to the agent's command line, e.g. a model or permission flag. */
    fun args(cli: Agent.Cli): String = state.args[cli.name].orEmpty()

    fun setArgs(cli: Agent.Cli, value: String) = put(state.args, cli, value)

    private fun put(map: MutableMap<String, String>, cli: Agent.Cli, value: String) {
        val v = value.trim()
        if (v == map[cli.name].orEmpty()) return
        if (v.isEmpty()) map.remove(cli.name) else map[cli.name] = v
        state.changed()
    }

    var agent: String?
        get() = state.agent
        set(value) { state.agent = value }

    var createPrompt: String
        get() = state.createPrompt?.takeIf { it.isNotBlank() } ?: DEFAULT_CREATE
        set(value) { state.createPrompt = value.takeIf { it.isNotBlank() && it.trim() != DEFAULT_CREATE } }

    var updatePrompt: String
        get() = state.updatePrompt?.takeIf { it.isNotBlank() } ?: DEFAULT_UPDATE
        set(value) { state.updatePrompt = value.takeIf { it.isNotBlank() && it.trim() != DEFAULT_UPDATE } }

    companion object {
        fun get(): AgentSettings = service()

        val DEFAULT_CREATE = """
            Create the architecture diagram of the service in this repo ({repo}) with the service-diagram skill,
            then validate it with the service-diagram-check skill and fix what it reports.

            Only edit the diagram files; do not change the service's code. Do not commit.
        """.trimIndent()

        val DEFAULT_UPDATE = """
            Update the architecture diagram of {service} (docs/architecture/*.c4 in this repo) so it matches the code:
            use the service-diagram-update skill, then validate with the service-diagram-check skill and fix what it reports.

            {findings}

            Only edit the diagram files; do not change the service's code. Do not commit.
        """.trimIndent()
    }
}

/** Settings | Tools | Service Visualizer: the agent, its prompts, the diagram skills, Code Check and the viewer. */
class AgentConfigurable : BoundConfigurable("Service Visualizer") {
    private fun notExecutable(path: String) = path.isNotBlank() && File(path.trim()).let { !it.isFile || !it.canExecute() }

    private val NOT_EXECUTABLE = "Not an executable file; leave it blank to find the command on the PATH"

    override fun createPanel() = panel {
        val settings = AgentSettings.get()
        group("Diagram Agent") {
            row("Agent:") {
                comboBox(Agent.Cli.entries, textListCellRenderer { it?.title })
                    .bindItem({ Agent.Cli.entries.firstOrNull { it.name == settings.agent } ?: Agent.Cli.entries.first() }, { settings.agent = it?.name })
            }
            row { checkBox("Ask which agent before each run").bindSelected(settings::ask) }
            row {
                comment("Leave a command blank to find it on the PATH and in the usual places (Homebrew, <code>~/.local/bin</code>, nvm, Volta, asdf). Extra arguments go after the plugin's own, e.g. <code>--model …</code>.")
            }
            for (cli in Agent.Cli.entries) {
                row("${cli.title}:") {
                    textFieldWithBrowseButton(FileChooserDescriptorFactory.createSingleFileNoJarsDescriptor().withTitle("${cli.title} Command"))
                        .bindText({ settings.path(cli) }, { settings.setPath(cli, it) })
                        .validationOnInput { if (notExecutable(it.text)) error(NOT_EXECUTABLE) else null }
                        .validationOnApply { if (notExecutable(it.text)) error(NOT_EXECUTABLE) else null }
                        .align(AlignX.FILL)
                        .applyToComponent { (textField as? JBTextField)?.emptyText?.text = Converter.findExecutable(cli.exe) ?: "${cli.exe}: not found" }
                }
                row("") {
                    textField().bindText({ settings.args(cli) }, { settings.setArgs(cli, it) }).align(AlignX.FILL)
                        .applyToComponent { emptyText.text = "Extra arguments" }
                }
            }
        }
        group("Diagram Agent Prompts") {
            row {
                comment("<code>{repo}</code> is the repo's folder name, <code>{service}</code> the diagram's service, <code>{findings}</code> the Code Check findings (empty when there are none). Clear a prompt to get the default back.")
            }
            row("New diagram:") {}
            row { textArea().bindText(settings::createPrompt).rows(6).align(Align.FILL) }
            row("Update a diagram:") {}
            row { textArea().bindText(settings::updatePrompt).rows(8).align(Align.FILL) }
        }
        group("Diagram Skills") {
            row {
                comment("The service-diagram skills the agent follows. Install puts the ones that come with this plugin into <code>~/.service-visualizer</code> and links them into the skills folder of each agent you have (<code>~/.claude</code>, <code>~/.copilot</code>, <code>~/.codex</code>, <code>~/.junie</code>); they are updated with the plugin. Your own copies (e.g. links into a service-visualizer checkout) are kept.")
            }
            lateinit var status: Cell<JEditorPane>
            row { status = text(skillsStatus()) }
            row {
                button("Install Skills") {
                    Agent.installSkills(null)
                    status.component.text = skillsStatus()
                }
            }
        }
        group("Diagram Viewer") {
            row("Sort flows:") {
                comboBox(FlowSort.entries, textListCellRenderer { it?.title })
                    .bindItem({ settings.flowSort }, { settings.flowSort = it ?: FlowSort.NAME })
                    .comment("Unused flows go last, except in .c4 file order. Applies to the flow list and the number keys.")
            }
        }
        group("Animation") {
            row("Moving dots on links:") {
                comboBox(LinkMotion.entries, textListCellRenderer { it?.title })
                    .bindItem({ settings.linkMotion }, { settings.linkMotion = it ?: LinkMotion.PICKED })
                    .comment("On the service map and in Flow Trace; queues' moving dashes follow it. Every link moving costs more CPU on a large map.")
            }
            row {
                checkBox("Fly smoothly when zooming to a level or a component").bindSelected(settings::fly)
            }
        }
        group("Code Check") {
            row {
                checkBox("Check again when the code changes")
                    .bindSelected(settings::autoCheck)
                    .comment("Code Check always runs when a diagram changes, and on <i>Check Again</i>. Turn this off if it slows a large project down.")
            }
        }
    }
}

private fun skillsStatus(): String = Agent.Cli.entries.filter { it.home in SkillKit.agentHomes() }.ifEmpty { return "No agent found (claude, copilot, codex or junie)" }.joinToString("<br>") { cli ->
    val sources = SkillKit.SKILLS.map { SkillKit.source(cli.home, it) }.distinct()
    val text = when {
        sources == listOf(SkillKit.Source.KIT) -> "installed from the plugin"
        SkillKit.Source.MISSING !in sources -> "installed (your own copy)"
        sources == listOf(SkillKit.Source.MISSING) -> "not installed"
        else -> "partly installed"
    }
    "${cli.title}: $text"
}
