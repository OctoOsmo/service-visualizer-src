package io.github.octoosmo.servicevisualizer

import com.intellij.execution.configurations.GeneralCommandLine
import com.intellij.execution.process.CapturingProcessHandler
import com.intellij.openapi.application.PathManager
import com.intellij.openapi.util.SystemInfo
import com.intellij.util.EnvironmentUtil
import java.io.File
import java.nio.charset.StandardCharsets
import java.nio.file.Files
import java.nio.file.Path
import java.nio.file.StandardCopyOption

/** Runs the bundled converter (`convert.mjs`, LikeC4 → viewer JSON) with the user's Node. */
object Converter {
    private const val TIMEOUT_MS = 120_000
    const val MIN_NODE = 18

    /** Node's major version per path, asked once: `node --version` takes a moment. */
    private val nodeVersions = java.util.concurrent.ConcurrentHashMap<String, Int>()

    class Failure(message: String) : Exception(message)

    /** Folders as (repo, path) pairs; returns the converter's JSON: { index: [...], models: { name: model } }. */
    fun run(dirs: List<Pair<String, Path>>): String {
        val node = findNode() ?: throw Failure(
            "Node.js not found. Install Node 18 or newer (e.g. brew install node) and restart the IDE; " +
                "the diagram converter runs on it.",
        )
        val version = nodeVersion(node)
        if (version in 1 until MIN_NODE) {
            throw Failure("Node.js $version is too old ($node): the diagram converter needs Node $MIN_NODE or newer. Update it (e.g. brew upgrade node) and restart the IDE.")
        }
        val cmd = GeneralCommandLine(node, script.toString())
            .withParentEnvironmentType(GeneralCommandLine.ParentEnvironmentType.CONSOLE)
            .withCharset(StandardCharsets.UTF_8)
            .withWorkDirectory(script.parent.toFile())
        dirs.forEach { (repo, dir) -> cmd.addParameters(repo, dir.toString()) }
        val out = CapturingProcessHandler(cmd).runProcess(TIMEOUT_MS)
        if (out.isTimeout) throw Failure("The diagram converter did not finish in ${TIMEOUT_MS / 1000} s")
        if (out.exitCode != 0 || out.stdout.isBlank()) {
            throw Failure("The diagram converter failed (exit ${out.exitCode}, $node):\n${out.stderr.ifBlank { out.stdout }.take(4000)}")
        }
        return out.stdout
    }

    /** The major version (`v20.11.1` → 20), or 0 when it cannot be told: the converter then runs and fails on its own. */
    fun nodeVersion(node: String): Int = nodeVersions.getOrPut(node) {
        runCatching {
            val out = CapturingProcessHandler(GeneralCommandLine(node, "--version")).runProcess(10_000)
            Regex("""v?(\d+)\.""").find(out.stdout)?.groupValues?.get(1)?.toInt()
        }.getOrNull() ?: 0
    }

    /** The converter copied out of the plugin once per IDE run. */
    private val script: Path by lazy {
        val target = Path.of(PathManager.getSystemPath(), "service-visualizer", "convert.mjs")
        Files.createDirectories(target.parent)
        val res = Converter::class.java.getResourceAsStream("/service-visualizer/convert.mjs")
            ?: throw Failure("convert.mjs is missing from the plugin")
        res.use { Files.copy(it, target, StandardCopyOption.REPLACE_EXISTING) }
        target
    }

    /** Node from the login shell's PATH, then the usual install places (the IDE started from the Dock has a bare PATH). */
    fun findNode(): String? = findExecutable("node")

    /** An executable on the login shell's PATH or in the usual install places (Homebrew, ~/.local/bin, Volta, asdf, nvm). */
    fun findExecutable(name: String): String? {
        // npm installs Windows commands as .cmd shims.
        val exes = if (SystemInfo.isWindows) listOf("$name.exe", "$name.cmd") else listOf(name)
        val home = System.getProperty("user.home")
        val path = (EnvironmentUtil.getValue("PATH") ?: System.getenv("PATH")).orEmpty().split(File.pathSeparator)
        val nvm = File(home, ".nvm/versions/node").listFiles()?.sortedByDescending { it.name }?.map { "$it/bin" }.orEmpty()
        val extra = listOf("/opt/homebrew/bin", "/usr/local/bin", "$home/.local/bin", "$home/.volta/bin", "$home/.asdf/shims") + nvm
        return (path + extra).filter { it.isNotBlank() }.flatMap { dir -> exes.map { File(dir, it) } }.firstOrNull { it.isFile && it.canExecute() }?.path
    }
}
