package app.osmosoft.servicevisualizer

import com.intellij.openapi.application.ReadAction
import com.intellij.openapi.progress.ProcessCanceledException
import com.intellij.psi.JavaPsiFacade
import com.intellij.psi.search.GlobalSearchScope
import com.intellij.testFramework.PsiTestUtil
import com.intellij.testFramework.fixtures.BasePlatformTestCase
import com.intellij.util.PathUtil
import java.io.File

/** Calls walked twice, methods overridden in the project, too many implementations, library code, tracer errors. */
class TraceEdgeCasesTest : BasePlatformTestCase() {
    override fun setUp() {
        super.setUp()
        annotation("org.springframework.web.bind.annotation", "RestController")
        annotation("org.springframework.web.bind.annotation", "PostMapping", "String[] value() default {};")
        lib("java/lang/String.java", "package java.lang; public final class String {}")
        lib("org/springframework/data/repository/Repository.java", "package org.springframework.data.repository; public interface Repository<T, ID> {}")
        lib(
            "org/springframework/data/repository/CrudRepository.java",
            "package org.springframework.data.repository; public interface CrudRepository<T, ID> extends Repository<T, ID> { <S extends T> S save(S e); }",
        )
        src("demo/Repo.java", "package demo; public interface Repo extends org.springframework.data.repository.CrudRepository<String, String> {}")
    }

    private fun trace(controller: String): Trace {
        src("demo/Web.java", controller)
        return ReadAction.compute<Trace, RuntimeException> {
            val tracer = JvmFlowTracer()
            val entry = tracer.entries(project).single()
            tracer.trace(project, entry.pointer.element!!)!!
        }
    }

    private fun Trace.toDatabase() = steps.filter { it.to == "db" }

    fun testAMethodWalkedAsAStepIsNotWalkedAgainInsideItsClass() {
        src(
            "demo/Svc.java",
            """
            package demo;
            public class Svc {
                private final Repo repo;
                public Svc(Repo repo) { this.repo = repo; }
                public void b() { repo.save("x"); }
                public void a() { b(); }
            }
            """,
        )
        val t = trace(WEB.format("svc.b(); svc.a();"))
        assertEquals("b()'s save is one step, not one per way to b()", 1, t.toDatabase().size)
    }

    fun testAMethodWalkedInsideItsClassIsAStepAsBeforeWhenCalledAgain() {
        src(
            "demo/Svc.java",
            """
            package demo;
            public class Svc {
                private final Repo repo;
                public Svc(Repo repo) { this.repo = repo; }
                public void b() { repo.save("x"); }
                public void a() { b(); }
            }
            """,
        )
        val t = trace(WEB.format("svc.a(); svc.b();"))
        assertEquals(1, t.toDatabase().size)
        val again = t.steps.last { it.method == "b()" }
        assertEquals("the second b() points at what b() did the first time", t.steps.first { it.to == "demo.Repo" }.n, again.again)
    }

    fun testFollowsAnOverrideOfAMethodWithABody() {
        src(
            "demo/Svc.java",
            """
            package demo;
            public class Svc {
                public void handle() { }
            }
            """,
        )
        src(
            "demo/OrderSvc.java",
            """
            package demo;
            public class OrderSvc extends Svc {
                private final Repo repo;
                public OrderSvc(Repo repo) { this.repo = repo; }
                @Override public void handle() { repo.save("x"); }
            }
            """,
        )
        src(
            "demo/OtherSvc.java",
            """
            package demo;
            public class OtherSvc extends Svc {
                private final Repo repo;
                public OtherSvc(Repo repo) { this.repo = repo; }
                @Override public void handle() { repo.save("y"); }
            }
            """,
        )
        val t = trace(WEB.format("svc.handle();"))
        val ids = t.nodes.map { it.id }
        assertTrue(ids.toString(), "demo.Svc" in ids && "demo.OrderSvc" in ids && "demo.OtherSvc" in ids)
        assertFalse("not truncated: two overrides are well under the limit", t.truncated)
    }

