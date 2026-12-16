package app.osmosoft.servicevisualizer

import com.intellij.openapi.application.ReadAction
import com.intellij.psi.PsiMethod
import com.intellij.testFramework.fixtures.BasePlatformTestCase

class FlowTraceTest : BasePlatformTestCase() {
    override fun setUp() {
        super.setUp()
        annotation("org.springframework.web.bind.annotation", "RestController")
        annotation("org.springframework.web.bind.annotation", "RequestMapping", "String[] value() default {};")
        annotation("org.springframework.web.bind.annotation", "PostMapping", "String[] value() default {};")
        annotation("org.springframework.stereotype", "Service")
        annotation("org.springframework.jms.annotation", "JmsListener", "String destination() default \"\";")
        annotation("org.springframework.scheduling.annotation", "Scheduled", "String cron() default \"\";")
        // Framework classes come from jars in real projects; here they are stubs in the sources, which the tracer leaves out too.
        // The light test project has no JDK; constants need String to resolve.
        lib("java/lang/String.java", "package java.lang; public final class String {}")
        lib("org/springframework/data/repository/Repository.java", "package org.springframework.data.repository; public interface Repository<T, ID> {}")
        lib(
            "org/springframework/data/repository/CrudRepository.java",
            "package org.springframework.data.repository; public interface CrudRepository<T, ID> extends Repository<T, ID> { <S extends T> S save(S e); }",
        )
        lib("org/springframework/jms/core/JmsTemplate.java", "package org.springframework.jms.core; public class JmsTemplate { public void convertAndSend(String d, Object m) {} }")
        lib("org/springframework/web/client/RestTemplate.java", "package org.springframework.web.client; public class RestTemplate { public <T> T postForObject(String u, Object r, Class<T> t) { return null; } }")

        src(
            "demo/web/OrderController.java",
            """
            package demo.web;
            import org.springframework.web.bind.annotation.*;
            import demo.order.OrderService;
            @RestController @RequestMapping("/api")
            public class OrderController {
                private final OrderService orders;
                public OrderController(OrderService orders) { this.orders = orders; }
                @PostMapping("/orders") public String place(String basket) { return orders.place(basket).getId(); }
            }
            """,
        )
        src(
            "demo/order/OrderService.java",
            """
            package demo.order;
            public interface OrderService { Order place(String basket); }
            """,
        )
        src(
            "demo/order/Order.java",
            """
            package demo.order;
            public class Order {
                private String id;
                public String getId() { return id; }
                public void setId(String id) { this.id = id; }
            }
            """,
        )
        src(
            "demo/order/OrderRepository.java",
            "package demo.order; public interface OrderRepository extends org.springframework.data.repository.CrudRepository<Order, String> {}",
        )
        src(
            "demo/order/DefaultOrderService.java",
            """
            package demo.order;
            import org.springframework.jms.core.JmsTemplate;
            import demo.payment.PaymentClient;
            @org.springframework.stereotype.Service
            public class DefaultOrderService implements OrderService {
                static final String PLACED = "orders.placed";
                private OrderRepository repo; private PaymentClient payments; private JmsTemplate jms;
                public Order place(String basket) {
                    Order o = check(new Order());
                    repo.save(o);
                    try { payments.pay(o); } catch (RuntimeException e) { payments.cancel(o); }
                    jms.convertAndSend(PLACED, o.getId());
                    return o;
                }
                private Order check(Order o) { if (o.getId() == null) { payments.validate(o); } else { payments.verify(o); } return o; }
            }
            """,
        )
        src(
            "demo/payment/PaymentClient.java",
            """
            package demo.payment;
            import org.springframework.web.client.RestTemplate;
            public class PaymentClient {
                private RestTemplate http;
                public void pay(demo.order.Order o) { http.postForObject("/pay", o, String.class); }
                public void cancel(demo.order.Order o) { http.postForObject("/cancel", o, String.class); }
                public void validate(demo.order.Order o) {}
                public void verify(demo.order.Order o) {}
            }
            """,
        )
        src(
            "demo/order/PlacedListener.java",
            """
            package demo.order;
            import org.springframework.jms.annotation.JmsListener;
            public class PlacedListener {
                private Notifier notifier;
                @JmsListener(destination = DefaultOrderService.PLACED) public void on(String id) { notifier.tell(id); }
            }
            """,
        )
        src("demo/order/Notifier.java", "package demo.order; public class Notifier { public void tell(String id) {} }")
        src(
            "demo/order/Cleanup.java",
            "package demo.order; public class Cleanup { @org.springframework.scheduling.annotation.Scheduled(cron = \"0 0 * * * *\") public void run() {} }",
        )
    }

