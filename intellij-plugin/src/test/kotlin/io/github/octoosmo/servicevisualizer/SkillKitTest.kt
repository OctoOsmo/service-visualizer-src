package io.github.octoosmo.servicevisualizer

import com.intellij.openapi.util.io.FileUtil
import junit.framework.TestCase
import java.nio.file.Files
import java.nio.file.Path

class SkillKitTest : TestCase() {
    private val AGENTS = listOf(".claude", ".copilot", ".codex")

    private lateinit var home: Path

    override fun setUp() {
        super.setUp()
        home = FileUtil.createTempDirectory("home", null).toPath()
    }

    override fun tearDown() {
        FileUtil.delete(home)
        super.tearDown()
    }

    fun testInstallsTheKitAndLinksTheSkills() {
        val result = SkillKit.install(home, AGENTS)

        assertEquals(9, result.linked.size)
        assertTrue(Files.isRegularFile(home.resolve(".service-visualizer/tools/lint-model.mjs")))
        assertTrue(Files.readString(home.resolve(".service-visualizer/package.json")).contains("lint-model"))
        assertTrue(Files.isRegularFile(home.resolve(".service-visualizer/models/specification.c4")))
        // The skills find VIZ as realpath(skill)/../..; it must hold what they use.
        val viz = home.resolve(".codex/skills/service-diagram-check").toRealPath().parent.parent
        assertEquals(home.resolve(".service-visualizer").toRealPath(), viz)
        assertTrue(Files.isRegularFile(viz.resolve("skill/service-diagram/conventions.md")))
        assertEquals(SkillKit.Source.KIT, SkillKit.source(".claude", "service-diagram", home))
    }

    fun testKeepsOwnCopiesAndReplacesBrokenLinks() {
        val checkout = Files.createDirectories(home.resolve("checkout/skill/service-diagram"))
        Files.writeString(checkout.resolve("SKILL.md"), "mine")
        Files.createDirectories(home.resolve(".claude/skills"))
        Files.createSymbolicLink(home.resolve(".claude/skills/service-diagram"), checkout)
        Files.createSymbolicLink(home.resolve(".claude/skills/service-diagram-check"), home.resolve("gone"))

        val result = SkillKit.install(home, AGENTS)

        assertEquals(listOf(home.resolve(".claude/skills/service-diagram")), result.kept)
        assertEquals(SkillKit.Source.OTHER, SkillKit.source(".claude", "service-diagram", home))
        assertEquals(SkillKit.Source.KIT, SkillKit.source(".claude", "service-diagram-check", home))
    }

    fun testRefreshesOnlyAnInstalledKit() {
        SkillKit.refresh(home)
        assertFalse(Files.exists(home.resolve(".service-visualizer")))
        assertEquals(SkillKit.Source.MISSING, SkillKit.source(".copilot", "service-diagram", home))

        SkillKit.install(home, AGENTS)
        Files.delete(home.resolve(".service-visualizer/tools/lint-model.mjs"))
        SkillKit.refresh(home)
        assertTrue(Files.isRegularFile(home.resolve(".service-visualizer/tools/lint-model.mjs")))
    }
}
