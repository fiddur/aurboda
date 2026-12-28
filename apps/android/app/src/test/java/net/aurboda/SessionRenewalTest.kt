package net.aurboda

import io.ktor.client.HttpClient
import io.ktor.client.engine.mock.MockEngine
import io.ktor.client.engine.mock.respond
import io.ktor.client.plugins.contentnegotiation.ContentNegotiation
import io.ktor.client.request.HttpRequestData
import io.ktor.http.HttpHeaders
import io.ktor.http.HttpMethod
import io.ktor.http.HttpStatusCode
import io.ktor.http.headersOf
import io.ktor.serialization.kotlinx.json.json
import kotlinx.coroutines.test.runTest
import org.junit.Assert.assertEquals
import org.junit.Assert.assertFalse
import org.junit.Assert.assertNull
import org.junit.Assert.assertTrue
import org.junit.Test
import org.junit.runner.RunWith
import org.robolectric.RobolectricTestRunner
import org.robolectric.annotation.Config

// Robolectric only for android.util.Log.
@RunWith(RobolectricTestRunner::class)
@Config(sdk = [34], application = android.app.Application::class)
class SessionRenewalTest {
  private val day = RENEW_SESSION_AFTER_MILLIS
  private val now = 1_800_000_000_000L
  private val signedIn = CredentialsManager.Credentials("https://aurboda.example", "alice", "tok-1")

  /** The stored credentials, replaced the way [CredentialsManager.replaceToken] does. */
  private class Stored(var credentials: CredentialsManager.Credentials?) {
    fun replace(expected: CredentialsManager.Credentials, token: String, renewedAt: Long): Boolean {
      if (credentials != expected) return false
      credentials = expected.copy(authToken = token, tokenRenewedAt = renewedAt)
      return true
    }
  }

  private suspend fun renew(stored: Stored, request: suspend (CredentialsManager.Credentials) -> String?): Boolean =
    renewSession({ stored.credentials }, stored::replace, request) { now }

  @Test
  fun `a token is due when it was never renewed, a day after its renewal, or when the clock was set back`() {
    assertTrue(isSessionRenewalDue(null, now))
    assertFalse(isSessionRenewalDue(now, now))
    assertFalse(isSessionRenewalDue(now - day + 1, now))
    assertTrue(isSessionRenewalDue(now - day, now))
    assertTrue(isSessionRenewalDue(now + 1, now))
  }

  @Test
  fun `a sign-in's token is swapped and stored with the time, then left for a day`() = runTest {
    val stored = Stored(signedIn)
    assertTrue(renew(stored) { "renewed-${it.authToken}" })
    assertEquals(signedIn.copy(authToken = "renewed-tok-1", tokenRenewedAt = now), stored.credentials)

    assertFalse(renew(stored) { error("not due") })
  }

  @Test
  fun `a renewal that fails keeps the token, still due`() = runTest {
    val stored = Stored(signedIn)
    assertFalse(renew(stored) { null })
    assertEquals(signedIn, stored.credentials)
  }

  @Test
  fun `nothing is asked while signed out`() = runTest {
    assertFalse(renew(Stored(null)) { error("signed out") })
  }

  @Test
  fun `a renewed token does not undo a sign-out or a newer token`() = runTest {
    val signedOut = Stored(signedIn)
    assertFalse(renew(signedOut) { signedOut.credentials = null; "renewed" })
    assertNull(signedOut.credentials)

    val handedBack = signedIn.copy(authToken = "handed-back")
    val replaced = Stored(signedIn)
    assertFalse(renew(replaced) { replaced.credentials = handedBack; "renewed" })
    assertEquals(handedBack, replaced.credentials)
  }

  private fun client(seen: MutableList<HttpRequestData>, status: HttpStatusCode, body: String): HttpClient =
    HttpClient(
      MockEngine { request ->
        seen += request
        respond(content = body, status = status, headers = headersOf(HttpHeaders.ContentType, "application/json"))
      },
    ) { install(ContentNegotiation) { json(appJson) } }

  @Test
  fun `the renewal posts the token and takes the server's new one`() = runTest {
    val seen = mutableListOf<HttpRequestData>()
    val http = client(seen, HttpStatusCode.OK, """{"success":true,"token":"tok-2"}""")

    assertEquals("tok-2", requestSessionRenewal(http, signedIn.apiUrl, signedIn.authToken))

    val request = seen.single()
    assertEquals(HttpMethod.Post, request.method)
    assertEquals("https://aurboda.example/api/auth/session/renew", request.url.toString())
    assertEquals("Bearer tok-1", request.headers[HttpHeaders.Authorization])
  }

  @Test
  fun `a server that refuses, does not know the route or answers something else renews nothing`() = runTest {
    val answers = listOf(
      HttpStatusCode.Unauthorized to """{"error":"Invalid token"}""",
      HttpStatusCode.NotFound to """{"error":"Not found"}""",
      HttpStatusCode.OK to "<html></html>",
    )
    for ((status, body) in answers) {
      assertNull("$status", requestSessionRenewal(client(mutableListOf(), status, body), signedIn.apiUrl, "tok-1"))
    }
  }
}
