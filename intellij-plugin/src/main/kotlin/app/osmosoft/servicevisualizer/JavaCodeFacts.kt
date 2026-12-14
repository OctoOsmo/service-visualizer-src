package app.osmosoft.servicevisualizer

import com.intellij.ide.highlighter.JavaFileType
import com.intellij.openapi.project.Project
import com.intellij.openapi.roots.ProjectFileIndex
import com.intellij.openapi.vfs.VirtualFile
import com.intellij.psi.JavaPsiFacade
import com.intellij.psi.PsiAnnotation
import com.intellij.psi.PsiAnnotationMemberValue
import com.intellij.psi.PsiArrayInitializerMemberValue
import com.intellij.psi.PsiClass
import com.intellij.psi.PsiExpression
import com.intellij.psi.PsiJavaFile
import com.intellij.psi.PsiManager
import com.intellij.psi.PsiModifierListOwner
import com.intellij.psi.search.FileTypeIndex
import com.intellij.psi.search.GlobalSearchScopesCore
import com.intellij.psi.util.InheritanceUtil

/**
 * Spring services written in Java: controllers and their endpoints, JMS listeners and senders, HTTP clients, database
 * access and timers, recognised by annotations, supertypes and imported library classes. `@Configuration` classes only
 * wire beans, so imports alone do not give them a role.
 */
class JavaCodeFacts : CodeFactsProvider {
    override fun collect(project: Project, root: VirtualFile): List<CodeUnit> {
        val index = ProjectFileIndex.getInstance(project)
        val psi = PsiManager.getInstance(project)
        return FileTypeIndex.getFiles(JavaFileType.INSTANCE, GlobalSearchScopesCore.directoryScope(project, root, true))
            .filter { index.isInSourceContent(it) && !index.isInTestSourceContent(it) }
            .sortedBy { it.path }
            .mapNotNull { psi.findFile(it) as? PsiJavaFile }
            .flatMap { file -> file.classes.mapNotNull { unit(project, file, it) } }
    }

    private fun unit(project: Project, file: PsiJavaFile, cls: PsiClass): CodeUnit? {
        val imports = file.importList?.allImportStatements.orEmpty().mapNotNull { it.importReference?.qualifiedName }.toSet()
        val all = listOf(cls) + cls.allInnerClasses
        val methods = all.flatMap { it.methods.toList() }
        val roles = LinkedHashSet<Role>()
        if (all.any { c -> CONTROLLERS.any { c.hasAnnotation(it) } }) roles += Role.HTTP_IN
        if (all.any { c -> LISTENERS.any { InheritanceUtil.isInheritor(c, it) } } || methods.any { m -> JMS_LISTENER.any { m.hasAnnotation(it) } }) roles += Role.JMS_IN
        if (all.any { InheritanceUtil.isInheritor(it, SCHEDULING_CONFIGURER) } || methods.any { it.hasAnnotation(SCHEDULED) }) roles += Role.SCHEDULE
        if (all.any { c -> HTTP_INTERFACES.any { c.hasAnnotation(it) } }) roles += Role.HTTP_OUT
        if (all.any { InheritanceUtil.isInheritor(it, SPRING_DATA_REPOSITORY) }) roles += Role.SQL
        if (!cls.hasAnnotation(CONFIGURATION)) {
            if (imports.any { it in JMS_SENDERS }) roles += Role.JMS_OUT
            if (imports.any { it in HTTP_CLIENTS }) roles += Role.HTTP_OUT
            if (imports.any { it in DATABASE }) roles += Role.SQL
        }
        if (roles.isEmpty()) return null
        val endpoints = if (Role.HTTP_IN in roles) endpoints(project, cls) else emptyList()
        return CodeUnit(cls.qualifiedName ?: cls.name.orEmpty(), file.virtualFile, cls.nameIdentifier?.textOffset ?: cls.textOffset, roles, endpoints)
    }