    fun testListsEndpointsListenersAndTimers() {
        val entries = ReadAction.compute<List<FlowEntry>, RuntimeException> { JvmFlowTracer().entries(project) }
            .filter { it.owner in setOf("OrderController", "PlacedListener", "Cleanup") }
        assertEquals(
            listOf("Timer Cleanup.run" to "timer", "JMS orders.placed" to "jms", "POST /api/orders" to "http"),
            entries.map { it.label to it.kind },
        )
    }

    fun testFollowsTheFlowClassByClassToTheServiceEdge() {
        val trace = ReadAction.compute<Trace, RuntimeException> {
            val entry = JvmFlowTracer().entries(project).first { it.kind == "http" }
            JvmFlowTracer().trace(project, entry.pointer.element as PsiMethod)!!
        }
        val name = trace.nodes.associate { it.id to it.label }
        assertEquals("POST /api/orders", trace.entry)
        assertEquals(
            listOf(
                "1 OrderController -> DefaultOrderService place() call",
                // check() is private: followed inside DefaultOrderService, its call to PaymentClient is a step of its own.
                "2 DefaultOrderService -> PaymentClient validate() call [if o.getId() == null]",
                "3 DefaultOrderService -> PaymentClient verify() call [if o.getId() != null]",
                "4 DefaultOrderService -> OrderRepository save() call",
                "5 OrderRepository -> Database save sql",
                "6 DefaultOrderService -> PaymentClient pay() call",
                "7 PaymentClient -> Payment API postForObject http",
                "8 DefaultOrderService -> PaymentClient cancel() call [on error]",
                "9 PaymentClient -> Payment API postForObject http",
                "10 DefaultOrderService -> orders.placed convertAndSend jms",
                // The service listens to that queue itself: the flow goes on in the listener.
                "11 orders.placed -> PlacedListener on() async",
                "12 PlacedListener -> Notifier tell() call",
            ),
            trace.steps.map { s -> "${s.n} ${name[s.from]} -> ${name[s.to]} ${s.method} ${s.type}" + (s.note?.let { " [$it]" } ?: "") },
        )
        assertTrue(trace.nodes.first { it.label == "OrderController" }.entry)
        // check() is called inside the class: listed under place(), the method that calls it.
        assertEquals(
            listOf("place(String) 0 null", "check(Order) 1 place(String)"),
            trace.nodes.first { it.label == "DefaultOrderService" }.methods.map { "${it.signature} ${it.level} ${it.from}" },
        )
        // Getters are plumbing: Order never shows up.
        assertNull(trace.nodes.firstOrNull { it.label == "Order" })
    }

    fun testFindsTheWholeFlowAMethodIsIn() {
        ReadAction.run<RuntimeException> {
            val tracer = JvmFlowTracer()
            fun method(cls: String, name: String) =
                com.intellij.psi.JavaPsiFacade.getInstance(project).findClass(cls, com.intellij.psi.search.GlobalSearchScope.projectScope(project))!!.findMethodsByName(name, false)[0]
            // Up from the payment client, through the service's interface, to the endpoint.
            val pay = method("demo.payment.PaymentClient", "pay")
            assertEquals(listOf("POST /api/orders"), tracer.entriesReaching(project, pay).map { it.label })
            // A method called inside its class (check) is found too; the listener's callee goes up to the listener.
            assertEquals(listOf("POST /api/orders"), tracer.entriesReaching(project, method("demo.order.DefaultOrderService", "check")).map { it.label })
            assertEquals(listOf("JMS orders.placed"), tracer.entriesReaching(project, method("demo.order.Notifier", "tell")).map { it.label })
            // Nothing calls the timer's method: it is an entry, nothing above it.
            assertEquals(emptyList<String>(), tracer.entriesReaching(project, method("demo.order.Cleanup", "run")).map { it.label })

            val entry = tracer.entries(project).first { it.kind == "http" }
            val trace = tracer.trace(project, entry.pointer.element!!, pay)!!
            assertEquals(Trace.Focus("demo.payment.PaymentClient", "pay(Order)", listOf(6)), trace.focus)
            val inner = tracer.trace(project, entry.pointer.element!!, method("demo.order.DefaultOrderService", "check"))!!
            assertEquals(Trace.Focus("demo.order.DefaultOrderService", "check(Order)", emptyList()), inner.focus)
        }
    }

