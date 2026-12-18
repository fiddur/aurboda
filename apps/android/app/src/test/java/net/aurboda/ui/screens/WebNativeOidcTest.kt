package net.aurboda.ui.screens

import org.junit.Assert.assertEquals
import org.junit.Assert.assertNull
import org.junit.Test

class WebNativeOidcTest {
    private val base = "https://aurboda.example"

    private fun request(data: String?, sourceOrigin: String = base, isMainFrame: Boolean = true): NativeOidcRequest? =
        nativeOidcRequest(data, sourceOrigin, isMainFrame, base)

    @Test
    fun `reads a link request`() {
        assertEquals(NativeOidcRequest.Link("google"), request("""{"action":"link","provider_id":"google"}"""))
    }

    @Test
    fun `reads a signup request, with or without an invitation`() {
        assertEquals(
            NativeOidcRequest.Signup("work-sso", "inv-1"),
            request("""{"action":"signup","provider_id":"work-sso","invitation":"inv-1"}"""),
        )
        assertEquals(NativeOidcRequest.Signup("google", null), request("""{"action":"signup","provider_id":"google"}"""))
        assertEquals(
            NativeOidcRequest.Signup("google", null),
            request("""{"action":"signup","provider_id":"google","invitation":null}"""),
        )
        val longest = "a".repeat(2048)
        assertEquals(
            NativeOidcRequest.Signup("google", longest),
            request("""{"action":"signup","provider_id":"google","invitation":"$longest"}"""),
        )
    }

    @Test
    fun `reads the login hint of a link or a signup`() {
        assertEquals(
            NativeOidcRequest.Link("dyn-1", "ada@example.org"),
            request("""{"action":"link","provider_id":"dyn-1","login_hint":"ada@example.org"}"""),
        )
        assertEquals(
            NativeOidcRequest.Signup("dyn-1", "inv-1", "ada@example.org"),
            request("""{"action":"signup","provider_id":"dyn-1","invitation":"inv-1","login_hint":"ada@example.org"}"""),
        )
        assertEquals(
            NativeOidcRequest.Link("google", null),
            request("""{"action":"link","provider_id":"google","login_hint":null}"""),
        )
        assertEquals(
            NativeOidcRequest.Link("google", null),
            request("""{"action":"link","provider_id":"google","login_hint":""}"""),
        )
    }

    @Test
    fun `refuses an oversized or non-string login hint`() {
        assertNull(request("""{"action":"link","provider_id":"google","login_hint":"${"a".repeat(255)}"}"""))
        assertNull(request("""{"action":"link","provider_id":"google","login_hint":42}"""))
    }

    @Test
    fun `refuses a message from a sub-frame or another origin`() {
        val link = """{"action":"link","provider_id":"google"}"""
        assertNull(request(link, isMainFrame = false))
        assertNull(request(link, sourceOrigin = "https://evil.example"))
        assertNull(request(link, sourceOrigin = "http://aurboda.example"))
    }

    @Test
    fun `refuses a bad provider id`() {
        for (id in listOf("../x", "Google", "g", "a".repeat(32), "1abc", "")) {
            assertNull(id, request("""{"action":"link","provider_id":"$id"}"""))
        }
        assertNull(request("""{"action":"link","provider_id":7}"""))
        assertNull(request("""{"action":"link"}"""))
    }

    @Test
    fun `refuses an oversized or non-string invitation`() {
        assertNull(request("""{"action":"signup","provider_id":"google","invitation":"${"a".repeat(2049)}"}"""))
        assertNull(request("""{"action":"signup","provider_id":"google","invitation":42}"""))
    }

    @Test
    fun `refuses an unknown action and anything that is not such an object`() {
        assertNull(request("""{"action":"login","provider_id":"google"}"""))
        assertNull(request("""{"provider_id":"google"}"""))
        assertNull(request(null))
        assertNull(request("not json"))
        assertNull(request("""["link","google"]"""))
    }

    @Test
    fun `the object name matches the one the web app posts to`() {
        assertEquals("AurbodaOidc", NATIVE_OIDC_BRIDGE)
    }
}
