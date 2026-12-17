package net.aurboda

import io.mockk.coEvery
import io.mockk.mockk
import kotlinx.coroutines.test.runTest
import org.junit.Assert.assertEquals
import org.junit.Assert.assertTrue
import org.junit.Test

class AuthHandbackTest {
    private val server = "https://aurboda.example"

    private fun authApi(info: SessionInfo?): AuthApi =
        mockk<AuthApi>().also { coEvery { it.sessionInfo(server, "new-token") } returns info }

    @Test
    fun `signed in, a token for the same account is taken`() = runTest {
        val decision = verifyHandedBackToken(authApi(SessionInfo("alice", isAdmin = true)), server, "new-token", "alice")
        assertEquals(HandbackDecision.Accept(username = "alice", isAdmin = true), decision)
    }

    @Test
    fun `signed in, a token for another account is refused`() = runTest {
        val decision = verifyHandedBackToken(authApi(SessionInfo("mallory", isAdmin = false)), server, "new-token", "alice")
        assertTrue(decision is HandbackDecision.Reject)
    }

    @Test
    fun `a token the server does not accept is refused`() = runTest {
        val decision = verifyHandedBackToken(authApi(null), server, "new-token", "alice")
        assertTrue(decision is HandbackDecision.Reject)
    }

    @Test
    fun `logged out, the server's account is taken`() = runTest {
        val decision = verifyHandedBackToken(authApi(SessionInfo("newbie", isAdmin = false)), server, "new-token", null)
        assertEquals(HandbackDecision.Accept(username = "newbie", isAdmin = false), decision)
    }
}
