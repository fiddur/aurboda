package net.aurboda.ui.screens

import org.junit.Assert.assertEquals
import org.junit.Assert.assertFalse
import org.junit.Assert.assertNull
import org.junit.Assert.assertTrue
import org.junit.Test

class WebAuthHandbackTest {
    private val base = "https://aurboda.example"

    private fun token(data: String?, sourceOrigin: String = base, isMainFrame: Boolean = true): String? =
        handbackToken(data, sourceOrigin, isMainFrame, base)

    @Test
    fun `takes the token from the main frame of the server's origin`() {
        assertEquals("t", token("""{"token":"t"}"""))
    }

    @Test
    fun `refuses a message from a sub-frame`() {
        assertNull(token("""{"token":"t"}""", isMainFrame = false))
    }

    @Test
    fun `refuses a message from another origin`() {
        assertNull(token("""{"token":"t"}""", sourceOrigin = "https://evil.example"))
        assertNull(token("""{"token":"t"}""", sourceOrigin = "https://aurboda.example:8443"))
        assertNull(token("""{"token":"t"}""", sourceOrigin = "http://aurboda.example"))
    }

    @Test
    fun `refuses anything but an object with a usable token`() {
        assertNull(token(null))
        assertNull(token("not json"))
        assertNull(token("""["t"]"""))
        assertNull(token("""{}"""))
        assertNull(token("""{"token":""}"""))
        assertNull(token("""{"token":"   "}"""))
        assertNull(token("""{"token":123}"""))
        assertNull(token("""{"token":null}"""))
        assertNull(token("""{"token":"${"a".repeat(4097)}"}"""))
        assertEquals("a".repeat(4096), token("""{"token":"${"a".repeat(4096)}"}"""))
    }

    @Test
    fun `sameOrigin ignores case and default ports`() {
        assertTrue(sameOrigin("https://Aurboda.Example", "HTTPS://aurboda.example"))
        assertTrue(sameOrigin("https://aurboda.example:443", "https://aurboda.example"))
        assertTrue(sameOrigin("http://localhost:80", "http://localhost"))
        assertTrue(sameOrigin("http://10.0.2.2:3000", "http://10.0.2.2:3000"))
        assertFalse(sameOrigin("http://10.0.2.2:3000", "http://10.0.2.2:3001"))
        assertFalse(sameOrigin("https://aurboda.example", "http://aurboda.example"))
        assertFalse(sameOrigin("https://aurboda.example", "https://aurboda.example.evil"))
        assertFalse(sameOrigin("not a url", "not a url"))
    }

    @Test
    fun `the object name matches the one the web app posts to`() {
        assertEquals("AurbodaAuthHandback", AUTH_HANDBACK_BRIDGE)
    }
}
