package app.osmosoft.servicevisualizer

import com.intellij.ide.highlighter.JavaFileType
import com.intellij.openapi.progress.ProgressManager
import com.intellij.openapi.project.Project
import com.intellij.openapi.roots.ProjectFileIndex
import com.intellij.psi.JavaPsiFacade
import com.intellij.psi.JavaTokenType
import com.intellij.psi.PsiBinaryExpression
import com.intellij.psi.PsiPrefixExpression
import com.intellij.psi.PsiTypes
import com.intellij.psi.impl.light.LightElement
import com.intellij.psi.util.PsiUtil
import com.intellij.psi.JavaRecursiveElementWalkingVisitor
import com.intellij.psi.PsiAnnotation
import com.intellij.psi.PsiAnnotationMemberValue
import com.intellij.psi.PsiAnonymousClass
import com.intellij.psi.PsiArrayInitializerMemberValue
import com.intellij.psi.PsiAssignmentExpression
import com.intellij.psi.PsiCatchSection
import com.intellij.psi.PsiClass
import com.intellij.psi.PsiClassType
import com.intellij.psi.PsiConditionalExpression
import com.intellij.psi.PsiDoWhileStatement
import com.intellij.psi.PsiElement
import com.intellij.psi.PsiExpression
import com.intellij.psi.PsiExpressionStatement
import com.intellij.psi.PsiField
import com.intellij.psi.PsiForStatement
import com.intellij.psi.PsiForeachStatement
import com.intellij.psi.PsiIfStatement
import com.intellij.psi.PsiJavaFile
import com.intellij.psi.PsiManager
import com.intellij.psi.PsiMethod
import com.intellij.psi.PsiMethodCallExpression
import com.intellij.psi.PsiMethodReferenceExpression
import com.intellij.psi.PsiModifierListOwner
import com.intellij.psi.PsiReferenceExpression
import com.intellij.psi.PsiReturnStatement
import com.intellij.psi.PsiTryStatement
import com.intellij.psi.PsiWhileStatement
import com.intellij.psi.SmartPointerManager
import com.intellij.psi.search.FileTypeIndex
import com.intellij.psi.search.GlobalSearchScope
import com.intellij.psi.search.searches.OverridingMethodsSearch
import com.intellij.psi.util.InheritanceUtil
import com.intellij.psi.util.PsiTreeUtil

/**
 * Flows through Spring services written in Java. From an entry method it follows every call into the project's own code
 * (through interfaces to their implementations in the project), in the order the calls run, and stops at the service's
 * edge: Spring Data repositories and JDBC/JPA/jOOQ (database), JMS templates (queues; a message to a queue the service
 * itself listens to continues in that listener), HTTP clients and Feign/HTTP-exchange interfaces. Library code, getters,
 * setters and `equals`/`hashCode`/`toString` are left out.
 */
class JavaFlowTracer : FlowTracer {
    override fun entries(project: Project): List<FlowEntry> {
        val pointers = SmartPointerManager.getInstance(project)
        return javaFiles(project).flatMap { file ->
            file.classes.flatMap { listOf(it) + it.allInnerClasses }.flatMap { cls ->
                val endpoints = if (CONTROLLERS.any { cls.hasAnnotation(it) }) JavaCodeFacts().endpoints(project, cls) else emptyList()
                cls.methods.mapNotNull { m ->
                    ProgressManager.checkCanceled()
                    entryOf(m, endpoints)?.let { (label, kind) -> FlowEntry(label, kind, cls.name.orEmpty(), pointers.createSmartPsiElementPointer(m)) }
                }
            }
        }
    }

    override fun entryAt(element: PsiElement): FlowEntry? {
        val m = PsiTreeUtil.getParentOfType(element, PsiMethod::class.java, false) ?: return null
        val cls = m.containingClass ?: return null
        if (m.body == null || !inProject(m.project, m)) return null
        val endpoints = if (CONTROLLERS.any { cls.hasAnnotation(it) }) JavaCodeFacts().endpoints(m.project, cls) else emptyList()
        val (label, kind) = entryOf(m, endpoints) ?: ("${cls.name}.${m.name}()" to "method")
        return FlowEntry(label, kind, cls.name.orEmpty(), SmartPointerManager.getInstance(m.project).createSmartPsiElementPointer(m))
    }