    /** The endpoints of a controller; [Endpoint.offset] is the name of the method that serves each. */
    internal fun endpoints(project: Project, cls: PsiClass): List<Endpoint> {
        val bases = cls.getAnnotation(REQUEST_MAPPING)?.let { paths(project, it) }?.ifEmpty { null } ?: listOf("")
        return cls.methods.flatMap { m ->
            MAPPINGS.firstNotNullOfOrNull { (fqn, verb) -> m.getAnnotation(fqn)?.let { it to verb } }?.let { (a, verb) ->
                val method = verb ?: a.findAttributeValue("method")?.text?.substringAfterLast('.')?.trim('{', '}', ' ')?.ifEmpty { null } ?: "ANY"
                val subs = paths(project, a).ifEmpty { listOf("") }
                bases.flatMap { b -> subs.map { s -> Endpoint(method, join(b, s), m.nameIdentifier?.textOffset ?: m.textOffset) } }
            }.orEmpty()
        }.distinctBy { it.method to it.path }
    }

    private fun paths(project: Project, a: PsiAnnotation): List<String> {
        val v = a.findDeclaredAttributeValue("value") ?: a.findDeclaredAttributeValue("path") ?: return emptyList()
        return values(v).mapNotNull { constant(project, it) }
    }

    private fun values(v: PsiAnnotationMemberValue): List<PsiAnnotationMemberValue> =
        if (v is PsiArrayInitializerMemberValue) v.initializers.toList() else listOf(v)

    private fun constant(project: Project, v: PsiAnnotationMemberValue): String? =
        (v as? PsiExpression)?.let { JavaPsiFacade.getInstance(project).constantEvaluationHelper.computeConstantExpression(it) as? String }

    private fun join(a: String, b: String) = ("/" + listOf(a, b).joinToString("/") { it.trim('/') }.trim('/')).let { if (it == "/") "/" else it }

    private fun PsiModifierListOwner.getAnnotation(fqn: String) = modifierList?.findAnnotation(fqn)

    private companion object {
        const val CONFIGURATION = "org.springframework.context.annotation.Configuration"
        const val REQUEST_MAPPING = "org.springframework.web.bind.annotation.RequestMapping"
        const val SCHEDULED = "org.springframework.scheduling.annotation.Scheduled"
        const val SCHEDULING_CONFIGURER = "org.springframework.scheduling.annotation.SchedulingConfigurer"
        const val SPRING_DATA_REPOSITORY = "org.springframework.data.repository.Repository"
        val CONTROLLERS = listOf("org.springframework.web.bind.annotation.RestController", "org.springframework.stereotype.Controller")
        val LISTENERS = listOf(
            "jakarta.jms.MessageListener", "javax.jms.MessageListener",
            "org.springframework.jms.listener.SessionAwareMessageListener",
        )
        val JMS_LISTENER = listOf("org.springframework.jms.annotation.JmsListener")
        val HTTP_INTERFACES = listOf("org.springframework.cloud.openfeign.FeignClient", "org.springframework.web.service.annotation.HttpExchange")
        val JMS_SENDERS = setOf(
            "org.springframework.jms.core.JmsTemplate", "org.springframework.jms.core.JmsMessagingTemplate",
            "org.springframework.jms.core.JmsOperations", "org.springframework.jms.core.JmsClient",
        )
        val HTTP_CLIENTS = setOf(
            "org.springframework.web.client.RestClient", "org.springframework.web.client.RestTemplate",
            "org.springframework.web.reactive.function.client.WebClient", "java.net.http.HttpClient", "okhttp3.OkHttpClient",
        )
        val DATABASE = setOf(
            "org.springframework.jdbc.core.JdbcTemplate", "org.springframework.jdbc.core.simple.JdbcClient",
            "org.springframework.jdbc.core.namedparam.NamedParameterJdbcTemplate", "jakarta.persistence.EntityManager",
            "javax.persistence.EntityManager", "org.jooq.DSLContext",
        )
        val MAPPINGS = listOf(
            "org.springframework.web.bind.annotation.GetMapping" to "GET",
            "org.springframework.web.bind.annotation.PostMapping" to "POST",
            "org.springframework.web.bind.annotation.PutMapping" to "PUT",
            "org.springframework.web.bind.annotation.DeleteMapping" to "DELETE",
            "org.springframework.web.bind.annotation.PatchMapping" to "PATCH",
            REQUEST_MAPPING to null,
        )
    }
}
