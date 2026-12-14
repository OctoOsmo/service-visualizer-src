package app.osmosoft.servicevisualizer

import com.intellij.openapi.project.Project
import com.intellij.openapi.vfs.VirtualFile
import com.intellij.psi.PsiClass
import com.intellij.psi.search.GlobalSearchScopesCore
import com.intellij.psi.util.InheritanceUtil
import org.jetbrains.uast.UClass
import org.jetbrains.uast.UFile
import org.jetbrains.uast.toUElementOfType

/**
 * Spring services written in Java or Kotlin: controllers and their endpoints, JMS listeners and senders, HTTP clients,
 * database access and timers, recognised by annotations, supertypes and imported library classes. `@Configuration`
 * classes only wire beans, so imports alone do not give them a role.
 */
class JvmCodeFacts : CodeFactsProvider {
    override fun collect(project: Project, root: VirtualFile): List<CodeUnit> =
        Jvm.sourceFiles(project, GlobalSearchScopesCore.directoryScope(project, root, true)).flatMap { file ->
            val u = file.toUElementOfType<UFile>() ?: return@flatMap emptyList()
            val imports = u.imports.mapNotNull { (it.resolve() as? PsiClass)?.qualifiedName ?: it.importReference?.asRenderString() }.toSet()
            u.classes.mapNotNull { unit(file.virtualFile, it, imports) }
        }

    private fun unit(file: VirtualFile, cls: UClass, imports: Set<String>): CodeUnit? {
        val all = withInner(cls)
        val psi = all.map { it.javaPsi }
        val methods = all.flatMap { it.methods.toList() }
        val roles = LinkedHashSet<Role>()
        if (all.any { Jvm.isController(it) }) roles += Role.HTTP_IN
        if (psi.any { c -> LISTENERS.any { InheritanceUtil.isInheritor(c, it) } } || methods.any { Jvm.has(it, JMS_LISTENER) }) roles += Role.JMS_IN
        if (psi.any { InheritanceUtil.isInheritor(it, SCHEDULING_CONFIGURER) } || methods.any { Jvm.has(it, SCHEDULED) }) roles += Role.SCHEDULE
        if (all.any { c -> HTTP_INTERFACES.any { Jvm.has(c, it) } }) roles += Role.HTTP_OUT
        if (psi.any { InheritanceUtil.isInheritor(it, SPRING_DATA_REPOSITORY) }) roles += Role.SQL
        if (!Jvm.has(cls, CONFIGURATION)) {
            if (imports.any { it in JMS_SENDERS }) roles += Role.JMS_OUT
            if (imports.any { it in HTTP_CLIENTS }) roles += Role.HTTP_OUT
            if (imports.any { it in DATABASE }) roles += Role.SQL
        }
        if (roles.isEmpty()) return null
        val endpoints = if (Role.HTTP_IN in roles) all.flatMap { Jvm.endpoints(it) }.map { it.second } else emptyList()
        return CodeUnit(cls.qualifiedName ?: cls.javaPsi.name.orEmpty(), file, Jvm.offset(cls.sourcePsi), roles, endpoints)
    }

    private fun withInner(c: UClass): List<UClass> = listOf(c) + c.innerClasses.flatMap { withInner(it) }

    private companion object {
        const val CONFIGURATION = "org.springframework.context.annotation.Configuration"
        const val SCHEDULED = "org.springframework.scheduling.annotation.Scheduled"
        const val SCHEDULING_CONFIGURER = "org.springframework.scheduling.annotation.SchedulingConfigurer"
        const val SPRING_DATA_REPOSITORY = "org.springframework.data.repository.Repository"
        const val JMS_LISTENER = "org.springframework.jms.annotation.JmsListener"
        val LISTENERS = listOf("jakarta.jms.MessageListener", "javax.jms.MessageListener", "org.springframework.jms.listener.SessionAwareMessageListener")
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
    }
}
