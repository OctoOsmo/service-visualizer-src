package app.osmosoft.servicevisualizer

import com.intellij.openapi.progress.ProgressManager
import org.jetbrains.uast.toUElement
import org.jetbrains.uast.UFile
import com.intellij.psi.PsiModifier
import com.intellij.psi.PsiManager
import com.intellij.psi.PsiFile
import com.intellij.openapi.vfs.VirtualFile
import com.intellij.openapi.project.Project
import com.intellij.openapi.roots.ProjectFileIndex
import com.intellij.psi.PsiAnonymousClass
import com.intellij.psi.PsiAssignmentExpression
import com.intellij.psi.PsiClass
import com.intellij.psi.PsiClassType
import com.intellij.psi.JavaPsiFacade
import com.intellij.psi.search.searches.AnnotatedElementsSearch
import com.intellij.psi.PsiElement
import com.intellij.psi.PsiExpressionStatement
import com.intellij.psi.PsiField
import com.intellij.psi.PsiMethod
import com.intellij.psi.PsiReferenceExpression
import com.intellij.psi.PsiReturnStatement
import com.intellij.psi.PsiTypes
import com.intellij.psi.PsiVariable
import com.intellij.psi.search.searches.ReferencesSearch
import org.jetbrains.uast.UQualifiedReferenceExpression
import org.jetbrains.uast.USimpleNameReferenceExpression
import org.jetbrains.uast.UVariable
import org.jetbrains.uast.UastCallKind
import org.jetbrains.uast.tryResolve
import com.intellij.psi.SmartPointerManager
import com.intellij.psi.impl.light.LightElement
import com.intellij.psi.search.GlobalSearchScope
import com.intellij.psi.search.searches.MethodReferencesSearch
import com.intellij.psi.search.searches.OverridingMethodsSearch
import com.intellij.psi.util.InheritanceUtil
import org.jetbrains.uast.UBinaryExpression
import org.jetbrains.uast.UCallExpression
import org.jetbrains.uast.UCallableReferenceExpression
import org.jetbrains.uast.UCatchClause
import org.jetbrains.uast.UClass
import org.jetbrains.uast.UElement
import org.jetbrains.uast.UExpression
import org.jetbrains.uast.UForExpression
import org.jetbrains.uast.UIfExpression
import org.jetbrains.uast.ULambdaExpression
import org.jetbrains.uast.ULoopExpression
import org.jetbrains.uast.UMethod
import org.jetbrains.uast.UParenthesizedExpression
import org.jetbrains.uast.UPrefixExpression
import org.jetbrains.uast.USwitchClauseExpression
import org.jetbrains.uast.UTryExpression
import org.jetbrains.uast.UastPrefixOperator
import org.jetbrains.uast.getParentOfType
import org.jetbrains.uast.getUastParentOfType
import org.jetbrains.uast.toUElementOfType
import org.jetbrains.uast.visitor.AbstractUastVisitor

/**
 * Flows through Spring services written in Java or Kotlin (or both). From an entry method it follows every call into the
 * project's own code (through interfaces to their implementations in the project), in the order the calls run, and stops
 * at the service's edge: Spring Data repositories and JDBC/JPA/jOOQ (database), JMS templates (queues; a message to a
 * queue the service itself listens to continues in that listener), HTTP clients and Feign/HTTP-exchange interfaces.
 * Library code, getters, setters, generated code and `equals`/`hashCode`/`toString` are left out.
 */
class JvmFlowTracer : FlowTracer {
    override fun entries(project: Project): List<FlowEntry> {
        val pointers = SmartPointerManager.getInstance(project)
        return Jvm.classes(Jvm.sourceFiles(project)).flatMap { cls ->
            val endpoints = Jvm.endpoints(cls)
            // A listener class made in a configuration, once per queue: an entry per queue, not one for the class.
            val wired = if (listener(cls.javaPsi)) wiredAt(project, cls.javaPsi) else emptyList()
            cls.methods.mapNotNull { m ->
                ProgressManager.checkCanceled()
                val src = m.sourcePsi ?: return@mapNotNull null
                if (wired.isNotEmpty() && m.name == "onMessage") return@mapNotNull null
                entryOf(m, endpoints)?.let { (label, kind) -> FlowEntry(label, kind, cls.javaPsi.name.orEmpty(), pointers.createSmartPsiElementPointer(src)) }
            } + wired.mapNotNull { wiringEntry(it) }
        }
    }

    override fun entryAt(element: PsiElement): FlowEntry? {
        // Inside a handler lambda (`command("lineup") { … }`): that handler, not the whole method that registers it.
        var p: PsiElement? = element
        while (p != null && p !is PsiFile) {
            when (val u = p.toUElement()) {
                is UMethod -> break
                is ULambdaExpression -> handler(u)?.let { return it }
                is UCallExpression -> wiringEntry(u)?.let { return it }
                else -> {}
            }
            p = p.parent
        }
        val m = element.getUastParentOfType(UMethod::class.java, false) ?: return null
        val cls = m.javaPsi.containingClass ?: return null
        val src = m.sourcePsi ?: return null
        if (m.uastBody == null || !inProject(m.javaPsi.project, m.javaPsi)) return null
        val endpoints = m.getParentOfType(UClass::class.java)?.let { Jvm.endpoints(it) }.orEmpty()
        val (label, kind) = entryOf(m, endpoints) ?: ("${cls.name}.${m.name}()" to "method")
        return FlowEntry(label, kind, cls.name.orEmpty(), SmartPointerManager.getInstance(src.project).createSmartPsiElementPointer(src))
    }

