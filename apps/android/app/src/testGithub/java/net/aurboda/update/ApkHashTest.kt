package net.aurboda.update

import org.junit.Assert.assertEquals
import org.junit.Assert.assertFalse
import org.junit.Assert.assertTrue
import org.junit.Rule
import org.junit.Test
import org.junit.rules.TemporaryFolder
import java.io.File

class ApkHashTest {

    @get:Rule
    val folder = TemporaryFolder()

    private val abcSha256 = "ba7816bf8f01cfea414140de5dae2223b00361a396177a9cb410ff61f20015ad"

    private fun fileOf(content: ByteArray): File = folder.newFile().apply { writeBytes(content) }

    @Test
    fun `sha256Of gives the hash as lowercase hex`() {
        assertEquals(abcSha256, sha256Of(fileOf("abc".toByteArray())))
    }

    @Test
    fun `sha256Of reads a file larger than its buffer`() {
        assertEquals(
            "cdc76e5c9914fb9281a1c7e284d73e67f1809a48a497200e046d39ccc7112cd0",
            sha256Of(fileOf(ByteArray(1_000_000) { 'a'.code.toByte() })),
        )
    }

    @Test
    fun `hasSha256 holds only for the file the hash is of`() {
        assertTrue(hasSha256(fileOf("abc".toByteArray()), abcSha256))
        assertFalse(hasSha256(fileOf("abd".toByteArray()), abcSha256))
        assertFalse(hasSha256(fileOf(ByteArray(0)), abcSha256))
    }

    @Test
    fun `hasSha256 is false for a file that is not there`() {
        assertFalse(hasSha256(File(folder.root, "missing.apk"), abcSha256))
    }
}
