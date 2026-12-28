package net.aurboda.update

import java.io.File
import java.io.IOException
import java.security.MessageDigest

fun sha256Of(file: File): String {
    val digest = MessageDigest.getInstance("SHA-256")
    file.inputStream().use { input ->
        val buffer = ByteArray(64 * 1024)
        while (true) {
            val read = input.read(buffer)
            if (read < 0) break
            digest.update(buffer, 0, read)
        }
    }
    return digest.digest().joinToString("") { "%02x".format(it) }
}

/** False also for a file that is not there or cannot be read. */
fun hasSha256(file: File, expected: String): Boolean =
    try {
        sha256Of(file) == expected
    } catch (_: IOException) {
        false
    }