    fun testTraceFromCaretReadsTheCodeAsTyped() {
        val file = myFixture.findFileInTempDir("src/main/java/demo/order/Order.java")
        val document = com.intellij.openapi.fileEditor.FileDocumentManager.getInstance().getDocument(file)!!
        // A method typed a moment ago: in the document, usually not yet in the code the IDE has read (not committed; the
        // IDE may commit it on its own first, so that is not asserted).
        com.intellij.openapi.command.WriteCommandAction.runWriteCommandAction(project) {
            document.insertString(document.text.lastIndexOf('}'), "    public void freshlyTyped() { }\n")
        }
        var found: FlowEntry? = null
        val promise = FlowTracePanel.traceAt(project, document, document.text.indexOf("freshlyTyped") + 3) { found = it }
        val entry = com.intellij.testFramework.PlatformTestUtil.waitForPromise(promise)
        assertEquals("freshlyTyped", entry?.label?.substringAfter('.')?.substringBefore('('))
        // The UI part (then) may run a moment after the promise is done.
        val until = System.currentTimeMillis() + 10_000
        while (found == null && System.currentTimeMillis() < until) com.intellij.util.ui.UIUtil.dispatchAllInvocationEvents()
        assertSame(entry, found)
    }

    fun testPicksTheEntryABusinessFlowNames() {
        ReadAction.run<RuntimeException> {
            val all = JvmFlowTracer().entries(project)
            fun named(text: String) = BusinessFlows.pick(all, text.lowercase()).map { it.label }
            assertEquals(listOf("POST /api/orders"), named("The shop posts the basket to /orders."))
            assertEquals(listOf("JMS orders.placed"), named("A message on orders.placed tells the customer."))
            assertEquals(listOf("Timer Cleanup.run"), named("Every hour Cleanup.run removes old baskets."))
            // Names none: a few candidates are all offered, many are not guessed at.
            assertEquals(3, named("Something else entirely.").size)
            assertEquals(emptyList<String>(), BusinessFlows.pick(all + all, "something else entirely.").map { it.label })
        }
    }

    fun testAPathVariableWithARegexIsOneVariable() {
        val file = myFixture.addFileToProject("src/main/java/demo/Api.java", "package demo; class Api {}")
        val pointer = ReadAction.compute<com.intellij.psi.SmartPsiElementPointer<com.intellij.psi.PsiFile>, RuntimeException> {
            com.intellij.psi.SmartPointerManager.createPointer(file)
        }
        fun http(label: String) = FlowEntry(label, "http", "Api", pointer)
        val all = listOf(http("GET /dolphin/api"), http("POST /dolphin/api/reprocess/{id:[0-9a-f]{8}-[0-9a-f]{4}}"))
        assertEquals(listOf("POST /dolphin/api/reprocess/{id:[0-9a-f]{8}-[0-9a-f]{4}}"), BusinessFlows.pick(all, "support -> api 'post /dolphin/api/reprocess/{id}.'").map { it.label })
        // The entry's own label leaves the regex out.
        assertEquals("/dolphin/api/reprocess/{id}/{n}", Jvm.plain("/dolphin/api/reprocess/{id:[0-9a-f]{8}-[0-9a-f]{4}}/{n}"))
    }

    private fun annotation(pkg: String, name: String, body: String = "") =
        lib("${pkg.replace('.', '/')}/$name.java", "package $pkg; public @interface $name { $body }")

    private fun lib(path: String, text: String) = myFixture.addFileToProject("src/main/java/$path", text)

    private fun src(path: String, text: String) = myFixture.addFileToProject("src/main/java/$path", text.trimIndent())
}
