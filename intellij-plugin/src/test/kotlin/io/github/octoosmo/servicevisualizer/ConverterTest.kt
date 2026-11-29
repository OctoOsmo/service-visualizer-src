package io.github.octoosmo.servicevisualizer

import com.intellij.openapi.util.io.FileUtil
import com.intellij.testFramework.fixtures.BasePlatformTestCase
import java.io.File

class ConverterTest : BasePlatformTestCase() {
    fun testReadsTheNodeMajorVersion() {
        assertEquals(16, Converter.nodeVersion(fakeNode("v16.20.2").path))
        assertEquals(0, Converter.nodeVersion(fakeNode("not node").path))
    }

    private fun fakeNode(output: String): File {
        val dir = FileUtil.createTempDirectory("node", null)
        return File(dir, "node").apply {
            writeText("#!/bin/sh\necho '$output'\n")
            setExecutable(true)
        }
    }
}
