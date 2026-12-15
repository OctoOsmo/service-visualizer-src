package app.osmosoft.servicevisualizer

import com.intellij.openapi.application.ReadAction
import com.intellij.testFramework.PsiTestUtil
import com.intellij.testFramework.fixtures.BasePlatformTestCase
import com.intellij.util.PathUtil
import java.io.File

/** The same flow as [FlowTraceTest], in Kotlin, calling a Java class on the way. */
class KotlinFlowTraceTest : BasePlatformTestCase() {
    override fun setUp() {
        super.setUp()
        // Kotlin code resolves `String`, `List` and `forEach` through the standard library.
        val stdlib = File(PathUtil.getJarPathForClass(KotlinVersion::class.java))
        PsiTestUtil.addLibrary(myFixture.module, "kotlin-stdlib", stdlib.parent, stdlib.name)
        annotation("org.springframework.web.bind.annotation", "RestController")
        annotation("org.springframework.web.bind.annotation", "RequestMapping", "String[] value() default {};")
        annotation("org.springframework.web.bind.annotation", "PostMapping", "String[] value() default {};")
        annotation("org.springframework.stereotype", "Service")
        annotation("org.springframework.jms.annotation", "JmsListener", "String destination() default \"\";")
        lib("java/lang/String.java", "package java.lang; public final class String {}")
        lib("org/springframework/data/repository/Repository.java", "package org.springframework.data.repository; public interface Repository<T, ID> {}")
        lib(
            "org/springframework/data/repository/CrudRepository.java",
            "package org.springframework.data.repository; public interface CrudRepository<T, ID> extends Repository<T, ID> { <S extends T> S save(S e); }",
        )
        lib("org/springframework/jms/core/JmsTemplate.java", "package org.springframework.jms.core; public class JmsTemplate { public void convertAndSend(String d, Object m) {} }")
        lib("org/springframework/web/client/RestTemplate.java", "package org.springframework.web.client; public class RestTemplate { public <T> T postForObject(String u, Object r, Class<T> t) { return null; } }")

        kt(
            "demo/web/OrderController.kt",
            """
            package demo.web
            import org.springframework.web.bind.annotation.*
            import demo.order.OrderService
            @RestController @RequestMapping("/api")
            class OrderController(private val orders: OrderService) {
                @PostMapping("/orders") fun place(basket: String): String = orders.place(basket).id
            }
            """,
        )
        kt(
            "demo/order/Order.kt",
            """
            package demo.order
            data class Order(val id: String, val lines: List<String>)
            interface OrderService { fun place(basket: String): Order }
            interface OrderRepository : org.springframework.data.repository.CrudRepository<Order, String>
            const val PLACED = "orders.placed"
            """,
        )
        kt(
            "demo/order/DefaultOrderService.kt",
            """
            package demo.order
            import org.springframework.jms.core.JmsTemplate
            import demo.payment.PaymentClient
            @org.springframework.stereotype.Service
            class DefaultOrderService(private val repo: OrderRepository, private val payments: PaymentClient, private val jms: JmsTemplate) : OrderService {
                override fun place(basket: String): Order {
                    val o = check(Order(basket, listOf(basket)))
                    o.lines.forEach { payments.reserve(it) }
                    repo.save(o)
                    when (o.lines.size) {
                        0 -> payments.cancel(o)
                        else -> payments.pay(o)
                    }
                    jms.convertAndSend(PLACED, o.id)
                    return o
                }
                private fun check(o: Order): Order { if (o.id.isEmpty()) payments.validate(o); return o }
            }
            """,
        )
        // A Java class called from Kotlin.
        myFixture.addFileToProject(
            "src/main/java/demo/payment/PaymentClient.java",
            """
            package demo.payment;
            import org.springframework.web.client.RestTemplate;
            public class PaymentClient {
                private RestTemplate http;
                public void pay(demo.order.Order o) { http.postForObject("/pay", o, String.class); }
                public void cancel(demo.order.Order o) {}
                public void reserve(String line) {}
                public void validate(demo.order.Order o) {}
            }
            """.trimIndent(),
        )
        kt(
            "demo/order/PlacedListener.kt",
            """
            package demo.order
            import org.springframework.jms.annotation.JmsListener
            class PlacedListener(private val notifier: Notifier) {
                @JmsListener(destination = PLACED) fun on(id: String) = notifier.tell(id)
            }
            class Notifier { fun tell(id: String) {} }
            """,
        )
    }

    fun testListsKotlinEntries() {
        val entries = ReadAction.compute<List<FlowEntry>, RuntimeException> { JvmFlowTracer().entries(project) }
        assertEquals(setOf("POST /api/orders" to "http", "JMS orders.placed" to "jms"), entries.map { it.label to it.kind }.toSet())
    }

