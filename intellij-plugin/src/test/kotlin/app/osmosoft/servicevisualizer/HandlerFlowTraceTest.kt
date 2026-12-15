package app.osmosoft.servicevisualizer

import com.intellij.openapi.application.ReadAction
import com.intellij.testFramework.PsiTestUtil
import com.intellij.testFramework.fixtures.BasePlatformTestCase
import com.intellij.util.PathUtil
import java.io.File

/** Code without Spring: a chat bot whose flows start in handler lambdas given to a library, and a worker. */
class HandlerFlowTraceTest : BasePlatformTestCase() {
    override fun setUp() {
        super.setUp()
        val stdlib = File(PathUtil.getJarPathForClass(KotlinVersion::class.java))
        PsiTestUtil.addLibrary(myFixture.module, "kotlin-stdlib", stdlib.parent, stdlib.name)
        // The bot library, compiled: a jar in real projects, not the project's own code.
        val out = java.nio.file.Files.createTempDirectory("botlib")
        val src = out.resolve("tg").also { java.nio.file.Files.createDirectories(it) }
        java.nio.file.Files.writeString(src.resolve("Handler.java"), "package tg; public interface Handler { void handle(); }")
        java.nio.file.Files.writeString(
            src.resolve("Dispatcher.java"),
            "package tg; public class Dispatcher { public void command(String name, Handler h) {} public void pollAnswer(Handler h) {} public void message(Handler h) {} }",
        )
        val javac = javax.tools.ToolProvider.getSystemJavaCompiler()
        assertEquals(0, javac.run(null, null, null, "-d", out.toString(), src.resolve("Handler.java").toString(), src.resolve("Dispatcher.java").toString()))
        com.intellij.openapi.vfs.LocalFileSystem.getInstance().refreshAndFindFileByNioFile(out)
        PsiTestUtil.addLibrary(myFixture.module, "botlib", out.toString(), ".")
        myFixture.addFileToProject(
            "src/main/kotlin/demo/bot/BotFactory.kt",
            """
            package demo.bot
            import tg.Dispatcher
            import demo.service.LineupService
            fun createBot(lineup: LineupService, d: Dispatcher) {
                d.command("lineup") { lineup.show() }
                d.command("ping") {}
                d.pollAnswer { lineup.vote() }
                d.message {}
            }
            """.trimIndent(),
        )
        myFixture.addFileToProject(
            "src/main/kotlin/demo/service/LineupService.kt",
            """
            package demo.service
            class LineupService(private val repo: Repo) {
                fun show() = repo.players()
                fun vote() = repo.save()
            }
            class Repo { fun players(): List<String> = emptyList(); fun save() {} }
            """.trimIndent(),
        )
        myFixture.addFileToProject("src/main/kotlin/demo/service/UnpinWorker.kt", "package demo.service\nclass UnpinWorker(private val repo: Repo) { fun start() = repo.save() }")
    }

    override fun tearDown() {
        try {
            // The light project lives on between tests: take the libraries away again.
            com.intellij.openapi.roots.ModuleRootManager.getInstance(myFixture.module).orderEntries
                .filterIsInstance<com.intellij.openapi.roots.LibraryOrderEntry>()
                .filter { it.libraryName in setOf("botlib", "kotlin-stdlib") }
                .mapNotNull { it.library }
                .forEach { PsiTestUtil.removeLibrary(myFixture.module, it) }
        } finally {
            super.tearDown()
        }
    }

    fun testFindsHandlersAndPicksTheOneAFlowNames() {
        ReadAction.run<RuntimeException> {
            val file = myFixture.findFileInTempDir("src/main/kotlin/demo/bot/BotFactory.kt")
            val starts = JvmFlowTracer().startsIn(project, listOf(file))
            val handlers = starts.filter { it.kind == "handler" }.map { it.label }
            assertTrue(handlers.toString(), handlers.containsAll(listOf("command(\"lineup\")", "command(\"ping\")", "pollAnswer", "message")))
            fun named(text: String) = starts.map { it to BusinessFlows.score(it, text) }.filter { it.second > 0 }.maxByOrNull { it.second }?.first?.label
            assertEquals("command(\"lineup\")", named("Игрок пишет /lineup или «бот, кто играет»."))
            assertEquals("pollAnswer", named("Апдейт poll_answer приходит через getUpdates."))
            // "message" is too common a word to name the handler.
            assertNull(named("Бот отвечает на сообщение message."))
        }
    }

    fun testTracesFromAHandler() {
        val trace = ReadAction.compute<Trace, RuntimeException> {
            val file = myFixture.findFileInTempDir("src/main/kotlin/demo/bot/BotFactory.kt")
            val lineup = JvmFlowTracer().startsIn(project, listOf(file)).first { it.label == "command(\"lineup\")" }
            JvmFlowTracer().trace(project, lineup.pointer.element!!)!!
        }
        val name = trace.nodes.associate { it.id to it.label }
        assertEquals("command(\"lineup\")", trace.entry)
        // Only the handler's body: not the other handlers of the same method.
        assertEquals(
            listOf("1 BotFactoryKt -> LineupService show() call", "2 LineupService -> Repo players() call"),
            trace.steps.map { s -> "${s.n} ${name[s.from]} -> ${name[s.to]} ${s.method} ${s.type}" },
        )
    }

    fun testTheCaretInAHandlerTracesThatHandler() {
        ReadAction.run<RuntimeException> {
            val psi = myFixture.findFileInTempDir("src/main/kotlin/demo/bot/BotFactory.kt").let { psiManager.findFile(it)!! }
            val at = psi.text.indexOf("lineup.vote")
            assertEquals("pollAnswer", JvmFlowTracer().entryAt(psi.findElementAt(at)!!)?.label)
        }
    }

    fun testGoesUpFromAKotlinMethodToTheHandlerThatCallsIt() {
        ReadAction.run<RuntimeException> {
            val cls = com.intellij.psi.JavaPsiFacade.getInstance(project).findClass("demo.service.LineupService", com.intellij.psi.search.GlobalSearchScope.projectScope(project))!!
            val tracer = JvmFlowTracer()
            assertEquals(listOf("command(\"lineup\")"), tracer.entriesReaching(project, cls.findMethodsByName("show", false)[0]).map { it.label })
            assertEquals(listOf("pollAnswer"), tracer.entriesReaching(project, cls.findMethodsByName("vote", false)[0]).map { it.label })
            // Repo.save() is reached from the poll handler and from the worker, which nothing calls: only the handler.
            val repo = com.intellij.psi.JavaPsiFacade.getInstance(project).findClass("demo.service.Repo", com.intellij.psi.search.GlobalSearchScope.projectScope(project))!!
            assertEquals(listOf("pollAnswer"), tracer.entriesReaching(project, repo.findMethodsByName("save", false)[0]).map { it.label })
        }
    }

    fun testAWorkerStartsInItsOnlyMethod() {
        ReadAction.run<RuntimeException> {
            val file = myFixture.findFileInTempDir("src/main/kotlin/demo/service/UnpinWorker.kt")
            assertEquals(listOf("UnpinWorker.start()"), JvmFlowTracer().startsIn(project, listOf(file)).map { it.label })
        }
    }
}