    override fun trace(project: Project, entry: PsiElement, focus: PsiElement?): Trace? {
        val at = focus?.toUElementOfType<UMethod>()?.javaPsi?.let { key(it) }
        (entry.toUElement() as? UCallExpression)?.let { call ->
            val on = constructs(call)?.let { onMessage(it) } ?: return@let
            return Builder(project, on, wiringEntry(call)?.label ?: on.name, at, bindings(call)).run(on.uastBody)
        }
        (entry.toUElement() as? ULambdaExpression)?.let { lambda ->
            val m = lambda.getParentOfType(UMethod::class.java) ?: return null
            if (m.javaPsi.containingClass == null) return null
            return Builder(project, m, handler(lambda)?.label ?: "${m.name} { … }", at).run(lambda.body)
        }
        val m = entry.toUElementOfType<UMethod>() ?: return null
        if (m.uastBody == null || m.javaPsi.containingClass == null) return null
        return Builder(project, m, entryAt(entry)?.label ?: m.name, at).run(m.uastBody)
    }

    override fun entriesReaching(project: Project, element: PsiElement): List<FlowEntry> {
        val start = element.toUElementOfType<UMethod>()?.javaPsi ?: return emptyList()
        val scope = GlobalSearchScope.projectScope(project)
        val found = LinkedHashMap<PsiElement, FlowEntry>()
        val seen = HashSet<PsiElement>()
        val queue = ArrayDeque(listOf(start))
        // Up the calls, breadth first (the nearest entries first), until each path meets an entry.
        while (queue.isNotEmpty() && seen.size < MAX_CALLERS) {
            val m = queue.removeFirst()
            if (!seen.add(key(m))) continue
            // Calls through an interface or a base class name the method they override.
            val targets = listOf(m) + m.findDeepestSuperMethods().filter { inProject(project, it) }
            for (t in targets) for (ref in MethodReferencesSearch.search(t, scope, true).findAll()) {
                ProgressManager.checkCanceled()
                val e = ref.element
                if (!inProject(project, e)) continue
                var p: PsiElement? = e
                var entry: FlowEntry? = null
                var caller: UMethod? = null
                while (p != null && p !is PsiFile && entry == null && caller == null) {
                    when (val u = p.toUElement()) {
                        is ULambdaExpression -> entry = handler(u)
                        is UCallExpression -> entry = wiringEntry(u)
                        is UMethod -> caller = u
                        else -> {}
                    }
                    p = p.parent
                }
                // The onMessage of a listener made once per queue: the queues whose handler is the class the path came from.
                val wired = caller?.takeIf { entry == null && it.name == "onMessage" }?.javaPsi?.containingClass
                    ?.takeIf { listener(it) }?.let { wiredAt(project, it) }.orEmpty()
                if (wired.isNotEmpty()) {
                    wired.filter { handles(it, m) }.mapNotNull { wiringEntry(it) }.forEach { w -> w.pointer.element?.let { found.putIfAbsent(it, w) } }
                    continue
                }
                if (entry == null && caller != null) entry = entryFor(caller)
                when {
                    entry != null -> entry.pointer.element?.let { found.putIfAbsent(it, entry) }
                    caller != null -> queue += caller.javaPsi
                }
            }
        }
        return found.values.toList()
    }

    /** [m] as a flow entry when it is one: an endpoint, a listener, a timer. */
    private fun entryFor(m: UMethod): FlowEntry? {
        val src = m.sourcePsi ?: return null
        val endpoints = m.getParentOfType(UClass::class.java)?.let { Jvm.endpoints(it) }.orEmpty()
        val (label, kind) = entryOf(m, endpoints) ?: return null
        return FlowEntry(label, kind, m.javaPsi.containingClass?.name.orEmpty(), SmartPointerManager.getInstance(src.project).createSmartPsiElementPointer(src))
    }

    override fun startsIn(project: Project, files: List<VirtualFile>): List<FlowEntry> {
        val psi = PsiManager.getInstance(project)
        val pointers = SmartPointerManager.getInstance(project)
        return files.mapNotNull { psi.findFile(it)?.toUElementOfType<UFile>() }.flatMap { file ->
            val found = ArrayList<FlowEntry>()
            file.accept(object : AbstractUastVisitor() {
                override fun visitLambdaExpression(node: ULambdaExpression): Boolean {
                    handler(node)?.let { found += it }
                    return false
                }

                override fun visitMethod(node: UMethod): Boolean {
                    val m = node.javaPsi
                    val src = node.sourcePsi
                    if (src != null && node.uastBody != null && !m.isConstructor && !m.hasModifierProperty(PsiModifier.PRIVATE) && !trivial(m)) {
                        val cls = m.containingClass
                        found += FlowEntry("${cls?.name}.${m.name}()", "method", cls?.name.orEmpty(), pointers.createSmartPsiElementPointer(src))
                    }
                    return false
                }
            })
            found
        }
    }

    /**
     * A lambda handed to a library that calls it back, `command("lineup") { … }` or `pollAnswer { … }`, as an entry labelled
     * with the call; null for lambdas the code runs itself (`forEach`, `let`, `launch`: the language's and frameworks' own).
     */
    private fun handler(lambda: ULambdaExpression): FlowEntry? {
        val call = lambda.uastParent as? UCallExpression ?: return null
        val target = call.resolve() ?: return null
        val src = lambda.sourcePsi ?: return null
        if (inProject(src.project, target) || Jvm.framework(Jvm.source(target)?.containingFile) || target.containingFile?.let { Jvm.framework(it) } == true) return null
        if (target.containingClass?.qualifiedName.orEmpty().let { q -> Jvm.FRAMEWORKS.any { q.startsWith(it) } }) return null
        if (!inProject(src.project, src)) return null
        val name = call.methodName ?: return null
        val arg = call.valueArguments.firstOrNull { it !is ULambdaExpression }
        val label = when (val v = arg?.evaluate()) {
            is String -> "$name(\"$v\")"
            null -> if (arg == null) name else "$name(${short(arg.sourcePsi?.text)})"
            else -> "$name($v)"
        }
        val owner = lambda.getParentOfType(UMethod::class.java)?.javaPsi?.containingClass?.name.orEmpty()
        return FlowEntry(label, "handler", owner, SmartPointerManager.getInstance(src.project).createSmartPsiElementPointer(src))
    }

    /** A JMS listener class of the project with an `onMessage` of its own. */
    private fun listener(cls: PsiClass) = MESSAGE_LISTENERS.any { InheritanceUtil.isInheritor(cls, it) } && onMessage(cls) != null

