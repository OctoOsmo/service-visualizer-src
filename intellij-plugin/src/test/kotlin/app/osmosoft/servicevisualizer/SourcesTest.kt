package app.osmosoft.servicevisualizer

import com.intellij.openapi.application.ReadAction
import com.intellij.testFramework.fixtures.BasePlatformTestCase

/** Where diagrams are found (ModelDirs) and what their `source` entries name (SourceIndex). */
class SourcesTest : BasePlatformTestCase() {
    private fun index() = ReadAction.compute<SourceIndex, RuntimeException> { SourceIndex(myFixture.findFileInTempDir(".")) }
    private fun SourceIndex.paths(entry: String) = resolve(entry).map { it.path.substringAfter(root.path + "/") }

    fun testAnEntryIsTheFileOrFolderWhosePathEndsWithIt() {
        for (f in listOf("src/main/java/shop/web/OrderController.java", "src/main/java/shop/client/payment/PaymentClient.java",
            "src/main/java/shop/client/PaymentClient.java"))
            myFixture.addFileToProject(f, "")
        val index = index()
        assertEquals(listOf("src/main/java/shop/web/OrderController.java"), index.paths("web/OrderController.java"))
        assertEquals(listOf("src/main/java/shop/web/OrderController.java"), index.paths(" ./web/OrderController.java "))
        assertEquals(listOf("src/main/java/shop/client/payment"), index.paths("client/payment/"))
        // Only whole names: "Controller.java" is not the end of a name.
        assertEquals(emptyList<String>(), index.paths("Controller.java"))
        assertEquals(emptyList<String>(), index.paths("  "))
        assertEquals(listOf("src/main/java/shop/client/PaymentClient.java", "src/main/java/shop/client/payment/PaymentClient.java"),
            index.paths("PaymentClient.java"))
    }

    fun testMainSourcesComeFirstThenTheShortestPath() {
        for (f in listOf("src/test/java/shop/Repo.java", "module/src/main/java/shop/Repo.java", "src/main/java/shop/Repo.java"))
            myFixture.addFileToProject(f, "")
        assertEquals(listOf("src/main/java/shop/Repo.java", "module/src/main/java/shop/Repo.java", "src/test/java/shop/Repo.java"),
            index().paths("shop/Repo.java"))
    }

    fun testBuildOutputIsSkippedButAPackageOfTheSameNameIsNot() {
        for (f in listOf("build/generated/shop/Api.java", "target/classes/shop/Api.java", "node_modules/x/shop/Api.java",
            "src/main/java/shop/build/Api.java", "src/main/java/shop/out/Writer.java"))
            myFixture.addFileToProject(f, "")
        val index = index()
        assertEquals(listOf("src/main/java/shop/build/Api.java"), index.paths("Api.java"))
        assertEquals(listOf("src/main/java/shop/out/Writer.java"), index.paths("out/Writer.java"))
    }

    fun testCoversTheFilesOfAnEntryAndEverythingInItsFolders() {
        val api = myFixture.addFileToProject("src/main/java/shop/web/Api.java", "").virtualFile
        val dto = myFixture.addFileToProject("src/main/java/shop/web/dto/Order.java", "").virtualFile
        val repo = myFixture.addFileToProject("src/main/java/shop/db/Repo.java", "").virtualFile
        val index = index()
        val entries = SourceIndex.entries(" web/Api.java ,, db/ ")
        assertEquals(listOf("web/Api.java", "db/"), entries)
        assertTrue(index.covers(entries, api))
        assertTrue(index.covers(entries, repo))
        assertFalse(index.covers(entries, dto))
        assertTrue(index.covers(listOf("web/"), dto))
        assertEquals(emptyList<String>(), SourceIndex.entries(null))
    }

    fun testFindsTheDiagramFoldersOfTheProjectAndOfTheReposInIt() {
        myFixture.addFileToProject("docs/architecture/a.c4", "")
        myFixture.addFileToProject("billing/docs/architecture/nested/b.c4", "")
        myFixture.addFileToProject("empty/docs/architecture/README.md", "")
        myFixture.addFileToProject(".hidden/docs/architecture/c.c4", "")
        myFixture.addFileToProject("deep/inner/docs/architecture/d.c4", "")
        val root = myFixture.findFileInTempDir(".")
        val found = ReadAction.compute<List<ModelDir>, RuntimeException> { ModelDirs.find(project) }
        assertEquals(listOf(root.name to "docs/architecture", "billing" to "billing/docs/architecture"),
            found.map { it.repo to it.dir.path.substringAfter(root.path + "/") })
        assertTrue(ModelDirs.isModelFile("x/y.c4"))
        assertFalse(ModelDirs.isModelFile("y.c4.bak"))
    }
}
