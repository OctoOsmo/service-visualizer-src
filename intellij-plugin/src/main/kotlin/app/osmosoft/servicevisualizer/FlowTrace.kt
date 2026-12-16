package app.osmosoft.servicevisualizer

import com.intellij.openapi.extensions.ExtensionPointName
import com.intellij.openapi.project.Project
import com.intellij.openapi.vfs.VirtualFile
import com.intellij.psi.PsiElement
import com.intellij.psi.SmartPsiElementPointer

/**
 * One flow through the code, class by class, as the IDE's analysis of the code sees it right now: which classes of the
 * project a call from [entry] passes through, in the order the calls run, and where it leaves the service (database,
 * queue, HTTP). Built on demand from the code, unsaved edits included; never stored.
 */
data class Trace(
    val entry: String,
    val nodes: List<Node>,
    val steps: List<Step>,
    /** The trace stopped early: too many steps or too deep. */
    val truncated: Boolean = false,
    /** The method the trace was asked about (the caret's), when the flow was traced from its entry: where it is. */
    val focus: Focus? = null,
) {
    /** [signature] of [node]; [steps] are the calls to it (none when it is called inside its class). */
    data class Focus(val node: String, val signature: String, val steps: List<Int>)

    /**
     * A class of the project ([external] false) or a place outside the service ([external] true; [kind] database, queue
     * or system). [entry] marks where the flow comes in.
     */
    data class Node(
        val id: String,
        val label: String,
        val kind: String,
        val qualified: String? = null,
        val entry: Boolean = false,
        val external: Boolean = false,
        val file: String? = null,
        val offset: Int = 0,
        val methods: List<Method> = emptyList(),
    )

    /** A method of a [Node] the flow runs, with the numbers of the steps that call it. */
    /** [from]: the method of the same class it is called from (no step of its own); [level]: how deep under it. */
    data class Method(val name: String, val signature: String, val file: String?, val offset: Int, val steps: List<Int>, val from: String? = null, val level: Int = 0)

    /**
     * Step [n]: [from] calls [method] of [to] ([type] call, http, jms, sql or async: a message the service sends to itself),
     * at [file]:[offset]. [note] says when it runs: under a condition, on an error, in a loop. [again] points at the step
     * where the same call was already followed.
     */
    data class Step(
        val n: Int,
        val from: String,
        val to: String,
        val method: String,
        val type: String,
        val depth: Int,
        val note: String? = null,
        val again: Int? = null,
        val file: String? = null,
        val offset: Int = 0,
        /** The call answers with a value: the flow comes back along it. */
        val returns: Boolean = false,
    )
}

/**
 * A place a flow can start: an endpoint, a listener, a timer; a handler lambda (`command("start") { … }`) or any method.
 * [files]: where the code it runs is, when that is not [pointer]'s file (a listener wired up in a configuration class).
 */
data class FlowEntry(
    val label: String,
    val kind: String,
    val owner: String,
    val pointer: SmartPsiElementPointer<out PsiElement>,
    val files: List<VirtualFile> = emptyList(),
)

/** Traces flows through the code of some languages (Java and Kotlin). Runs in a read action, in smart mode. */
interface FlowTracer {
    /** Every endpoint, listener and timer of the project's (non-test) code. */
    fun entries(project: Project): List<FlowEntry>

    /** The method [element] is in, as a flow entry; null when it is not in a method this tracer reads. */
    fun entryAt(element: PsiElement): FlowEntry?

    /** The flow from [entry]; [focus], a method on the way, is marked in it ([Trace.focus]). */
    fun trace(project: Project, entry: PsiElement, focus: PsiElement? = null): Trace?

    /** The entries whose flows reach the method [element] is (found up the calls to it); empty when none does. */
    fun entriesReaching(project: Project, element: PsiElement): List<FlowEntry> = emptyList()

    /**
     * Where a flow can start in [files] when the code has no endpoint, listener or timer for it: handler lambdas given to
     * a library (`command("lineup") { … }`, kind "handler") and the methods of the files (kind "method").
     */
    fun startsIn(project: Project, files: List<VirtualFile>): List<FlowEntry> = emptyList()

    companion object {
        val EP = ExtensionPointName<FlowTracer>("app.osmosoft.service-visualizer.flowTracer")
    }
}
