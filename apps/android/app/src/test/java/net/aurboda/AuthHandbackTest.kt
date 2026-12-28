package net.aurboda

import io.mockk.coEvery
import io.mockk.mockk
import kotlinx.coroutines.test.runTest
import org.junit.Assert.assertEquals
import org.junit.Assert.assertNull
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

    private val signedIn = CredentialsManager.Credentials(server, "alice", "old-token")

    @Test
    fun `a confirmed token is stored for the signed-in account`() = runTest {
        val stored = mutableListOf<HandbackDecision.Accept>()
        val refusal = takeHandedBackToken(authApi(SessionInfo("alice", isAdmin = false)), "new-token", { signedIn }) { _, accepted ->
            stored += accepted
        }
        assertNull(refusal)
        assertEquals(listOf(HandbackDecision.Accept(username = "alice", isAdmin = false)), stored)
    }

    @Test
    fun `a token renewed while the check was out gives way to the handed-back one`() = runTest {
        var current = signedIn
        val api = mockk<AuthApi>()
        coEvery { api.sessionInfo(server, "new-token") } answers {
            current = signedIn.copy(authToken = "renewed", tokenRenewedAt = 1)
            SessionInfo("alice", isAdmin = false)
        }
        val replaced = mutableListOf<String>()
        assertNull(takeHandedBackToken(api, "new-token", { current }) { previous, _ -> replaced += previous.authToken })
        assertEquals(listOf("renewed"), replaced)
    }

    @Test
    fun `nothing is stored after a sign-out, for the token held already, or when a later token ended it`() = runTest {
        val store = { _: CredentialsManager.Credentials, _: HandbackDecision.Accept -> error("stored") }
        val api = mockk<AuthApi>()

        var current: CredentialsManager.Credentials? = signedIn
        coEvery { api.sessionInfo(server, "new-token") } answers {
            current = null
            SessionInfo("alice", isAdmin = false)
        }
        assertNull(takeHandedBackToken(api, "new-token", { current }, store))
        assertNull(takeHandedBackToken(api, "new-token", { signedIn.copy(authToken = "new-token") }, store))

        current = signedIn
        coEvery { api.sessionInfo(server, "new-token") } answers {
            current = signedIn.copy(authToken = "later-token")
            SessionInfo("alice", isAdmin = false)
        } andThen null
        assertEquals("The server did not accept the token", takeHandedBackToken(api, "new-token", { current }, store))
    }
}
