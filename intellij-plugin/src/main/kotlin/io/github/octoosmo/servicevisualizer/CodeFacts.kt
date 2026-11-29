package io.github.octoosmo.servicevisualizer

import com.intellij.openapi.extensions.ExtensionPointName
import com.intellij.openapi.project.Project
import com.intellij.openapi.vfs.VirtualFile

/** What a class does at the service's edge, as the IDE's code analysis sees it. */
enum class Role(val text: String) {
    HTTP_IN("HTTP endpoints"),
    JMS_IN("JMS listener"),
    JMS_OUT("JMS sender"),
    HTTP_OUT("HTTP client"),
    SQL("database access"),
    SCHEDULE("timer"),
}

data class Endpoint(val method: String, val path: String, val offset: Int)

/** A class of the service that talks to the outside or runs on a timer. */
data class CodeUnit(val name: String, val file: VirtualFile, val offset: Int, val roles: Set<Role>, val endpoints: List<Endpoint> = emptyList())

/** Finds the [CodeUnit]s of a repo; one per language (Java for now). Runs in a read action, in smart mode. */
interface CodeFactsProvider {
    fun collect(project: Project, root: VirtualFile): List<CodeUnit>

    companion object {
        val EP = ExtensionPointName<CodeFactsProvider>("io.github.octoosmo.service-visualizer.codeFacts")
    }
}
