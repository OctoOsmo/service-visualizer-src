package io.github.octoosmo.servicevisualizer

import com.google.gson.JsonParser
import com.intellij.openapi.application.ReadAction
import com.intellij.testFramework.fixtures.BasePlatformTestCase

class CodeCheckTest : BasePlatformTestCase() {
    fun testFindsCodeTheDiagramMisses() {
        stub("org.springframework.web.bind.annotation", "RestController")
        stub("org.springframework.web.bind.annotation", "RequestMapping", "String[] value() default {};")
        stub("org.springframework.web.bind.annotation", "GetMapping", "String[] value() default {};")
        stub("org.springframework.web.bind.annotation", "PostMapping", "String[] value() default {};")
        myFixture.addFileToProject("src/main/java/jakarta/jms/MessageListener.java", "package jakarta.jms; public interface MessageListener {}")
        myFixture.addFileToProject("src/main/java/org/springframework/jms/core/JmsTemplate.java", "package org.springframework.jms.core; public class JmsTemplate {}")
        myFixture.addFileToProject(
            "src/main/java/demo/web/OrderController.java",
            """
            package demo.web;
            import org.springframework.web.bind.annotation.*;
            @RestController @RequestMapping("/api")
            public class OrderController {
                static final String ORDERS = "/orders/";
                @GetMapping(ORDERS + "{id}") public String get() { return ""; }
                @PostMapping("/report") public void report() {}
            }
            """.trimIndent(),
        )
        myFixture.addFileToProject("src/main/java/demo/jms/OrderListener.java", "package demo.jms; public class OrderListener implements jakarta.jms.MessageListener {}")
        myFixture.addFileToProject(
            "src/main/java/demo/jms/Sender.java",
            "package demo.jms; import org.springframework.jms.core.JmsTemplate; public class Sender { JmsTemplate t; }",
        )
        val model = JsonParser.parseString(
            """
            {"service": {"id": "demo", "label": "Demo"},
             "nodes": [
               {"id": "api", "label": "Order API", "summary": "GET orders by id", "source": "web/OrderController.java"},
               {"id": "in", "label": "Order listener", "source": "jms/OrderListener.java, jms/Gone.java"}
             ],
             "links": [{"from": "in", "to": "api", "label": "notifies"}]}
            """.trimIndent(),
        ).asJsonObject
        val root = myFixture.findFileInTempDir(".")

        val found = ReadAction.compute<List<Finding>, RuntimeException> {
            CodeCheck.run("demo", model, SourceIndex(root), JavaCodeFacts().collect(project, root).filter { it.name.startsWith("demo.") }, emptyList())
        }

        assertEquals(
            listOf(
                Finding.Kind.NOT_ON_DIAGRAM to "Sender",
                Finding.Kind.ENDPOINT to "POST /api/report",
                Finding.Kind.MISSING_SOURCE to "jms/Gone.java",
            ),
            found.map { it.kind to it.text }.sortedBy { it.first },
        )
    }

    fun testMentionsTheLastFixedSegmentAsAWord() {
        assertTrue(CodeCheck.mentions("serves /api/orders/{id}/items", "/api/orders/{id}/items"))
        assertTrue(CodeCheck.mentions("Lists the Routes of a wave", "/api/routes/{id}"))
        assertFalse(CodeCheck.mentions("route-planner", "/api/route"))
        assertFalse(CodeCheck.mentions("reports", "/api/report"))
        assertTrue(CodeCheck.mentions("anything", "/{id}"))
    }

    fun testKeepsPackagesNamedLikeBuildOutput() {
        myFixture.addFileToProject("src/main/scala/demo/bin/BinStream.scala", "")
        myFixture.addFileToProject("bin/demo/bin/Stale.scala", "")
        myFixture.addFileToProject("target/scala/demo/bin/Stale.scala", "")
        val index = ReadAction.compute<SourceIndex, RuntimeException> { SourceIndex(myFixture.findFileInTempDir(".")) }

        assertEquals(listOf("BinStream.scala"), index.resolve("bin/BinStream.scala").map { it.name })
        assertEquals(emptyList<String>(), index.resolve("bin/Stale.scala").map { it.name })
    }

    private fun stub(pkg: String, name: String, body: String = "") =
        myFixture.addFileToProject("src/main/java/${pkg.replace('.', '/')}/$name.java", "package $pkg; public @interface $name { $body }")
}