    private fun onMessage(cls: PsiClass): UMethod? =
        cls.findMethodsByName("onMessage", false).firstNotNullOfOrNull { m -> m.toUElementOfType<UMethod>()?.takeIf { it.uastBody != null } }

    /**
     * The listener class of the project [call] makes outside that class, `new JsonMessageListener<>(queue, X.class, mapper,
     * handler)` in a configuration: one class, made once per queue with what to do with its messages.
     */
    private fun constructs(call: UCallExpression): PsiClass? {
        if (call.kind != UastCallKind.CONSTRUCTOR_CALL) return null
        val cls = call.classReference?.resolve() as? PsiClass ?: call.resolve()?.containingClass ?: return null
        val src = call.sourcePsi ?: return null
        if (!inProject(src.project, cls) || !inProject(src.project, src) || !listener(cls)) return null
        if (call.getParentOfType(UClass::class.java)?.javaPsi?.qualifiedName == cls.qualifiedName) return null
        return cls
    }

    /** Where the project makes [cls] (see [constructs]). */
    private fun wiredAt(project: Project, cls: PsiClass): List<UCallExpression> =
        ReferencesSearch.search(cls, GlobalSearchScope.projectScope(project)).findAll().mapNotNull { ref ->
            generateSequence(ref.element) { it.parent }.take(4).firstNotNullOfOrNull { (it.toUElement() as? UCallExpression)?.takeIf { c -> constructs(c) == cls } }
        }.distinctBy { it.sourcePsi }
            // In the order of the code: the search finds them in any order.
            .sortedWith(compareBy({ it.sourcePsi?.containingFile?.virtualFile?.path }, { it.sourcePsi?.textOffset }))

    /** The listener made at [call] as an entry: "JMS" and its queue, the handler's code as where it runs. */
    private fun wiringEntry(call: UCallExpression): FlowEntry? {
        val cls = constructs(call) ?: return null
        val src = call.sourcePsi ?: return null
        val queue = call.valueArguments.firstOrNull { it.getExpressionType()?.canonicalText == "java.lang.String" }?.let { destination(it) }
            ?: call.getParentOfType(UMethod::class.java)?.name ?: cls.name
        val files = bindings(call).values.flatMap { handlerFiles(it) }.distinct()
        return FlowEntry("JMS $queue", "jms", cls.name.orEmpty(), SmartPointerManager.getInstance(src.project).createSmartPsiElementPointer(src), files)
    }

    /** A queue's name: the constant, or the property it is read from (`properties.ordersQueue()` → ordersQueue). */
    private fun destination(e: UExpression): String? {
        (e.evaluate() as? String)?.let { return it }
        val init = ((e.tryResolve() as? PsiVariable)?.toUElement() as? UVariable)?.uastInitializer
        return init?.let { (it.evaluate() as? String) ?: callName(it) } ?: callName(e)
    }

    private fun callName(e: UExpression): String? = when (e) {
        is UQualifiedReferenceExpression -> callName(e.selector)
        is UCallExpression -> e.methodName?.let { n -> if (n.length > 3 && n.startsWith("get") && n[3].isUpperCase()) n.substring(3).replaceFirstChar { it.lowercase() } else n }
        is USimpleNameReferenceExpression -> e.identifier
        else -> null
    }

    /**
     * What [call] gives the listener to do with the messages, by the interface the listener calls it through: a lambda, a
     * method reference or an object of a class of the project.
     */
    private fun bindings(call: UCallExpression): Map<String, UExpression> {
        val params = call.resolve()?.parameterList?.parameters ?: return emptyMap()
        val project = call.sourcePsi?.project ?: return emptyMap()
        val found = HashMap<String, UExpression>()
        call.valueArguments.forEachIndexed { i, arg ->
            val type = (params.getOrNull(i)?.type as? PsiClassType)?.resolve()?.takeIf { it.isInterface } ?: return@forEachIndexed
            val given = arg is ULambdaExpression || arg is UCallableReferenceExpression ||
                (arg.getExpressionType() as? PsiClassType)?.resolve()?.let { !it.isInterface && inProject(project, it) } == true
            if (given) type.qualifiedName?.let { found[it] = arg }
        }
        return found
    }

    /** The files of the project's code a handler given to a listener runs. */
    private fun handlerFiles(arg: UExpression): List<VirtualFile> {
        val project = arg.sourcePsi?.project ?: return emptyList()
        val targets = when (arg) {
            is ULambdaExpression -> {
                val calls = ArrayList<PsiElement>()
                arg.body.accept(object : AbstractUastVisitor() {
                    override fun visitCallExpression(node: UCallExpression): Boolean {
                        node.resolve()?.let { calls += it }
                        return false
                    }
                })
                calls
            }
            is UCallableReferenceExpression -> listOfNotNull(arg.resolve())
            else -> listOfNotNull((arg.getExpressionType() as? PsiClassType)?.resolve())
        }
        return targets.filter { inProject(project, it) }.mapNotNull { Jvm.source(it)?.containingFile?.virtualFile }
    }

    /** Whether the listener made at [call] can run [m]: unless [m] is a handler of the listener's, only when it is that one. */
    private fun handles(call: UCallExpression, m: PsiMethod): Boolean {
        val cls = m.containingClass ?: return true
        val mine = bindings(call).filterKeys { InheritanceUtil.isInheritor(cls, it) }
        if (mine.isEmpty()) return true
        return mine.values.any { arg ->
            arg !is ULambdaExpression && arg !is UCallableReferenceExpression &&
                (arg.getExpressionType() as? PsiClassType)?.resolve()?.let { InheritanceUtil.isInheritorOrSelf(it, cls, true) } == true
        }
    }

