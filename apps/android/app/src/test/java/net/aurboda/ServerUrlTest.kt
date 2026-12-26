package net.aurboda

import org.junit.Assert.assertEquals
import org.junit.Assert.assertNull
import org.junit.Test

class ServerUrlTest {

    private fun local(url: String) = ServerUrlCheck.LocalUnencrypted(url, loopback = false)

    private fun loopback(url: String) = ServerUrlCheck.LocalUnencrypted(url, loopback = true)

    private fun assertChecks(vararg expected: Pair<String, ServerUrlCheck>) {
        for ((input, check) in expected) assertEquals(input, check, checkServerUrl(input))
    }

    @Test
    fun `https is encrypted and normalised`() = assertChecks(
        "https://aurboda.net" to ServerUrlCheck.Encrypted("https://aurboda.net"),
        "aurboda.net" to ServerUrlCheck.Encrypted("https://aurboda.net"),
        "localhost:8080" to ServerUrlCheck.Encrypted("https://localhost:8080"),
        "https://aurboda.net/" to ServerUrlCheck.Encrypted("https://aurboda.net"),
        "https://example.com/aurboda//" to ServerUrlCheck.Encrypted("https://example.com/aurboda"),
        "HTTPS://Aurboda.NET/Path" to ServerUrlCheck.Encrypted("https://aurboda.net/Path"),
        "  https://aurboda.net \n" to ServerUrlCheck.Encrypted("https://aurboda.net"),
        "https://8.8.8.8:8443" to ServerUrlCheck.Encrypted("https://8.8.8.8:8443"),
    )

    @Test
    fun `http on this device is loopback`() = assertChecks(
        "http://localhost:8080" to loopback("http://localhost:8080"),
        "HTTP://LocalHost:8080/" to loopback("http://localhost:8080"),
        "http://aurboda.localhost" to loopback("http://aurboda.localhost"),
        "http://127.0.0.1" to loopback("http://127.0.0.1"),
        "http://127.8.9.1:81" to loopback("http://127.8.9.1:81"),
        "http://[::1]:8080" to loopback("http://[::1]:8080"),
        "http://[0:0:0:0:0:0:0:1]" to loopback("http://[0:0:0:0:0:0:0:1]"),
    )

    @Test
    fun `http on a private network is local`() {
        for (url in listOf(
            "http://10.0.2.2:8080",
            "http://192.168.1.5:3000",
            "http://172.16.0.1",
            "http://172.31.255.255",
            "http://169.254.1.1",
            "http://100.64.1.2",
            "http://100.127.1.2",
            "http://[fd00::1]",
            "http://[fc00::1]:3000",
            "http://[fe80::1]",
            "http://[febf::1]",
            "http://nas:8080",
            "http://nas.local",
            "http://box.lan",
            "http://aurboda.internal",
            "http://aurboda.home.arpa/app",
        )) {
            assertEquals(url, local(url), checkServerUrl(url))
        }
    }

    @Test
    fun `http anywhere else is refused`() {
        for (url in listOf(
            "http://example.com",
            "http://8.8.8.8",
            "http://172.15.0.1",
            "http://172.32.0.1",
            "http://192.169.0.1",
            "http://100.63.0.1",
            "http://100.128.0.1",
            "http://11.0.0.1",
            "http://[2001:db8::1]",
            "http://[fec0::1]",
            "http://[1::]",
            "http://[::1:0]",
            "http://10.example.com",
            "http://127.0.0.1.example.com",
            "http://localhost.example.com",
            "http://notlocalhost.com",
            "http://nas.local.example.com",
        )) {
            assertEquals(url, ServerUrlCheck.PublicUnencrypted, checkServerUrl(url))
        }
    }

    @Test
    fun `a number a browser reads as an address is not a local name`() {
        for (url in listOf("http://134744072", "http://0x08080808", "http://010.8.8.8")) {
            assertNull(url, checkServerUrl(url).allowedUrl())
        }
    }

    @Test
    fun `what is no server address is invalid`() {
        for (input in listOf(
            "",
            "   ",
            "http://",
            "https://",
            "https:",
            "ftp://x",
            "ftp://nas.local",
            "mailto:me@example.com",
            "https://exa mple.com",
            "http://user:pw@10.0.0.1",
            "https://user@aurboda.net",
            "https://:8080",
        )) {
            assertEquals(input, ServerUrlCheck.Invalid, checkServerUrl(input))
        }
    }

    @Test
    fun `only an unencrypted server off this device has a message`() {
        assertEquals(PUBLIC_UNENCRYPTED_MESSAGE, checkServerUrl("http://example.com").message())
        assertEquals(LOCAL_UNENCRYPTED_MESSAGE, checkServerUrl("http://10.0.2.2:8080").message())
        for (input in listOf("https://aurboda.net", "http://localhost:8080", "")) {
            assertNull(input, checkServerUrl(input).message())
        }
    }
}
