package io.github.octoosmo.servicevisualizer

import junit.framework.TestCase

class AgentTest : TestCase() {
    fun testProgressLines() {
        assertEquals(40 to "Reading the controllers", Agent.progress("PROGRESS 40% Reading the controllers"))
        // As agents tend to format it: markdown, a colon, a dash, other text around it.
        assertEquals(5 to "Starting", Agent.progress("`PROGRESS: 5% - Starting`"))
        assertEquals(70 to "Linting", Agent.progress("**PROGRESS 70%** Linting"))
        assertEquals(100 to "", Agent.progress("PROGRESS 140%"))
        assertNull(Agent.progress("Reading the progress service"))
        // The prompt itself, echoed with the command line, has no number.
        assertNull(Agent.progress("`PROGRESS <n>% <what you are doing now>`"))
    }

    fun testClaudeStreamJson() {
        val text = """{"type":"assistant","message":{"content":[{"type":"text","text":"PROGRESS 20% Reading the code"}]}}"""
        assertEquals("PROGRESS 20% Reading the code", Agent.readable(text))
        val tool = """{"type":"assistant","message":{"content":[{"type":"tool_use","name":"Bash","input":{"command":"ls src\nls docs"}}]}}"""
        assertEquals("● Bash ls src", Agent.readable(tool))
        assertEquals("\nDone.", Agent.readable("""{"type":"result","result":"Done."}"""))
        assertNull(Agent.readable("""{"type":"system","subtype":"init"}"""))
        assertEquals("plain output", Agent.readable("plain output"))
        assertEquals("{not json", Agent.readable("{not json"))
    }
}