    /** What makes [m] a place a flow starts, as a label and a kind (http, jms, timer). */
    private fun entryOf(m: UMethod, endpoints: List<Pair<UMethod, Endpoint>>): Pair<String, String>? {
        endpoints.filter { it.first.sourcePsi == m.sourcePsi }.takeIf { it.isNotEmpty() }?.let { es ->
            return es.joinToString(", ") { "${it.second.method} ${it.second.path}" } to "http"
        }
        m.findAnnotation(JMS_LISTENER)?.let { return "JMS ${Jvm.string(it, "destination") ?: m.name}" to "jms" }
        val cls = m.javaPsi.containingClass
        if (Jvm.has(m, SCHEDULED)) return "Timer ${cls?.name}.${m.name}" to "timer"
        if (m.name == "onMessage" && cls?.let { c -> MESSAGE_LISTENERS.any { InheritanceUtil.isInheritor(c, it) } } == true) {
            return "JMS ${cls.name}" to "jms"
        }
        // An AWS Lambda function: its handler, named with what triggers it (the event type it takes).
        if (m.name == "handleRequest" && m.uastBody != null && cls?.let { c -> LAMBDA_HANDLERS.any { InheritanceUtil.isInheritor(c, it) } } == true) {
            val event = m.javaPsi.parameterList.parameters.firstOrNull()?.type?.presentableText?.substringBefore('<').orEmpty()
            return "Lambda ${cls.name}" + (LAMBDA_EVENTS[event]?.let { " · $it" } ?: "") to "lambda"
        }
        return null
    }