    fun testFollowsAKotlinOverrideOnlyOfAnOpenFunction() {
        kt(
            "demo/rules/Rules.kt",
            """
            package demo.rules
            import demo.order.OrderRepository
            open class Base { open fun handle() {} }
            class Saving(private val repo: OrderRepository) : Base() { override fun handle() { repo.save(demo.order.Order("1", emptyList())) } }
            class Plain { fun run() {} }
            """,
        )
        kt(
            "demo/rules/RulesController.kt",
            """
            package demo.rules
            import org.springframework.web.bind.annotation.*
            @RestController
            class RulesController(private val base: Base, private val plain: Plain) {
                @PostMapping("/rules") fun go() { base.handle(); plain.run() }
            }
            """,
        )
        ReadAction.run<RuntimeException> {
            val tracer = JvmFlowTracer()
            val entry = tracer.entries(project).first { it.label == "POST /rules" }
            val t = tracer.trace(project, entry.pointer.element!!)!!
            val ids = t.nodes.map { it.id }
            assertTrue(ids.toString(), "demo.rules.Saving" in ids && "demo.rules.Base" in ids)
            assertTrue("the override's save is in the flow", t.steps.any { it.to == "db" })
            // Kotlin classes and functions are final unless open: nothing to look for (and nothing found).
            assertFalse(JvmFlowTracer.overridable(com.intellij.psi.JavaPsiFacade.getInstance(project)
                .findClass("demo.rules.Plain", com.intellij.psi.search.GlobalSearchScope.projectScope(project))!!.findMethodsByName("run", false)[0]))
        }
    }

    fun testGoesUpFromAMethodThroughKotlinToTheEntries() {
        ReadAction.run<RuntimeException> {
            val scope = com.intellij.psi.search.GlobalSearchScope.projectScope(project)
            fun method(cls: String, name: String) = com.intellij.psi.JavaPsiFacade.getInstance(project).findClass(cls, scope)!!.findMethodsByName(name, false)[0]
            val tracer = JvmFlowTracer()
            // Java, called from a private Kotlin function, called through the Kotlin interface the controller holds.
            assertEquals(listOf("POST /api/orders"), tracer.entriesReaching(project, method("demo.payment.PaymentClient", "validate")).map { it.label })
            assertEquals(listOf("JMS orders.placed"), tracer.entriesReaching(project, method("demo.order.Notifier", "tell")).map { it.label })
            // And the whole flow from the endpoint marks where the method is.
            val entry = tracer.entries(project).first { it.kind == "http" }
            val t = tracer.trace(project, entry.pointer.element!!, method("demo.payment.PaymentClient", "validate"))!!
            assertEquals("demo.payment.PaymentClient", t.focus?.node)
            assertEquals("validate(Order)", t.focus?.signature)
        }
    }

    fun testFollowsAKotlinFlowIntoJava() {
        val trace = ReadAction.compute<Trace, RuntimeException> {
            val entry = JvmFlowTracer().entries(project).first { it.kind == "http" }
            JvmFlowTracer().trace(project, entry.pointer.element!!)!!
        }
        val name = trace.nodes.associate { it.id to it.label }
        assertEquals(
            listOf(
                "1 OrderController -> DefaultOrderService place() call",
                "2 DefaultOrderService -> PaymentClient validate() call [if o.id.isEmpty()]",
                "3 DefaultOrderService -> PaymentClient reserve() call [in a loop]",
                "4 DefaultOrderService -> OrderRepository save() call",
                "5 OrderRepository -> Database save sql",
                "6 DefaultOrderService -> PaymentClient cancel() call [when 0]",
                "7 DefaultOrderService -> PaymentClient pay() call [otherwise]",
                "8 PaymentClient -> Payment API postForObject http",
                "9 DefaultOrderService -> orders.placed convertAndSend jms",
                "10 orders.placed -> PlacedListener on() async",
                "11 PlacedListener -> Notifier tell() call",
            ),
            trace.steps.map { s -> "${s.n} ${name[s.from]} -> ${name[s.to]} ${s.method} ${s.type}" + (s.note?.let { " [$it]" } ?: "") },
        )
        assertEquals(listOf("place(String) 0", "check(Order) 1"), trace.nodes.first { it.label == "DefaultOrderService" }.methods.map { "${it.signature} ${it.level}" })
        // The data class's getters and constructor are plumbing.
        assertNull(trace.nodes.firstOrNull { it.label == "Order" })
        // Links point at the Kotlin source.
        assertTrue(trace.nodes.first { it.label == "DefaultOrderService" }.file!!.endsWith("DefaultOrderService.kt"))
    }

    private fun annotation(pkg: String, name: String, body: String = "") =
        lib("${pkg.replace('.', '/')}/$name.java", "package $pkg; public @interface $name { $body }")

    private fun lib(path: String, text: String) = myFixture.addFileToProject("src/main/java/$path", text)

    private fun kt(path: String, text: String) = myFixture.addFileToProject("src/main/kotlin/$path", text.trimIndent())
}
