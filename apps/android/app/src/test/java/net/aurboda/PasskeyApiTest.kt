package net.aurboda

import android.content.Context
import androidx.credentials.CredentialManager
import androidx.credentials.GetCredentialRequest
import androidx.credentials.exceptions.GetCredentialCancellationException
import androidx.test.core.app.ApplicationProvider
import io.ktor.client.HttpClient
import io.ktor.client.engine.mock.MockEngine
import io.ktor.client.engine.mock.respond
import io.ktor.client.plugins.contentnegotiation.ContentNegotiation
import io.ktor.http.HttpHeaders
import io.ktor.http.headersOf
import io.ktor.serialization.kotlinx.json.json
import io.mockk.coEvery
import io.mockk.mockk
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

  private val api =
    PasskeyApi(
      HttpClient(
        MockEngine {
          respond(
            """{"success":true,"options_json":"{\"challenge\":\"abc\",\"rpId\":\"aurboda.example\"}"}""",
            headers = headersOf(HttpHeaders.ContentType, "application/json"),
          )
        },
      ) { install(ContentNegotiation) { json(appJson) } },
      credentialManagerFactory = { credentialManager },
    )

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
