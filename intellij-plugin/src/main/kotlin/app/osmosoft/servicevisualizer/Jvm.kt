package app.osmosoft.servicevisualizer

import com.intellij.ide.highlighter.JavaFileType
import com.intellij.openapi.fileTypes.FileTypeManager
import com.intellij.openapi.project.Project
import com.intellij.openapi.roots.ProjectFileIndex
import com.intellij.psi.PsiClassOwner
import com.intellij.psi.PsiCompiledElement
import com.intellij.psi.PsiElement
import com.intellij.psi.PsiFile
import com.intellij.psi.PsiManager
import com.intellij.psi.PsiNameIdentifierOwner
import com.intellij.psi.search.FileTypeIndex
import com.intellij.psi.search.GlobalSearchScope
import org.jetbrains.uast.UAnnotated
import org.jetbrains.uast.UAnnotation
import org.jetbrains.uast.UCallExpression
import org.jetbrains.uast.UClass
import org.jetbrains.uast.UExpression
import org.jetbrains.uast.UFile
import org.jetbrains.uast.UMethod
import org.jetbrains.uast.UastCallKind
import org.jetbrains.uast.toUElementOfType

/**
 * Java and Kotlin code through UAST, the tree IntelliJ builds for both: the files of a project, Spring's annotations and
 * the endpoints of controllers, the same for either language (Kotlin needs the IDE's Kotlin plugin, bundled in IntelliJ).
 */
internal object Jvm {
    /** Frameworks the flow runs through but that are not the service's own code, even when their sources are in the project. */
    val FRAMEWORKS = listOf("java.", "javax.", "jakarta.", "kotlin.", "kotlinx.", "org.springframework.", "okhttp3.", "org.jooq.", "software.amazon.awssdk.", "com.amazonaws.")

    const val REQUEST_MAPPING = "org.springframework.web.bind.annotation.RequestMapping"
    val CONTROLLERS = listOf("org.springframework.web.bind.annotation.RestController", "org.springframework.stereotype.Controller")
    val MAPPINGS = listOf(
        "org.springframework.web.bind.annotation.GetMapping" to "GET",
        "org.springframework.web.bind.annotation.PostMapping" to "POST",
        "org.springframework.web.bind.annotation.PutMapping" to "PUT",
        "org.springframework.web.bind.annotation.DeleteMapping" to "DELETE",
        "org.springframework.web.bind.annotation.PatchMapping" to "PATCH",
        REQUEST_MAPPING to null,
    )

    /** Java and Kotlin files of the main (not test) sources under [scope], frameworks left out, in path order. */
    fun sourceFiles(project: Project, scope: GlobalSearchScope = GlobalSearchScope.projectScope(project)): List<PsiFile> {
        val index = ProjectFileIndex.getInstance(project)
        val psi = PsiManager.getInstance(project)
        val types = listOfNotNull(JavaFileType.INSTANCE, FileTypeManager.getInstance().findFileTypeByName("Kotlin"))
        return types.flatMap { FileTypeIndex.getFiles(it, scope) }
            .filter { index.isInSourceContent(it) && !index.isInTestSourceContent(it) }
            .distinct()
            .sortedBy { it.path }
            .mapNotNull { psi.findFile(it) }
            .filter { !framework(it) }
    }

    /** Every class of [files], nested ones included. */
    fun classes(files: List<PsiFile>): List<UClass> =
        files.mapNotNull { it.toUElementOfType<UFile>() }.flatMap { f -> f.classes.flatMap { withInner(it) } }

    private fun withInner(c: UClass): List<UClass> = listOf(c) + c.innerClasses.flatMap { withInner(it) }

    fun framework(file: PsiFile?): Boolean {
        val pkg = (file as? PsiClassOwner)?.packageName.orEmpty() + "."
        return FRAMEWORKS.any { pkg.startsWith(it) }
    }

    fun has(e: UAnnotated, fqn: String) = e.findAnnotation(fqn) != null

    fun isController(c: UClass) = CONTROLLERS.any { has(c, it) }

    /** The endpoints of a controller, each with the method that serves it. */
    fun endpoints(cls: UClass): List<Pair<UMethod, Endpoint>> {
        if (!isController(cls)) return emptyList()
        val bases = cls.findAnnotation(REQUEST_MAPPING)?.let { paths(it) }?.ifEmpty { null } ?: listOf("")
        return cls.methods.flatMap { m ->
            MAPPINGS.firstNotNullOfOrNull { (fqn, verb) -> m.findAnnotation(fqn)?.let { it to verb } }?.let { (a, verb) ->
                val method = verb ?: a.findDeclaredAttributeValue("method")?.sourcePsi?.text
                    ?.substringAfterLast('.')?.trim('{', '}', '[', ']', ' ')?.ifEmpty { null } ?: "ANY"
                val subs = paths(a).ifEmpty { listOf("") }
                bases.flatMap { b -> subs.map { s -> m to Endpoint(method, join(b, s), offset(m.sourcePsi)) } }
            }.orEmpty()
        }.distinctBy { it.second.method to it.second.path }
    }

    private fun paths(a: UAnnotation): List<String> =
        (a.findDeclaredAttributeValue("value") ?: a.findDeclaredAttributeValue("path"))?.let { strings(it) }.orEmpty()

    /** The string constants of an annotation value: one, or each of an array (`{…}` in Java, `[…]` or `arrayOf(…)` in Kotlin). */
    fun strings(e: UExpression): List<String> =
        if (e is UCallExpression && (e.kind == UastCallKind.NESTED_ARRAY_INITIALIZER || e.methodName == "arrayOf")) e.valueArguments.flatMap { strings(it) }
        else listOfNotNull(e.evaluate() as? String)

    fun string(a: UAnnotation?, vararg names: String): String? =
        a?.let { names.firstNotNullOfOrNull { n -> a.findDeclaredAttributeValue(n)?.let { strings(it).firstOrNull() } } }

    private fun join(a: String, b: String) = ("/" + listOf(a, b).joinToString("/") { it.trim('/') }.trim('/')).let { if (it == "/") "/" else plain(it) }

    /** A path variable without its regex, as people write it: `{id:[0-9a-f]{8}}` is `{id}`. */
    internal fun plain(path: String) = buildString {
        var depth = 0
        var skip = false
        for (c in path) {
            when {
                c == '{' -> if (depth++ == 0) append(c).also { skip = false }
                c == '}' && depth > 0 -> if (--depth == 0) append(c)
                depth == 0 -> append(c)
                depth == 1 && c == ':' -> skip = true
                depth == 1 && !skip -> append(c)
            }
        }
    }

    /** Where code of [e] is, in the file the user edits (a Kotlin function, not its Java view). */
    fun source(e: PsiElement?): PsiElement? = if (e == null || compiled(e)) e else e.navigationElement ?: e

    /**
     * Code read from a `.class` file (a library's, the JDK's), Java or Kotlin: its navigation element is its sources, found
     * or decompiled; slow, and never needed.
     */
    fun compiled(e: PsiElement): Boolean =
        // Not "a compiled file": the project's own Kotlin is seen from Java through such a file too (its file is the .kt).
        e is PsiCompiledElement || e.containingFile?.virtualFile?.extension == "class"

    fun url(e: PsiElement?): String? = source(e)?.containingFile?.virtualFile?.url

    /** The offset of [e]'s name, or of [e]. */
    fun offset(e: PsiElement?): Int {
        val s = source(e) ?: return 0
        return (s as? PsiNameIdentifierOwner)?.nameIdentifier?.textOffset ?: s.textOffset
    }

    fun isKotlin(e: PsiElement?) = source(e)?.language?.id == "kotlin"
}
