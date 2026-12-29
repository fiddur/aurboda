package net.aurboda

import android.content.Context
import androidx.credentials.CredentialManager
import androidx.credentials.GetCredentialRequest
import androidx.credentials.GetCredentialResponse
import androidx.credentials.PublicKeyCredential
import androidx.credentials.exceptions.GetCredentialCancellationException
import androidx.test.core.app.ApplicationProvider
import io.ktor.client.HttpClient
import io.ktor.client.engine.mock.MockEngine
import io.ktor.client.engine.mock.respond
import io.ktor.client.plugins.contentnegotiation.ContentNegotiation
import io.ktor.http.HttpHeaders
import io.ktor.http.HttpStatusCode
import io.ktor.http.headersOf
import io.ktor.serialization.kotlinx.json.json
import io.mockk.coEvery
import io.mockk.mockk
import java.io.IOException
import kotlinx.coroutines.CompletableDeferred
import kotlinx.coroutines.awaitCancellation
import kotlinx.coroutines.cancelAndJoin
import kotlinx.coroutines.launch
import kotlinx.coroutines.test.runTest
import org.junit.Assert.assertEquals
import org.junit.Assert.assertNull
import org.junit.Test
import org.junit.runner.RunWith
import org.robolectric.RobolectricTestRunner
import org.robolectric.annotation.Config

@RunWith(RobolectricTestRunner::class)
@Config(sdk = [34], application = android.app.Application::class)
class PasskeyApiTest {
  private val context = ApplicationProvider.getApplicationContext<Context>()
  private val credentialManager = mockk<CredentialManager>()

  private val json = headersOf(HttpHeaders.ContentType, "application/json")
  private val options = """{"success":true,"options_json":"{\"challenge\":\"abc\",\"rpId\":\"aurboda.example\"}"}"""

  private fun api(engine: MockEngine) =
    PasskeyApi(
      HttpClient(engine) { install(ContentNegotiation) { json(appJson) } },
      credentialManagerFactory = { credentialManager },
    )

  private val api = api(MockEngine { respond(options, headers = json) })

  @Test
  fun `a passkey prompt the user closed is cancelled`() = runTest {
    coEvery { credentialManager.getCredential(any<Context>(), any<GetCredentialRequest>()) } throws
      GetCredentialCancellationException("User cancelled")
    assertEquals(
      PasskeyLoginResult.Error("User cancelled", code = "cancelled"),
      api.login(context, "https://aurboda.example"),
    )
  }

  @Test
  fun `a server that does not answer is told apart from a phone that fails`() = runTest {
    assertEquals(
      PasskeyLoginResult.Error("offline", code = "no_answer"),
      api(MockEngine { throw IOException("offline") }).login(context, "https://aurboda.example"),
    )
    coEvery { credentialManager.getCredential(any<Context>(), any<GetCredentialRequest>()) } throws
      IllegalStateException("No activity")
    assertEquals(
      PasskeyLoginResult.Error("No activity", code = "failed"),
      api.login(context, "https://aurboda.example"),
    )
  }

  /** Answers the options as the server does, and the passkey itself with [status] and [body]. */
  private fun refusing(status: HttpStatusCode, body: String, atOptions: Boolean) =
    MockEngine { request ->
      val refused = atOptions || request.url.encodedPath.endsWith("/auth/verify")
      respond(if (refused) body else options, if (refused) status else HttpStatusCode.OK, json)
    }

  @Test
  fun `a refusal is told in the server's own words, and anything else is no answer of the server`() = runTest {
    coEvery { credentialManager.getCredential(any<Context>(), any<GetCredentialRequest>()) } returns
      GetCredentialResponse(PublicKeyCredential("{}"))
    val tooMany = "Too many requests. Try again in 2 seconds."
    for (atOptions in listOf(true, false)) {
      suspend fun answered(status: HttpStatusCode, body: String) =
        api(refusing(status, body, atOptions)).login(context, "https://aurboda.example")
      assertEquals(
        PasskeyLoginResult.Error(tooMany),
        answered(HttpStatusCode.TooManyRequests, """{"error":"$tooMany","success":false}"""),
      )
      assertEquals(
        PasskeyLoginResult.Error("Verification failed"),
        answered(HttpStatusCode.Unauthorized, """{"error":"Verification failed","success":false,"verified":false}"""),
      )
      assertEquals(
        PasskeyLoginResult.Error("Passkey login failed", code = "no_answer"),
        answered(HttpStatusCode.BadGateway, "<h1>Bad gateway</h1>"),
      )
      val cutShort = answered(HttpStatusCode.OK, """{"succ""") as PasskeyLoginResult.Error
      assertEquals("no_answer", cutShort.code)
    }
  }

  @Test
  fun `a login nobody waits for any more ends without a result`() = runTest {
    val asked = CompletableDeferred<Unit>()
    coEvery { credentialManager.getCredential(any<Context>(), any<GetCredentialRequest>()) } coAnswers {
      asked.complete(Unit)
      awaitCancellation()
    }
    var result: PasskeyLoginResult? = null
    val login = launch { result = api.login(context, "https://aurboda.example") }
    asked.await()
    login.cancelAndJoin()
    assertNull(result)
  }
}