    override fun trace(project: Project, entry: PsiElement): Trace? {
        val m = entry as? PsiMethod ?: return null
        if (m.body == null || m.containingClass == null) return null
        return Builder(project, m, entryAt(m)?.label ?: m.name).run()
    }

    /** What makes [m] a place a flow starts, as a label and a kind (http, jms, timer). */
    private fun entryOf(m: PsiMethod, endpoints: List<Endpoint>): Pair<String, String>? {
        val offset = m.nameIdentifier?.textOffset ?: m.textOffset
        endpoints.filter { it.offset == offset }.takeIf { it.isNotEmpty() }?.let { es ->
            return es.joinToString(", ") { "${it.method} ${it.path}" } to "http"
        }
        m.annotation(JMS_LISTENER)?.let { return "JMS ${destination(m.project, it) ?: m.name}" to "jms" }
        if (m.hasAnnotation(SCHEDULED)) return "Timer ${m.containingClass?.name}.${m.name}" to "timer"
        if (m.name == "onMessage" && m.containingClass?.let { c -> MESSAGE_LISTENERS.any { InheritanceUtil.isInheritor(c, it) } } == true) {
            return "JMS ${m.containingClass?.name}" to "jms"
        }
        return null
    }

    private class Builder(val project: Project, val root: PsiMethod, val entryLabel: String) {
        val nodes = LinkedHashMap<String, NodeAcc>()
        val steps = ArrayList<Trace.Step>()
        /** Methods already followed, with the step that first called them (0 for the entry). */
        val followed = HashMap<PsiMethod, Int>()
        /** Private and own methods followed inside their class, without a step of their own. */
        val inlined = HashSet<PsiMethod>()
        val stack = HashSet<PsiMethod>()
        var truncated = false
        val listeners: Map<String, List<PsiMethod>> by lazy { jmsListeners(project) }

        fun run(): Trace {
            val cls = root.containingClass!!
            val node = classNode(cls, entry = true)
            node.method(root, null)
            followed[root] = 0
            walk(root, node.id, 0)
            return Trace(entryLabel, nodes.values.map { it.build() }, steps, truncated)
        }

        fun walk(method: PsiMethod, owner: String, depth: Int) {
            if (depth >= MAX_DEPTH) {
                truncated = true
                return
            }
            stack += method
            method.body?.accept(object : JavaRecursiveElementWalkingVisitor() {
                // Anonymous and local classes run later, if at all; lambdas are walked as part of the method.
                override fun visitClass(aClass: PsiClass) {}

                override fun visitMethodCallExpression(call: PsiMethodCallExpression) {
                    // Arguments and the qualifier run before the call itself.
                    super.visitMethodCallExpression(call)
                    val target = call.resolveMethod() ?: return
                    call(target, qualifierClass(call.methodExpression), call, method, owner, depth, call.argumentList.expressions.firstOrNull())
                }

                override fun visitMethodReferenceExpression(ref: PsiMethodReferenceExpression) {
                    super.visitMethodReferenceExpression(ref)
                    val target = ref.resolve() as? PsiMethod ?: return
                    call(target, qualifierClass(ref), ref, method, owner, depth, null)
                }
            })
            stack -= method
        }

        fun call(target: PsiMethod, qualifier: PsiClass?, site: PsiElement, caller: PsiMethod, owner: String, depth: Int, firstArg: PsiExpression?) {
            ProgressManager.checkCanceled()
            if (steps.size >= MAX_STEPS) {
                truncated = true
                return
            }
            if (exit(target, qualifier, site, caller, owner, depth, firstArg)) return
            if (!inProject(project, target) || trivial(target)) return
            val impls = if (target.body != null) listOf(target) else implementations(target)
            for (impl in impls.take(MAX_IMPLEMENTATIONS)) {
                val cls = impl.containingClass ?: continue
                if (cls is PsiAnonymousClass || PsiTreeUtil.getParentOfType(cls, PsiMethod::class.java) != null) continue
                val to = classNode(cls)
                if (to.id == owner) {
                    to.method(impl, null, from = caller)
                    if (impl !in stack && inlined.add(impl)) walk(impl, owner, depth + 1)
                    continue
                }
                val again = followed[impl]
                val n = step(owner, to.id, "${impl.name}()", "call", depth + 1, site, caller, again, impl)
                to.method(impl, n)
                if (again == null && impl !in stack) {
                    followed[impl] = n
                    walk(impl, to.id, depth + 1)
                }
            }
        }