    fun testAnOverrideIsNarrowedToTheReceiversClass() {
        src("demo/Svc.java", "package demo; public class Svc { public void handle() { } }")
        src(
            "demo/OrderSvc.java",
            """
            package demo;
            public class OrderSvc extends Svc {
                private final Repo repo;
                public OrderSvc(Repo repo) { this.repo = repo; }
                @Override public void handle() { repo.save("x"); }
            }
            """,
        )
        src("demo/OtherSvc.java", "package demo; public class OtherSvc extends Svc { @Override public void handle() { } }")
        val t = trace(WEB.format("svc.handle();").replace("Svc svc", "OrderSvc svc"))
        val ids = t.nodes.map { it.id }
        assertTrue(ids.toString(), "demo.OrderSvc" in ids)
        assertFalse(ids.toString(), "demo.OtherSvc" in ids)
    }

    fun testSaysWhenSomeImplementationsAreNotShown() {
        src("demo/Svc.java", "package demo; public interface Svc { void handle(); }")
        for (i in 1..8) src("demo/Rule$i.java", "package demo; public class Rule$i implements Svc { public void handle() { } }")
        val t = trace(WEB.format("svc.handle();"))
        assertEquals(JvmFlowTracer.MAX_IMPLEMENTATIONS, t.nodes.count { it.id.startsWith("demo.Rule") })
        assertTrue(t.truncated)
        assertTrue(t.steps.joinToString { it.note.orEmpty() }, t.steps.any { it.note.orEmpty().contains("+2 more implementations not shown") })
    }

    fun testLibraryCodeIsNotTheProjectsAndItsSourcesAreNotLookedFor() {
        val stdlib = File(PathUtil.getJarPathForClass(KotlinVersion::class.java))
        PsiTestUtil.addLibrary(myFixture.module, "kotlin-stdlib", stdlib.parent, stdlib.name)
        try {
            ReadAction.run<RuntimeException> {
                val cls = JavaPsiFacade.getInstance(project).findClass("kotlin.KotlinVersion", GlobalSearchScope.allScope(project))!!
                // Kotlin's compiled classes are decompiled Kotlin (not a PsiCompiledElement): still a .class file.
                assertTrue(Jvm.compiled(cls))
                assertSame("a compiled class is its own source", cls, Jvm.source(cls))
                assertFalse(JvmFlowTracer.inProject(project, cls))
                assertFalse(JvmFlowTracer.inProject(project, cls.methods.first()))
            }
        } finally {
            com.intellij.openapi.roots.ModuleRootManager.getInstance(myFixture.module).orderEntries
                .filterIsInstance<com.intellij.openapi.roots.LibraryOrderEntry>()
                .filter { it.libraryName == "kotlin-stdlib" }
                .mapNotNull { it.library }
                .forEach { PsiTestUtil.removeLibrary(myFixture.module, it) }
        }
    }

    fun testATracerErrorIsReturnedNotLeftHanging() {
        val failed = FlowTracePanel.guarded<String> { throw IllegalStateException("broken UAST") }
        assertEquals("broken UAST", failed.exceptionOrNull()?.message)
        assertEquals("fine", FlowTracePanel.guarded { "fine" }.getOrNull())
        try {
            FlowTracePanel.guarded<String> { throw ProcessCanceledException() }
            fail("a cancellation goes on up")
        } catch (_: ProcessCanceledException) {
        }
    }

    private fun annotation(pkg: String, name: String, body: String = "") =
        lib("${pkg.replace('.', '/')}/$name.java", "package $pkg; public @interface $name { $body }")

    private fun lib(path: String, text: String) = myFixture.addFileToProject("src/main/java/$path", text)

    private fun src(path: String, text: String) = myFixture.addFileToProject("src/main/java/$path", text.trimIndent())

    private companion object {
        val WEB = """
            package demo;
            import org.springframework.web.bind.annotation.*;
            @RestController
            public class Web {
                private final Svc svc;
                public Web(Svc svc) { this.svc = svc; }
                @PostMapping("/go") public void go() { %s }
            }
        """.trimIndent()
    }
}
