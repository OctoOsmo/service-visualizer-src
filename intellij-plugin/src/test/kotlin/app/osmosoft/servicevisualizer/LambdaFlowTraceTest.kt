package app.osmosoft.servicevisualizer

import com.intellij.openapi.application.ReadAction
import com.intellij.testFramework.fixtures.BasePlatformTestCase

/** AWS Lambda functions: each handler is an entry, and calls of AWS SDK clients leave the service. */
class LambdaFlowTraceTest : BasePlatformTestCase() {
    override fun setUp() {
        super.setUp()
        src("com/amazonaws/services/lambda/runtime/Context.java", "package com.amazonaws.services.lambda.runtime; public interface Context {}")
        src(
            "com/amazonaws/services/lambda/runtime/RequestHandler.java",
            "package com.amazonaws.services.lambda.runtime; public interface RequestHandler<I, O> { O handleRequest(I input, Context context); }",
        )
        src("com/amazonaws/services/lambda/runtime/events/SQSEvent.java", "package com.amazonaws.services.lambda.runtime.events; public class SQSEvent {}")
        src(
            "software/amazon/awssdk/services/dynamodb/DynamoDbClient.java",
            "package software.amazon.awssdk.services.dynamodb; public interface DynamoDbClient { Object putItem(Object r); void close(); }",
        )
        src(
            "software/amazon/awssdk/services/sns/SnsClient.java",
            "package software.amazon.awssdk.services.sns; public interface SnsClient { Object publish(Object r); }",
        )
        src(
            "software/amazon/awssdk/services/sns/model/PublishRequest.java",
            "package software.amazon.awssdk.services.sns.model; public class PublishRequest { public static PublishRequest builder() { return null; } public Object build() { return null; } }",
        )
        src(
            "demo/SaveHandler.java",
            """
            package demo;
            import com.amazonaws.services.lambda.runtime.*;
            import com.amazonaws.services.lambda.runtime.events.SQSEvent;
            public class SaveHandler implements RequestHandler<SQSEvent, Void> {
                private final Repo repo = new Repo();
                @Override public Void handleRequest(SQSEvent event, Context context) { repo.insert(); return null; }
            }
            """,
        )
        src(
            "demo/Repo.java",
            """
            package demo;
            import software.amazon.awssdk.services.dynamodb.DynamoDbClient;
            import software.amazon.awssdk.services.sns.SnsClient;
            import software.amazon.awssdk.services.sns.model.PublishRequest;
            public class Repo {
                private DynamoDbClient db; private SnsClient sns;
                public void insert() { db.putItem(null); sns.publish(PublishRequest.builder().build()); db.close(); }
            }
            """,
        )
    }

    fun testAHandlerIsAnEntryAndAwsCallsLeaveTheService() {
        ReadAction.run<RuntimeException> {
            val tracer = JvmFlowTracer()
            val entry = tracer.entries(project).single { it.kind == "lambda" }
            assertEquals("Lambda SaveHandler · SQS", entry.label)
            val trace = tracer.trace(project, entry.pointer.element!!)!!
            val node = trace.nodes.associateBy { it.id }
            assertEquals(
                listOf("SaveHandler -> Repo insert()", "Repo -> DynamoDB putItem", "Repo -> SNS publish"),
                trace.steps.map { "${node[it.from]!!.label} -> ${node[it.to]!!.label} ${it.method}" },
            )
            assertEquals(listOf("database", "queue"), trace.nodes.filter { it.external }.map { it.kind })
        }
    }

    private fun src(path: String, text: String) = myFixture.addFileToProject("src/main/java/$path", text.trimIndent())
}