        /** Records a call that leaves the service; false when [target] is not one. */
        fun exit(target: PsiMethod, qualifier: PsiClass?, site: PsiElement, caller: PsiMethod, owner: String, depth: Int, firstArg: PsiExpression?): Boolean {
            val cls = target.containingClass ?: return false
            val qn = cls.qualifiedName.orEmpty()
            val via = qualifier ?: cls
            // A Spring Data repository or an HTTP interface of the project: a step to it, then out.
            if (target.body == null && inProject(project, via) && via.isInterface) {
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
            when {
                qn in JMS_TEMPLATES && target.name in JMS_SENDS -> {
                    val dest = firstArg?.let { constant(project, it) }
                    val queue = external("queue:${dest ?: "?"}", dest ?: "JMS queue", "queue")
                    val n = step(owner, queue.id, target.name, "jms", depth + 1, site, caller, null)
                    queue.op(target.name, n)
                    // A queue the service itself listens to: the flow goes on there.
                    for (l in dest?.let { listeners[it] }.orEmpty()) {
                        val lc = l.containingClass ?: continue
                        val to = classNode(lc)
                        val again = followed[l]
                        val k = step(queue.id, to.id, "${l.name}()", "async", depth + 2, l, l, again)
                        to.method(l, k)
                        if (again == null && l !in stack) {
                            followed[l] = k
                            walk(l, to.id, depth + 2)
                        }
                    }
                }
                HTTP_CALLS.any { (prefix, names) -> qn.startsWith(prefix) && target.name in names } -> {
                    val ownerName = nodes[owner]?.label.orEmpty()
                    val api = external("http:$owner", httpName(ownerName), "system")
                    if (!repeated(owner, api.id, caller)) api.op(target.name, step(owner, api.id, target.name, "http", depth + 1, site, caller, null, target))
                }
                qn in DATABASE -> {
                    val db = database()
                    if (!repeated(owner, db.id, caller)) db.op(target.name, step(owner, db.id, target.name, "sql", depth + 1, site, caller, null, target))
                }
                else -> return false
            }
            return true
        }

        /** The last step already went from [from] to [to] out of the same method: a chain like `jdbc.sql(…).param(…).query()`. */
        private fun repeated(from: String, to: String, caller: PsiMethod): Boolean {
            val last = steps.lastOrNull() ?: return false
            return last.from == from && last.to == to && lastCaller == caller
        }

        private var lastCaller: PsiMethod? = null

        /** [target]: the method called, when the call can answer (null for messages); a non-void one returns a value. */
        fun step(from: String, to: String, method: String, type: String, depth: Int, site: PsiElement, caller: PsiMethod, again: Int?, target: PsiMethod? = null): Int {
            val n = steps.size + 1
            val file = site.containingFile?.virtualFile?.url
            val returns = target?.returnType?.let { it != PsiTypes.voidType() } == true
            steps += Trace.Step(n, from, to, method, type, depth, note(site, caller), again, file, site.textOffset, returns)
            lastCaller = caller
            return n
        }

        fun classNode(cls: PsiClass, kind: String? = null, entry: Boolean = false): NodeAcc {
            val id = cls.qualifiedName ?: "${cls.containingFile?.name}:${cls.textOffset}"
            return nodes.getOrPut(id) {
                NodeAcc(id, label(cls), kind ?: kindOf(cls), cls.qualifiedName, entry, false, cls.containingFile?.virtualFile?.url, cls.nameIdentifier?.textOffset ?: cls.textOffset)
            }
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
            val acc = methods.getOrPut(key) {
                MethodAcc(m.name, signature(m), m.containingFile?.virtualFile?.url, m.nameIdentifier?.textOffset ?: m.textOffset)
            }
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

    private companion object {
        const val MAX_STEPS = 400
        const val MAX_DEPTH = 40
        const val MAX_IMPLEMENTATIONS = 4

        const val SCHEDULED = "org.springframework.scheduling.annotation.Scheduled"
        const val JMS_LISTENER = "org.springframework.jms.annotation.JmsListener"
        const val SPRING_DATA_REPOSITORY = "org.springframework.data.repository.Repository"
        val CONTROLLERS = listOf("org.springframework.web.bind.annotation.RestController", "org.springframework.stereotype.Controller")
        val MESSAGE_LISTENERS = listOf("jakarta.jms.MessageListener", "javax.jms.MessageListener", "org.springframework.jms.listener.SessionAwareMessageListener")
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

        fun javaFiles(project: Project): List<PsiJavaFile> {
            val index = ProjectFileIndex.getInstance(project)
            val psi = PsiManager.getInstance(project)
            return FileTypeIndex.getFiles(JavaFileType.INSTANCE, GlobalSearchScope.projectScope(project))
                .filter { index.isInSourceContent(it) && !index.isInTestSourceContent(it) }
                .sortedBy { it.path }
                .mapNotNull { psi.findFile(it) as? PsiJavaFile }
                .filter { f -> FRAMEWORKS.none { (f.packageName + ".").startsWith(it) } }
        }

        /** Frameworks the flow runs through but that are not the service's own code, even when their sources are in the project. */
        val FRAMEWORKS = listOf("java.", "javax.", "jakarta.", "org.springframework.", "okhttp3.", "org.jooq.")

        /** The service's own code: main (not test) sources of the project, not a framework. */
        fun inProject(project: Project, e: PsiElement): Boolean {
            val f = e.containingFile?.virtualFile ?: return false
            val index = ProjectFileIndex.getInstance(project)
            if (!index.isInSourceContent(f) || index.isInTestSourceContent(f)) return false
            val pkg = (e.containingFile as? PsiJavaFile)?.packageName.orEmpty() + "."
            return FRAMEWORKS.none { pkg.startsWith(it) }
        }

        fun implementations(m: PsiMethod): List<PsiMethod> =
            OverridingMethodsSearch.search(m, GlobalSearchScope.projectScope(m.project), true).findAll()
                .filter { it.body != null && inProject(m.project, it) }
                .sortedBy { it.containingClass?.qualifiedName }

        /** Getters, setters, `equals`, `hashCode`, `toString` and constructors: plumbing, not steps of a flow. */
        fun trivial(m: PsiMethod): Boolean {
            if (m.isConstructor || m.name in setOf("equals", "hashCode", "toString")) return true
            // Generated code (Lombok's builders, getters, …) and builders: how an object is put together, not the flow.
            val cls = m.containingClass
            if (m is LightElement || cls is LightElement || m.name in setOf("builder", "toBuilder")) return true
            if (cls != null && cls.containingClass != null && cls.name.orEmpty().endsWith("Builder")) return true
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

        /** When the call at [site] runs, from the nearest condition, `catch`, `finally` or loop around it inside [caller]. */
        fun note(site: PsiElement, caller: PsiMethod): String? {
            var child: PsiElement = site
            var p = site.parent
            while (p != null && p != caller) {
                when (p) {
                    is PsiCatchSection -> return "on error"
                    is PsiTryStatement -> if (child == p.finallyBlock) return "finally"
                    is PsiIfStatement -> when (child) {
                        p.thenBranch -> return "if ${short(p.condition?.text)}"
                        p.elseBranch -> return "if ${short(negate(p.condition))}"
                    }
                    is PsiConditionalExpression -> when (child) {
                        p.thenExpression -> return "if ${short(p.condition.text)}"
                        p.elseExpression -> return "if ${short(negate(p.condition))}"
                    }
                    is PsiForeachStatement, is PsiForStatement, is PsiWhileStatement, is PsiDoWhileStatement ->
                        if (child != (p as? PsiForStatement)?.initialization) return "in a loop"
                }
                child = p
                p = p.parent
            }
            return null
        }

        /** The opposite of [c] as code: `a == null` → `a != null`, `!ok` → `ok`, else `!(…)`. */
        fun negate(c: PsiExpression?): String {
            val e = PsiUtil.skipParenthesizedExprDown(c) ?: return "else"
            if (e is PsiPrefixExpression && e.operationTokenType == JavaTokenType.EXCL) return e.operand?.text ?: "else"
            if (e is PsiBinaryExpression) {
                val op = OPPOSITE[e.operationTokenType]
                val r = e.rOperand
                if (op != null && r != null) return "${e.lOperand.text} $op ${r.text}"
            }
            return if (e is PsiReferenceExpression || e is PsiMethodCallExpression) "!${e.text}" else "!(${e.text})"
        }

        private val OPPOSITE = mapOf(
            JavaTokenType.EQEQ to "!=", JavaTokenType.NE to "==", JavaTokenType.LT to ">=",
            JavaTokenType.GE to "<", JavaTokenType.GT to "<=", JavaTokenType.LE to ">",
        )

        fun short(s: String?): String {
            val t = s.orEmpty().replace(Regex("\\s+"), " ").trim()
            return if (t.length > 48) t.take(46) + "…" else t
        }

        fun qualifierClass(ref: PsiReferenceExpression): PsiClass? =
            ((ref.qualifierExpression?.type) as? PsiClassType)?.resolve()

        fun label(cls: PsiClass): String {
            val outer = cls.containingClass
            return if (outer != null) "${label(outer)}.${cls.name}" else cls.name.orEmpty()
        }

        fun kindOf(cls: PsiClass): String = when {
            CONTROLLERS.any { cls.hasAnnotation(it) } -> "controller"
            cls.methods.any { it.hasAnnotation(JMS_LISTENER) } || MESSAGE_LISTENERS.any { InheritanceUtil.isInheritor(cls, it) } -> "listener"
            cls.methods.any { it.hasAnnotation(SCHEDULED) } -> "scheduler"
            InheritanceUtil.isInheritor(cls, SPRING_DATA_REPOSITORY) || cls.hasAnnotation("org.springframework.stereotype.Repository") -> "repository"
            HTTP_INTERFACES.any { cls.hasAnnotation(it) } -> "client"
            cls.hasAnnotation("org.springframework.stereotype.Service") -> "service"
            cls.hasAnnotation("org.springframework.stereotype.Component") || cls.hasAnnotation("org.springframework.context.annotation.Configuration") -> "component"
            else -> "class"
        }

        /** "PaymentClient" → "Payment API"; a Feign client's name when it has one. */
        fun httpName(owner: String): String =
            owner.substringAfterLast('.').replace(Regex("(Http)?(Rest)?(Client|Gateway|Adapter|Connector|Api)(Impl)?$"), "").ifEmpty { "HTTP" } + " API"

        fun httpName(cls: PsiClass): String {
            val a = cls.annotation(HTTP_INTERFACES[0])
            val name = a?.let { listOf("name", "value").firstNotNullOfOrNull { k -> it.findDeclaredAttributeValue(k)?.let { v -> constant(cls.project, v) } } }
            return name ?: httpName(cls.name.orEmpty())
        }

        fun jmsListeners(project: Project): Map<String, List<PsiMethod>> =
            javaFiles(project).flatMap { f -> f.classes.flatMap { listOf(it) + it.allInnerClasses }.flatMap { it.methods.toList() } }
                .mapNotNull { m -> m.annotation(JMS_LISTENER)?.let { destination(project, it) }?.let { it to m } }
                .groupBy({ it.first }, { it.second })

        fun destination(project: Project, a: PsiAnnotation): String? = a.findDeclaredAttributeValue("destination")?.let { constant(project, it) }

        fun constant(project: Project, v: PsiAnnotationMemberValue): String? {
            val e = (if (v is PsiArrayInitializerMemberValue) v.initializers.firstOrNull() else v) as? PsiExpression ?: return null
            return JavaPsiFacade.getInstance(project).constantEvaluationHelper.computeConstantExpression(e) as? String
        }

        fun signature(m: PsiMethod) = "${m.name}(${m.parameterList.parameters.joinToString(", ") { it.type.presentableText }})"

        fun PsiModifierListOwner.annotation(fqn: String) = modifierList?.findAnnotation(fqn)
    }
}
