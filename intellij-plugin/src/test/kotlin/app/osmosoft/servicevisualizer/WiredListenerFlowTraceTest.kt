package app.osmosoft.servicevisualizer

import com.intellij.openapi.application.ReadAction
import com.intellij.psi.JavaPsiFacade
import com.intellij.psi.PsiMethod
import com.intellij.psi.search.GlobalSearchScope
import com.intellij.testFramework.fixtures.BasePlatformTestCase

/** One listener class of the project, made in a configuration once per queue, each time with its own handler. */
class WiredListenerFlowTraceTest : BasePlatformTestCase() {
    override fun setUp() {
        super.setUp()
        lib("java/lang/String.java", "package java.lang; public final class String {}")
        lib("jakarta/jms/Message.java", "package jakarta.jms; public interface Message {}")
        lib(
            "org/springframework/jms/listener/SessionAwareMessageListener.java",
            "package org.springframework.jms.listener; public interface SessionAwareMessageListener<M> { void onMessage(M m); }",
        )
        src(
            "demo/messaging/JsonListener.java",
            """
            package demo.messaging;
            import jakarta.jms.Message;
            final class JsonListener<T> implements org.springframework.jms.listener.SessionAwareMessageListener<Message> {
                private final String queue; private final Handler<T> handler;
                JsonListener(String queue, Handler<T> handler) { this.queue = queue; this.handler = handler; }
                @Override public void onMessage(Message message) { handler.handle(null); }
                interface Handler<T> { void handle(T payload); }
            }
            """,
        )
        src(
            "demo/messaging/CreateHandler.java",
            """
            package demo.messaging;
            class CreateHandler implements JsonListener.Handler<String> {
                private demo.service.Assignments assignments;
                public void handle(String payload) { assignments.create(); }
            }
            """,
        )
        src(
            "demo/messaging/Props.java",
            "package demo.messaging; class Props { String createQueue() { return null; } }",
        )
        src(
            "demo/messaging/Wiring.java",
            """
            package demo.messaging;
            class Wiring {
                Object createListener(Props props, CreateHandler handler) {
                    String queue = props.createQueue();
                    return new JsonListener<String>(queue, handler);
                }
                Object logListener(demo.service.GridEvents grid) {
                    return new JsonListener<String>("autostore.log", (event) -> grid.handle(event));
                }
            }
            """,
        )
        src(
            "demo/service/GridEvents.java",
            "package demo.service; public class GridEvents { public void handle(String e) { binAtPort(e); } void binAtPort(String e) {} }",
        )
        src("demo/service/Assignments.java", "package demo.service; public class Assignments { public void create() {} }")
    }

    fun testEachQueueIsAnEntryWithItsOwnHandler() {
        ReadAction.run<RuntimeException> {
            val tracer = JvmFlowTracer()
            val entries = tracer.entries(project).filter { it.kind == "jms" }
            // The queue's constant, or the property it is read from; not the one onMessage of the class.
            assertEquals(listOf("JMS createQueue", "JMS autostore.log"), entries.map { it.label })
            // Where their code is: the handler's, which the diagram's elements name, not the configuration.
            assertEquals(listOf(listOf("CreateHandler.java"), listOf("GridEvents.java")), entries.map { e -> e.files.map { it.name } })

            fun steps(label: String): List<String> {
                val trace = tracer.trace(project, entries.first { it.label == label }.pointer.element!!)!!
                val name = trace.nodes.associate { it.id to it.label }
                return trace.steps.map { "${name[it.from]} -> ${name[it.to]} ${it.method}" }
            }
            assertEquals(listOf("JsonListener -> CreateHandler handle()", "CreateHandler -> Assignments create()"), steps("JMS createQueue"))
            assertEquals(listOf("JsonListener -> Wiring handle()", "Wiring -> GridEvents handle()"), steps("JMS autostore.log"))
        }
    }

    fun testAMethodOfAHandlerIsReachedFromItsQueueOnly() {
        ReadAction.run<RuntimeException> {
            val tracer = JvmFlowTracer()
            fun method(cls: String, name: String): PsiMethod =
                JavaPsiFacade.getInstance(project).findClass(cls, GlobalSearchScope.projectScope(project))!!.findMethodsByName(name, false)[0]
            // Through the lambda in the configuration, up to where the listener is made with it.
            assertEquals(listOf("JMS autostore.log"), tracer.entriesReaching(project, method("demo.service.GridEvents", "binAtPort")).map { it.label })
            // Through the listener's onMessage: only the queue whose handler is CreateHandler.
            assertEquals(listOf("JMS createQueue"), tracer.entriesReaching(project, method("demo.service.Assignments", "create")).map { it.label })
        }
    }

    fun testTheDiagramsFlowsAreSavedForTheSiteWithoutWhereTheCodeIs() {
        val dir = myFixture.tempDirFixture.findOrCreateDir("docs/architecture")
        val files = ReadAction.compute<List<PublishedTraces.File>, RuntimeException> {
            val entries = JvmFlowTracer().entries(project).filter { it.kind == "jms" }
            fun flow(id: String, label: String, vararg e: FlowEntry) = BusinessFlows.Flow("svc", label, false, null, e.toList(), id, dir)
            PublishedTraces.build(
                project,
                listOf(flow("create", "Create an assignment", entries.first { it.label == "JMS createQueue" }), flow("gone", "Gone")),
                java.time.LocalDate.of(2026, 12, 16),
            )
        }
        val file = files.single()
        assertEquals("svc.traces.json", file.name)
        assertEquals(listOf("Create an assignment") to listOf("Gone"), file.traced to file.missing)
        val json = com.google.gson.JsonParser.parseString(file.text).asJsonObject
        assertEquals("2026-12-16", json["generated"].asString)
        assertEquals(setOf("create"), json["flows"].asJsonObject.keySet())
        val trace = json["flows"].asJsonObject["create"].asJsonObject["traces"].asJsonArray.single().asJsonObject
        val name = trace["nodes"].asJsonArray.associate { it.asJsonObject.let { n -> n["id"].asString to n["label"].asString } }
        val steps = trace["steps"].asJsonArray.map { it.asJsonObject }.map { "${name[it["from"].asString]} -> ${name[it["to"].asString]}" }
        assertEquals(listOf("JsonListener -> CreateHandler", "CreateHandler -> Assignments"), steps)
        listOf("\"file\"", "\"offset\"", "\"focus\"").forEach { assertFalse(it, file.text.contains(it)) }
    }

    private fun lib(path: String, text: String) = myFixture.addFileToProject("src/main/java/$path", text)

    private fun src(path: String, text: String) = myFixture.addFileToProject("src/main/java/$path", text.trimIndent())
}
