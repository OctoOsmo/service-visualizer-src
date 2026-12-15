import org.jetbrains.intellij.platform.gradle.TestFrameworkType

plugins {
    id("org.jetbrains.kotlin.jvm") version "2.4.21"
    id("org.jetbrains.intellij.platform") version "2.20.1"
}

group = "app.osmosoft"
version = providers.gradleProperty("pluginVersion").get()

kotlin {
    jvmToolchain(21)
    // No bridges to the platform interfaces' default methods: the verifier counts them as overriding deprecated, experimental API.
    compilerOptions { jvmDefault = org.jetbrains.kotlin.gradle.dsl.JvmDefaultMode.NO_COMPATIBILITY }
}

repositories {
    mavenCentral()
    intellijPlatform { defaultRepositories() }
}

dependencies {
    intellijPlatform {
        val local = providers.gradleProperty("ideaLocalPath").orNull
        if (local != null) local(local) else intellijIdea(providers.gradleProperty("platformVersion"))
        // JCEF is a bundled plugin since 2026.1 (part of the core before).
        bundledPlugin("com.intellij.modules.jcef")
        bundledPlugin("com.intellij.java")
        // Kotlin code is read through UAST; the tests need the Kotlin plugin that provides it (bundled in IntelliJ).
        testBundledPlugin("org.jetbrains.kotlin")
        testFramework(TestFrameworkType.Platform)
    }
    testImplementation("junit:junit:4.13.2")
}

intellijPlatform {
    pluginConfiguration {
        ideaVersion { sinceBuild = "253" }
        changeNotes = providers.fileContents(layout.projectDirectory.file("CHANGES.html")).asText
    }
    buildSearchableOptions = false
    // CI secrets; without them signPlugin and publishPlugin are skipped (see .github/workflows/pages.yml).
    signing {
        certificateChain = providers.environmentVariable("CERTIFICATE_CHAIN")
        privateKey = providers.environmentVariable("PRIVATE_KEY")
        password = providers.environmentVariable("PRIVATE_KEY_PASSWORD")
    }
    publishing {
        token = providers.environmentVariable("PUBLISH_TOKEN")
    }
    pluginVerification {
        ides {
            // -PverifyIde=2025.3.6.3,2026.3 checks those IntelliJ IDEA versions (quicker than all the recommended ones).
            val some = providers.gradleProperty("verifyIde").orNull?.split(',')?.map { it.trim() }?.filter { it.isNotEmpty() }
            if (some.isNullOrEmpty()) recommended()
            else some.forEach { create(org.jetbrains.intellij.platform.gradle.IntelliJPlatformType.IntellijIdea, it) }
        }
    }
}

// The viewer and the converter come from the Node project one level up (scripts/build-plugin-assets.mjs).
val assetsDir = layout.buildDirectory.dir("plugin-assets")
val buildAssets by tasks.registering(Exec::class) {
    val root = rootDir.parentFile
    inputs.dir(root.resolve("reactflow-spike/src"))
    inputs.dir(root.resolve("lib"))
    inputs.dir(root.resolve("skill"))
    inputs.file(root.resolve("models/specification.c4"))
    inputs.files(root.resolve("scripts/plugin-convert.mjs"), root.resolve("scripts/lint-model.mjs"), root.resolve("scripts/build-plugin-assets.mjs"), root.resolve("reactflow-spike/index.html"))
    outputs.dir(assetsDir)
    workingDir = root
    commandLine("node", "scripts/build-plugin-assets.mjs", assetsDir.get().dir("service-visualizer").asFile.absolutePath)
}
tasks.processResources {
    from(buildAssets)
    from(rootDir.parentFile.resolve("LICENSE")) { into("META-INF") }
}

// The sandbox IDE logs the viewer's requests (idea.log), handy to see what the embedded browser loads.
tasks.runIde {
    jvmArgs("-Didea.log.debug.categories=#app.osmosoft.servicevisualizer", "-Dide.browser.jcef.debug.port=9229")
    // IDEs from 2026.3 ask where each plugin was installed from ("Cannot update plugin"); the sandbox's is a local build. With
    // Marketplace as its source the question is not asked, and no update is offered: Marketplace has lower versions than 999.0-local.
    val options = sandboxConfigDirectory.dir("options")
    doFirst {
        val file = options.get().file("pluginUpdateSources.xml").asFile
        val entry = """<entry pluginId="app.osmosoft.service-visualizer"><updateSource host="https://plugins.jetbrains.com/pluginManager" /></entry>"""
        val text = if (file.exists()) file.readText() else """<application><component name="PluginUpdateSources"><sources></sources></component></application>"""
        if ("app.osmosoft.service-visualizer" !in text) {
            file.parentFile.mkdirs()
            file.writeText(text.replaceFirst(Regex("<sources\\s*/>"), "<sources></sources>").replaceFirst("<sources>", "<sources>$entry"))
        }
    }
}