    /** [focus]: the method (by [key]) to mark where it is in the flow. */
    /** [bindings]: the handlers a listener was made with, by the interface it calls them through (see [bindings]). */
    private class Builder(
        val project: Project, val root: UMethod, val entryLabel: String, val focus: PsiElement? = null,
        val bindings: Map<String, UExpression> = emptyMap(),
    ) {
        val nodes = LinkedHashMap<String, NodeAcc>()
        val steps = ArrayList<Trace.Step>()
        /**
         * Methods already walked (by [key]), whether called by a step or inside their class: the step that first called
         * them, or for one walked inside its class the first step its body made; 0 when there is none (the entry, or a
         * method that made no step). A method is walked once: called again, it is a step "as in step N", or nothing.
         */
        val followed = HashMap<PsiElement, Int>()
        /** Overrides found for a method (by [key]) and the receiver's class: the same call is often made many times. */
        private val overrides = HashMap<Pair<PsiElement, PsiClass?>, List<PsiMethod>>()
        val stack = HashSet<PsiElement>()
        var truncated = false
        val listeners: Map<String, List<UMethod>> by lazy { jmsListeners(project) }
        private var lastCaller: PsiElement? = null
        private var focusAt: Trace.Focus? = null

        /** Notes where [focus] is: in [node], called by step [n] (null: inside its own class). */
        fun mark(node: NodeAcc, m: PsiMethod, n: Int?) {
            if (focus == null || key(m) != focus) return
            val f = focusAt ?: Trace.Focus(node.id, signature(m), emptyList())
            focusAt = f.copy(steps = f.steps + listOfNotNull(n))
        }

        /** Traces [body]: the root method's, or a handler lambda's inside it. */
        fun run(body: UExpression?): Trace {
            val node = classNode(root.javaPsi.containingClass!!, entry = true)
            node.method(root.javaPsi, null)
            followed[key(root.javaPsi)] = 0
            mark(node, root.javaPsi, null)
            walk(root, node.id, 0, body)
            return Trace(entryLabel, nodes.values.map { it.build() }, steps, truncated, focusAt)
        }

        fun walk(method: UMethod, owner: String, depth: Int, from: UExpression? = method.uastBody) {
            if (depth >= MAX_DEPTH) {
                truncated = true
                return
            }
            val body = from ?: return
            val k = key(method.javaPsi)
            stack += k
            body.accept(object : AbstractUastVisitor() {
                // Anonymous, local and object-expression classes run later, if at all; lambdas are walked as part of the method.
                override fun visitClass(node: UClass) = true

                // After the children: arguments and the receiver run before the call itself.
                override fun afterVisitCallExpression(node: UCallExpression) {
                    val target = node.resolve() ?: return
                    call(target, (node.receiverType as? PsiClassType)?.resolve(), node, method, owner, depth, node.valueArguments.firstOrNull())
                }

                override fun afterVisitCallableReferenceExpression(node: UCallableReferenceExpression) {
                    val target = node.resolve() as? PsiMethod ?: return
                    call(target, (node.qualifierType as? PsiClassType)?.resolve(), node, method, owner, depth, null)
                }
            })
            stack -= k
        }

        fun call(target: PsiMethod, qualifier: PsiClass?, site: UElement, caller: UMethod, owner: String, depth: Int, firstArg: UExpression?) {
            ProgressManager.checkCanceled()
            if (steps.size >= MAX_STEPS) {
                truncated = true
                return
            }
            var receiver = qualifier
            target.containingClass?.qualifiedName?.let { bindings[it] }?.let { arg ->
                when (arg) {
                    is ULambdaExpression -> return handlerLambda(arg, target, site, caller, owner, depth)
                    is UCallableReferenceExpression -> (arg.resolve() as? PsiMethod)?.let { t ->
                        return call(t, (arg.qualifierType as? PsiClassType)?.resolve(), site, caller, owner, depth, null)
                    }
                    // An object of the project's: its own implementation only.
                    else -> (arg.getExpressionType() as? PsiClassType)?.resolve()?.let { receiver = it }
                }
            }
            if (exit(target, receiver, site, caller, owner, depth, firstArg)) return
            if (!inProject(project, target) || trivial(target)) return
            // The method itself when it has a body, and what overrides it in the project (narrowed to the receiver's class).
            val others = if (!hasBody(target) || overridable(target)) {
                overrides.getOrPut(key(target) to receiver) { implementations(target, receiver) }
            } else emptyList()
            val impls = (if (hasBody(target)) listOf(target) else emptyList()) + others
            val firstStep = steps.size + 1
            for (impl in impls.take(MAX_IMPLEMENTATIONS)) {
                val cls = impl.containingClass ?: continue
                if (local(cls)) continue
                val u = impl.toUElementOfType<UMethod>() ?: continue
                val to = classNode(cls)
                val k = key(impl)
                if (to.id == owner) {
                    to.method(impl, null, from = caller.javaPsi)
                    mark(to, impl, null)
                    if (k !in stack && k !in followed) {
                        followed[k] = 0
                        val first = steps.size + 1
                        walk(u, owner, depth + 1)
                        if (steps.size >= first) followed[k] = first
                    }
                    continue
                }
                val seen = followed[k]
                val n = step(owner, to.id, "${impl.name}()", "call", depth + 1, site, caller, seen?.takeIf { it > 0 }, impl)
                to.method(impl, n)
                mark(to, impl, n)
                if (seen == null && k !in stack) {
                    followed[k] = n
                    walk(u, to.id, depth + 1)
                }
            }
            // More implementations than are shown: the trace is not whole, and the last step of this call says so.
            val skipped = impls.size - MAX_IMPLEMENTATIONS
            if (skipped > 0) {
                truncated = true
                val i = steps.indexOfLast { it.n >= firstStep && it.depth == depth + 1 }
                if (i >= 0) steps[i] = steps[i].let { it.copy(note = listOfNotNull(it.note, "+$skipped more implementations not shown").joinToString(" · ")) }
            }
        }

        /** A call of the handler the listener was made with, a lambda: a step to the class it is written in, then its body. */
        fun handlerLambda(lambda: ULambdaExpression, target: PsiMethod, site: UElement, caller: UMethod, owner: String, depth: Int) {
            val m = lambda.getParentOfType(UMethod::class.java) ?: return
            val cls = m.javaPsi.containingClass ?: return
            val k = lambda.sourcePsi ?: return
            val to = classNode(cls)
            val seen = followed[k]
            val n = step(owner, to.id, "${target.name}()", "call", depth + 1, site, caller, seen?.takeIf { it > 0 }, target)
            to.method(m.javaPsi, n)
            mark(to, m.javaPsi, n)
            if (seen == null && k !in stack) {
                followed[k] = n
                stack += k
                walk(m, to.id, depth + 1, lambda.body)
                stack -= k
            }
        }

        /** Records a call that leaves the service; false when [target] is not one. */
        fun exit(target: PsiMethod, qualifier: PsiClass?, site: UElement, caller: UMethod, owner: String, depth: Int, firstArg: UExpression?): Boolean {
            val cls = target.containingClass ?: return false
            val qn = cls.qualifiedName.orEmpty()
            val via = qualifier ?: cls
            // A Spring Data repository or an HTTP interface of the project: a step to it, then out.
            if (!hasBody(target) && inProject(project, via) && via.isInterface) {
                val (kind, out) = when {
                    InheritanceUtil.isInheritor(via, SPRING_DATA_REPOSITORY) -> "repository" to database()
                    HTTP_INTERFACES.any { via.hasAnnotation(it) } -> "client" to external("http:${via.qualifiedName}", httpName(via), "system")
                    else -> return false
                }
                val repo = classNode(via, kind)
                val n = step(owner, repo.id, "${target.name}()", "call", depth + 1, site, caller, null, target)
                repo.method(target, n, via)
                val m = step(repo.id, out.id, target.name, if (kind == "repository") "sql" else "http", depth + 2, site, caller, null, target)
                out.op(target.name, m)
                return true
            }
            if (inProject(project, cls)) return false
            val aws = awsService(cls, target)
            when {
                qn in JMS_TEMPLATES && target.name in JMS_SENDS -> {
                    val dest = firstArg?.evaluate() as? String
                    val queue = external("queue:${dest ?: "?"}", dest ?: "JMS queue", "queue")
                    val n = step(owner, queue.id, target.name, "jms", depth + 1, site, caller, null)
                    queue.op(target.name, n)
                    // A queue the service itself listens to: the flow goes on there.
                    for (l in dest?.let { listeners[it] }.orEmpty()) {
                        val lc = l.javaPsi.containingClass ?: continue
                        val to = classNode(lc)
                        val k = key(l.javaPsi)
                        val seen = followed[k]
                        val s = step(queue.id, to.id, "${l.name}()", "async", depth + 2, l, l, seen?.takeIf { it > 0 })
                        to.method(l.javaPsi, s)
                        mark(to, l.javaPsi, s)
                        if (seen == null && k !in stack) {
                            followed[k] = s
                            walk(l, to.id, depth + 2)
                        }
                    }
                }
                HTTP_CALLS.any { (prefix, names) -> qn.startsWith(prefix) && target.name in names } -> {
                    val api = external("http:$owner", httpName(nodes[owner]?.label.orEmpty()), "system")
                    if (!repeated(owner, api.id, caller)) api.op(target.name, step(owner, api.id, target.name, "http", depth + 1, site, caller, null, target))
                }
                qn in DATABASE -> {
                    val db = database()
                    if (!repeated(owner, db.id, caller)) db.op(target.name, step(owner, db.id, target.name, "sql", depth + 1, site, caller, null, target))
                }
                aws != null -> {
                    val (label, kind, type) = aws
                    val out = external("aws:$label", label, kind)
                    if (!repeated(owner, out.id, caller)) out.op(target.name, step(owner, out.id, target.name, type, depth + 1, site, caller, null, target))
                }
                else -> return false
            }
            return true
        }

        /** The last step already went from [from] to [to] out of the same method: a chain like `jdbc.sql(…).param(…).query()`. */
        private fun repeated(from: String, to: String, caller: UMethod): Boolean {
            val last = steps.lastOrNull() ?: return false
            return last.from == from && last.to == to && lastCaller == key(caller.javaPsi)
        }

        /** [target]: the method called, when the call can answer (null for messages); a non-void one returns a value. */
        fun step(from: String, to: String, method: String, type: String, depth: Int, site: UElement, caller: UMethod, again: Int?, target: PsiMethod? = null): Int {
            val n = steps.size + 1
            val src = site.sourcePsi
            val returns = target?.returnType?.let { it != PsiTypes.voidType() } == true
            steps += Trace.Step(n, from, to, method, type, depth, note(site), again, src?.containingFile?.virtualFile?.url, src?.textOffset ?: 0, returns)
            lastCaller = key(caller.javaPsi)
            return n
        }

        fun classNode(cls: PsiClass, kind: String? = null, entry: Boolean = false): NodeAcc {
            val id = cls.qualifiedName ?: "${Jvm.url(cls)}:${Jvm.offset(cls)}"
            return nodes.getOrPut(id) { NodeAcc(id, label(cls), kind ?: kindOf(cls), cls.qualifiedName, entry, false, Jvm.url(cls), Jvm.offset(cls)) }
        }

        fun external(id: String, label: String, kind: String) = nodes.getOrPut(id) { NodeAcc(id, label, kind, null, false, true, null, 0) }

        fun database() = external("db", "Database", "database")
    }

