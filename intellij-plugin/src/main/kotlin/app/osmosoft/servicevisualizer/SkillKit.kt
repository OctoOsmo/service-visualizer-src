package app.osmosoft.servicevisualizer

import com.intellij.openapi.diagnostic.logger
import com.intellij.openapi.util.io.FileUtil
import com.intellij.openapi.util.io.NioFiles
import java.nio.file.Files
import java.nio.file.Path
import java.nio.file.StandardCopyOption

/**
 * The service-diagram skills and the tools they run, shipped in the plugin so an agent needs no service-visualizer checkout.
 * [install] copies them into `~/.service-visualizer` (laid out like the checkout: `skill/`, `models/` with
 * `specification.c4` and the reference model, `npm run lint-model`) and links each skill into the agents' skills folders. A skill that is already there and is not
 * ours (a link into a checkout, or a folder of its own) is kept.
 */
object SkillKit {
    val SKILLS = listOf("service-diagram", "service-diagram-update", "service-diagram-check")

    private const val RESOURCES = "/service-visualizer/kit/"

    /** Written into a skill copied rather than linked (no symlinks, e.g. Windows without the privilege): it is ours to replace. */
    private const val COPY_MARK = ".service-visualizer-kit"
    private val LOG = logger<SkillKit>()

    fun home(): Path = Path.of(System.getProperty("user.home"))

    fun dir(home: Path = home()): Path = home.resolve(".service-visualizer")

    enum class Source { KIT, OTHER, MISSING }

    /** Where an agent's copy of [skill] comes from. */
    fun source(agentHome: String, skill: String, home: Path = home()): Source {
        val link = home.resolve(agentHome).resolve("skills").resolve(skill)
        return when {
            !Files.isRegularFile(link.resolve("SKILL.md")) -> Source.MISSING
            isOurs(link, home) -> Source.KIT
            else -> Source.OTHER
        }
    }

    class Result(val linked: List<Path>, val kept: List<Path>)

    /** The skills folders (`~/<home>/skills`) of the agents this machine has: their folder exists or the CLI is on the PATH. */
    fun agentHomes(home: Path = home()): List<String> =
        Agent.Cli.entries.filter { Files.isDirectory(home.resolve(it.home)) || Converter.findExecutable(it.exe) != null }.map { it.home }

    /** Copies the kit into [dir] and links the skills for the [agents]; returns what it linked and what it left alone. */
    fun install(home: Path = home(), agents: List<String> = agentHomes(home)): Result {
        val kit = extract(home)
        val linked = ArrayList<Path>()
        val kept = ArrayList<Path>()
        for (agentHome in agents) for (skill in SKILLS) {
            val link = home.resolve(agentHome).resolve("skills").resolve(skill)
            val target = kit.resolve("skill").resolve(skill)
            val broken = Files.isSymbolicLink(link) && !Files.exists(link)
            if (Files.exists(link, java.nio.file.LinkOption.NOFOLLOW_LINKS) && !broken && !isOurs(link, home)) {
                kept.add(link)
                continue
            }
            Files.createDirectories(link.parent)
            if (Files.isSymbolicLink(link) || broken) Files.delete(link) else if (Files.exists(link)) NioFiles.deleteRecursively(link)
            try {
                Files.createSymbolicLink(link, target)
            } catch (e: Exception) {
                LOG.info("Copying the $skill skill, cannot link it: $e")
                FileUtil.copyDir(target.toFile(), link.toFile())
                Files.writeString(link.resolve(COPY_MARK), "")
            }
            linked.add(link)
        }
        return Result(linked, kept)
    }

    /** Copies the kit again when it was installed before, so the skills follow plugin updates. */
    fun refresh(home: Path = home()) {
        if (Files.isDirectory(dir(home))) {
            runCatching { install(home) }.onFailure { LOG.warn("Cannot update the diagram skills in ${dir(home)}", it) }
        }
    }

    private fun isOurs(link: Path, home: Path): Boolean {
        if (Files.isRegularFile(link.resolve(COPY_MARK))) return true
        if (!Files.isSymbolicLink(link)) return false
        val kit = runCatching { dir(home).toRealPath() }.getOrNull() ?: dir(home)
        val real = runCatching { link.toRealPath() }.getOrNull() ?: Files.readSymbolicLink(link).let { link.parent.resolve(it).normalize() }
        return real.startsWith(kit)
    }

    /** The kit's files, listed in files.txt by the build, written into [dir] (replacing an older kit). */
    private fun extract(home: Path): Path {
        val kit = dir(home)
        val files = resource("files.txt").reader().readLines().map { it.trim() }.filter { it.isNotEmpty() }
        files.map { it.substringBefore('/') }.distinct().filter { '.' !in it }.forEach { NioFiles.deleteRecursively(kit.resolve(it)) }
        for (f in files) {
            val to = kit.resolve(f)
            Files.createDirectories(to.parent)
            resource(f).use { Files.copy(it, to, StandardCopyOption.REPLACE_EXISTING) }
        }
        return kit
    }

    private fun resource(name: String) = SkillKit::class.java.getResourceAsStream(RESOURCES + name)
        ?: throw IllegalStateException("$name is missing from the plugin's skill kit")
}