    private class NodeAcc(
        val id: String, val label: String, val kind: String, val qualified: String?, val entry: Boolean, val external: Boolean,
        val file: String?, val offset: Int,
    ) {
        private val methods = LinkedHashMap<String, MethodAcc>()

        /** [from]: the method of the same class that calls [m]; such calls are followed inside the class, without a step. */
        fun method(m: PsiMethod, step: Int?, via: PsiClass? = null, from: PsiMethod? = null) {
            val key = if (via != null) "${via.qualifiedName}#${m.name}" else signature(m)
            val acc = methods.getOrPut(key) { MethodAcc(m.name, signature(m), Jvm.url(m), Jvm.offset(m)) }
            if (step != null) acc.steps += step
            if (from != null && acc.from == null) acc.from = signature(from)
        }

        fun op(name: String, step: Int) {
            methods.getOrPut(name) { MethodAcc(name, name, null, 0) }.steps += step
        }

        /** Methods in the order they run, each called inside the class right under the method that calls it. */
        fun build(): Trace.Node {
            val all = methods.values.toList()
            val bySig = all.associateBy { it.signature }
            val inner = all.filter { it.steps.isEmpty() && it.from != null && it.from != it.signature && it.from in bySig }
            val ordered = ArrayList<MethodAcc>()
            fun add(m: MethodAcc, level: Int) {
                if (ordered.any { it === m }) return
                m.level = level
                ordered += m
                inner.filter { it.from == m.signature }.forEach { add(it, level + 1) }
            }
            all.filter { it !in inner }.forEach { add(it, 0) }
            all.forEach { add(it, 0) }
            return Trace.Node(id, label, kind, qualified, entry, external, file, offset,
                ordered.map { Trace.Method(it.name, it.signature, it.file, it.offset, it.steps, it.from.takeIf { _ -> it.level > 0 }, it.level) })
        }
    }

    private class MethodAcc(val name: String, val signature: String, val file: String?, val offset: Int) {
        val steps = ArrayList<Int>()
        var from: String? = null
        var level = 0
    }

    internal companion object {
        const val MAX_STEPS = 400
        const val MAX_DEPTH = 40
        const val MAX_IMPLEMENTATIONS = 6
        /** Methods looked through on the way up to the entries; past it the answer is "not found". */
        const val MAX_CALLERS = 300

        const val SCHEDULED = "org.springframework.scheduling.annotation.Scheduled"
        const val JMS_LISTENER = "org.springframework.jms.annotation.JmsListener"
        const val SPRING_DATA_REPOSITORY = "org.springframework.data.repository.Repository"
        val MESSAGE_LISTENERS = listOf("jakarta.jms.MessageListener", "javax.jms.MessageListener", "org.springframework.jms.listener.SessionAwareMessageListener")
        /** The AWS service [target] of an AWS SDK client ([cls]) calls, as in [AWS_SERVICES]; null for anything else. */
        fun awsService(cls: PsiClass, target: PsiMethod): Triple<String, String, String>? {
            val qn = cls.qualifiedName ?: return null
            val name = cls.name.orEmpty()
            if (target.name in AWS_LOCAL) return null
            val pkg = Regex("^(?:software\\.amazon\\.awssdk|com\\.amazonaws)\\.services\\.([a-z0-9]+)\\.[A-Z]\\w*$").find(qn)?.groupValues?.get(1)
                ?.takeIf { name.endsWith("Client") || name.startsWith("Amazon") }
                ?: "dynamodb".takeIf { qn.startsWith("software.amazon.awssdk.enhanced.dynamodb.") && name.startsWith("DynamoDb") && name != "DynamoDbBean" }
                ?: "dynamodbv2".takeIf { qn.startsWith("com.amazonaws.services.dynamodbv2.datamodeling.DynamoDBMapper") }
                ?: return null
            return AWS_SERVICES[pkg] ?: Triple(pkg.replaceFirstChar { it.uppercase() }, "system", "http")
        }

        val LAMBDA_HANDLERS = listOf("com.amazonaws.services.lambda.runtime.RequestHandler", "com.amazonaws.services.lambda.runtime.RequestStreamHandler")
        /** What triggers a Lambda, by the event type its handler takes. */
        val LAMBDA_EVENTS = mapOf(
            "APIGatewayProxyRequestEvent" to "API Gateway", "APIGatewayV2HTTPEvent" to "API Gateway", "APIGatewayV2ProxyRequestEvent" to "API Gateway",
            "SQSEvent" to "SQS", "SNSEvent" to "SNS", "DynamodbEvent" to "DynamoDB stream", "ScheduledEvent" to "schedule",
            "S3Event" to "S3", "KinesisEvent" to "Kinesis", "ApplicationLoadBalancerRequestEvent" to "load balancer",
        )
        /** AWS SDK services by their package name: what the trace shows them as, and how it calls them. */
        val AWS_SERVICES = mapOf(
            "dynamodb" to Triple("DynamoDB", "database", "sql"), "dynamodbv2" to Triple("DynamoDB", "database", "sql"),
            "sqs" to Triple("SQS", "queue", "jms"), "sns" to Triple("SNS", "queue", "jms"),
            "s3" to Triple("S3", "system", "http"), "cloudwatch" to Triple("CloudWatch", "system", "http"),
            "secretsmanager" to Triple("Secrets Manager", "system", "http"), "ssm" to Triple("SSM Parameter Store", "system", "http"),
            "kinesis" to Triple("Kinesis", "queue", "jms"), "eventbridge" to Triple("EventBridge", "queue", "jms"),
        )
        /** Methods of AWS SDK clients that do not call AWS. */
        val AWS_LOCAL = setOf("close", "builder", "create", "serviceName", "serviceClientConfiguration", "utilities", "table", "index", "waiter", "tableSchema", "tableName")
        val HTTP_INTERFACES = listOf("org.springframework.cloud.openfeign.FeignClient", "org.springframework.web.service.annotation.HttpExchange")
        val JMS_TEMPLATES = setOf(
            "org.springframework.jms.core.JmsTemplate", "org.springframework.jms.core.JmsMessagingTemplate",
            "org.springframework.jms.core.JmsOperations", "org.springframework.jms.core.JmsMessageOperations",
        )
        val JMS_SENDS = setOf("send", "convertAndSend", "sendAndReceive", "convertSendAndReceive")
        /** Classes (by name prefix, so nested specs count) and the methods that actually send the request. */
        val HTTP_CALLS = listOf(
            "org.springframework.web.client.RestTemplate" to setOf(
                "getForObject", "getForEntity", "postForObject", "postForEntity", "postForLocation", "put", "patchForObject",
                "delete", "exchange", "execute", "headForHeaders", "optionsForAllow",
            ),
            "org.springframework.web.client.RestOperations" to setOf("getForObject", "getForEntity", "postForObject", "postForEntity", "put", "delete", "exchange", "execute"),
            "org.springframework.web.client.RestClient" to setOf("retrieve", "exchange"),
            "org.springframework.web.reactive.function.client.WebClient" to setOf("retrieve", "exchange", "exchangeToMono", "exchangeToFlux"),
            "java.net.http.HttpClient" to setOf("send", "sendAsync"),
            "okhttp3.Call" to setOf("execute", "enqueue"),
        )
        val DATABASE = setOf(
            "org.springframework.jdbc.core.JdbcTemplate", "org.springframework.jdbc.core.JdbcOperations",
            "org.springframework.jdbc.core.namedparam.NamedParameterJdbcTemplate", "org.springframework.jdbc.core.namedparam.NamedParameterJdbcOperations",
            "org.springframework.jdbc.core.simple.JdbcClient", "jakarta.persistence.EntityManager", "javax.persistence.EntityManager",
            "org.jooq.DSLContext",
        )
        /** Calls whose lambda runs once per element: its calls run "in a loop". */
        val ITERATING = setOf(
            "forEach", "forEachIndexed", "forEachOrdered", "map", "mapNotNull", "mapIndexed", "flatMap", "filter", "filterNot", "onEach",
            "associate", "associateBy", "associateWith", "groupBy", "sumOf", "any", "all", "none", "count", "first", "firstOrNull",
            "fold", "reduce", "sortedBy", "partition", "removeIf", "replaceAll", "computeIfAbsent",
        )

        /** One identity for a method however it is seen: a Kotlin function has several Java views. */
        fun key(m: PsiMethod): PsiElement = Jvm.source(m) ?: m

        /** The service's own code: main (not test) sources of the project, not a framework. */
        fun inProject(project: Project, e: PsiElement): Boolean {
            // A compiled class (a library's, the JDK's) is not the project's: answered before its sources are looked for.
            if (Jvm.compiled(e)) return false
            e.containingFile?.virtualFile?.let { if (ProjectFileIndex.getInstance(project).isInLibrary(it)) return false }
            val file = Jvm.source(e)?.containingFile ?: return false
            val f = file.virtualFile ?: return false
            val index = ProjectFileIndex.getInstance(project)
            return index.isInSourceContent(f) && !index.isInTestSourceContent(f) && !Jvm.framework(file)
        }

        fun hasBody(m: PsiMethod) = m.toUElementOfType<UMethod>()?.uastBody != null

        /** Anonymous and local classes: they run later, if at all. */
        fun local(cls: PsiClass) = cls is PsiAnonymousClass || cls.toUElementOfType<UClass>()?.getParentOfType(UMethod::class.java) != null

        /** What overrides [m] in the project, with a body; with [receiver] (the class the call is made on), only its own. */
        fun implementations(m: PsiMethod, receiver: PsiClass? = null): List<PsiMethod> {
            val narrow = receiver?.takeIf { it != m.containingClass }
            return OverridingMethodsSearch.search(m, GlobalSearchScope.projectScope(m.project), true).findAll()
                .filter { hasBody(it) && inProject(m.project, it) }
                .filter { o -> narrow == null || o.containingClass?.let { InheritanceUtil.isInheritorOrSelf(it, narrow, true) } == true }
                .distinctBy { key(it) }
                .sortedBy { it.containingClass?.qualifiedName }
        }

        /** A method with a body that a subclass can replace: not final, private or static, in an open class (Kotlin: `open`). */
        fun overridable(m: PsiMethod): Boolean {
            val cls = m.containingClass ?: return false
            if (m.isConstructor || cls.isEnum || cls.isRecord || local(cls)) return false
            if (listOf(PsiModifier.FINAL, PsiModifier.PRIVATE, PsiModifier.STATIC).any { m.hasModifierProperty(it) }) return false
            return !cls.hasModifierProperty(PsiModifier.FINAL)
        }

        /** Getters, setters, generated code and `equals`, `hashCode`, `toString`, constructors: plumbing, not steps of a flow. */
        fun trivial(m: PsiMethod): Boolean {
            if (m.isConstructor || m.name in setOf("equals", "hashCode", "toString", "copy", "builder", "toBuilder") || m.name.matches(COMPONENT)) return true
            val cls = m.containingClass
            if (cls != null && cls.containingClass != null && cls.name.orEmpty().endsWith("Builder")) return true
            if (Jvm.isKotlin(m)) {
                // A Kotlin property's getter or setter: its Java view points at the property, not at a function.
                return Jvm.source(m)?.javaClass?.simpleName in setOf("KtProperty", "KtParameter", "KtPropertyAccessor")
            }
            // Java code generated at compile time (Lombok's builders, getters, …).
            if (m is LightElement || cls is LightElement) return true
            val statements = m.body?.statements ?: return false
            if (statements.size != 1) return false
            val s = statements[0]
            val params = m.parameterList.parametersCount
            if (params == 0 && s is PsiReturnStatement) {
                val v = s.returnValue
                return v is PsiReferenceExpression && v.resolve() is PsiField
            }
            if (params == 1 && s is PsiExpressionStatement) {
                val a = s.expression as? PsiAssignmentExpression ?: return false
                return (a.lExpression as? PsiReferenceExpression)?.resolve() is PsiField && (a.rExpression as? PsiReferenceExpression)?.resolve() == m.parameterList.parameters[0]
            }
            return false
        }

        private val COMPONENT = Regex("component\\d+")

        /** When the call at [site] runs, from the nearest condition, `catch`, `finally`, `when` branch or loop around it in its method. */
        fun note(site: UElement): String? {
            var child: UElement = site
            var p = site.uastParent
            while (p != null && p !is UMethod) {
                when (p) {
                    is UCatchClause -> return "on error"
                    is UTryExpression -> if (inside(child, p.finallyClause)) return "finally"
                    is UIfExpression -> when {
                        inside(child, p.thenExpression) -> return "if ${short(text(p.condition))}"
                        inside(child, p.elseExpression) -> return "if ${short(negate(p.condition))}"
                    }
                    is USwitchClauseExpression -> return p.caseValues.takeIf { it.isNotEmpty() }
                        ?.let { cs -> "when ${short(cs.joinToString(", ") { text(it) })}" } ?: "otherwise"
                    is ULoopExpression -> if (!inside(child, (p as? UForExpression)?.declaration)) return "in a loop"
                    is ULambdaExpression -> if ((p.uastParent as? UCallExpression)?.methodName in ITERATING) return "in a loop"
                }
                child = p
                p = p.uastParent
            }
            return null
        }

        /** Whether [child] is (in) [part], by where their code is. */
        private fun inside(child: UElement, part: UElement?): Boolean {
            val a = child.sourcePsi?.textRange ?: return false
            val b = part?.sourcePsi?.textRange ?: return false
            return b.contains(a)
        }

        private fun text(e: UElement?) = e?.sourcePsi?.text.orEmpty()

        /** The opposite of [c] as code: `a == null` → `a != null`, `!ok` → `ok`, else `!(…)`. */
        fun negate(c: UExpression?): String {
            var e = c ?: return "else"
            while (e is UParenthesizedExpression) e = e.expression
            if (e is UPrefixExpression && e.operator == UastPrefixOperator.LOGICAL_NOT) return text(e.operand)
            if (e is UBinaryExpression) {
                val op = e.operatorIdentifier?.sourcePsi?.text ?: e.operator.text
                OPPOSITE[op]?.let { return "${text(e.leftOperand)} $it ${text(e.rightOperand)}" }
            }
            val t = text(e)
            return if (t.matches(Regex("[\\w.()]+"))) "!$t" else "!($t)"
        }

        private val OPPOSITE = mapOf(
            "==" to "!=", "!=" to "==", "===" to "!==", "!==" to "===", "<" to ">=", ">=" to "<", ">" to "<=", "<=" to ">",
        )

        fun short(s: String?): String {
            val t = s.orEmpty().replace(Regex("\\s+"), " ").trim()
            return if (t.length > 48) t.take(46) + "…" else t
        }

        fun label(cls: PsiClass): String {
            val outer = cls.containingClass
            return if (outer != null) "${label(outer)}.${cls.name}" else cls.name.orEmpty()
        }

        fun kindOf(cls: PsiClass): String = when {
            Jvm.CONTROLLERS.any { cls.hasAnnotation(it) } -> "controller"
            cls.methods.any { it.hasAnnotation(JMS_LISTENER) } || MESSAGE_LISTENERS.any { InheritanceUtil.isInheritor(cls, it) } -> "listener"
            cls.methods.any { it.hasAnnotation(SCHEDULED) } -> "scheduler"
            LAMBDA_HANDLERS.any { InheritanceUtil.isInheritor(cls, it) } -> "lambda"
            InheritanceUtil.isInheritor(cls, SPRING_DATA_REPOSITORY) || cls.hasAnnotation("org.springframework.stereotype.Repository") -> "repository"
            HTTP_INTERFACES.any { cls.hasAnnotation(it) } -> "client"
            cls.hasAnnotation("org.springframework.stereotype.Service") -> "service"
            cls.hasAnnotation("org.springframework.stereotype.Component") || cls.hasAnnotation("org.springframework.context.annotation.Configuration") -> "component"
            else -> "class"
        }

        /** "PaymentClient" → "Payment API"; a Feign client's name when it has one. */
        fun httpName(owner: String): String =
            owner.substringAfterLast('.').replace(Regex("(Http)?(Rest)?(Client|Gateway|Adapter|Connector|Api)(Impl)?$"), "").ifEmpty { "HTTP" } + " API"

        fun httpName(cls: PsiClass): String =
            Jvm.string(cls.toUElementOfType<UClass>()?.findAnnotation(HTTP_INTERFACES[0]), "name", "value") ?: httpName(cls.name.orEmpty())

        /** The project's `@JmsListener` methods by destination; found through the index of annotations, not by reading every file. */
        fun jmsListeners(project: Project): Map<String, List<UMethod>> {
            val annotation = JavaPsiFacade.getInstance(project).findClass(JMS_LISTENER, GlobalSearchScope.allScope(project)) ?: return emptyMap()
            return AnnotatedElementsSearch.searchPsiMethods(annotation, GlobalSearchScope.projectScope(project)).findAll()
                .filter { inProject(project, it) }
                .mapNotNull { it.toUElementOfType<UMethod>() }
                .distinctBy { key(it.javaPsi) }
                .mapNotNull { m -> Jvm.string(m.findAnnotation(JMS_LISTENER), "destination")?.let { it to m } }
                .groupBy({ it.first }, { it.second })
        }

        fun signature(m: PsiMethod) = "${m.name}(${m.parameterList.parameters.joinToString(", ") { it.type.presentableText }})"
    }
}
