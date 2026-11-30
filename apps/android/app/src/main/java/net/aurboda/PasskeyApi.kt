package net.aurboda

import android.content.Context
import android.util.Log
import androidx.credentials.CredentialManager
import androidx.credentials.GetCredentialRequest
import androidx.credentials.GetPublicKeyCredentialOption
import androidx.credentials.PublicKeyCredential
import androidx.credentials.exceptions.GetCredentialCancellationException
import androidx.credentials.exceptions.GetCredentialException
import androidx.credentials.exceptions.GetCredentialInterruptedException
import androidx.credentials.exceptions.NoCredentialException
import io.ktor.client.HttpClient
import io.ktor.client.call.body
import io.ktor.client.engine.android.Android
import io.ktor.client.plugins.contentnegotiation.ContentNegotiation
import io.ktor.client.request.post
import io.ktor.client.request.setBody
import io.ktor.http.ContentType
import io.ktor.http.contentType
import io.ktor.serialization.kotlinx.json.json
import kotlinx.serialization.json.JsonObject
import net.aurboda.api.models.WebAuthnAuthOptionsResponse
import net.aurboda.api.models.WebAuthnAuthVerifyBody
import net.aurboda.api.models.WebAuthnAuthVerifyResponse

private const val TAG = "PasskeyApi"

private const val PASSKEY_DOCS_URL =
  "https://github.com/fiddur/aurboda/blob/main/docs/passkeys.md#linking-the-android-app-to-your-domain"

/**
 * A password manager (Bitwarden, Play Services for security keys, ...) refuses
 * the app when Google's Digital Asset Links check of the server's
 * assetlinks.json fails, which on a self-hosted server is a setup problem the
 * provider's own message does not name.
 */
internal fun passkeyErrorMessage(e: GetCredentialException, serverUrl: String): String {
  val base = e.message?.takeIf { it.isNotBlank() } ?: "Passkey unavailable"
  when (e) {
    is GetCredentialCancellationException, is GetCredentialInterruptedException, is NoCredentialException -> return base
  }
  val host = runCatching { java.net.URI(serverUrl).host }.getOrNull() ?: serverUrl
  return "$base\n\nIf $host is a self-hosted server: password managers only accept this app when " +
    "https://$host/.well-known/assetlinks.json lists it and Google can fetch that file from the internet. " +
    "The server needs Aurboda 1.0.4172 or newer. See $PASSKEY_DOCS_URL"
}

sealed class PasskeyLoginResult {
  data class Success(val username: String, val token: String) : PasskeyLoginResult()
  data class Error(val message: String) : PasskeyLoginResult()
}

/**
 * Passkey login via Android's Credential Manager API.
 *
 * The flow:
 *  1. POST /api/webauthn/auth/options → get the WebAuthn request JSON
 *  2. Pass it to CredentialManager.getCredential() so the user can pick a
 *     passkey from the system UI (or 1Password, Google Password Manager, etc.)
 *  3. POST the resulting assertion JSON to /api/webauthn/auth/verify and
 *     receive an Aurboda auth token on success.
 */
class PasskeyApi(
  private val httpClient: HttpClient,
  private val credentialManagerFactory: (Context) -> CredentialManager = { CredentialManager.create(it) },
) {

  suspend fun login(context: Context, serverUrl: String): PasskeyLoginResult {
    val base = serverUrl.trimEnd('/')
    Log.d(TAG, "Passkey login to: $base")
    return try {
      // /auth/options expects an empty body — see schema (always discoverable).
      val optionsResp = httpClient.post("$base/api/webauthn/auth/options") {
        contentType(ContentType.Application.Json)
        setBody(JsonObject(emptyMap()))
      }.body<WebAuthnAuthOptionsResponse>()

      val requestJson = optionsResp.optionsJson

      val credentialManager = credentialManagerFactory(context)
      val getRequest = GetCredentialRequest(
        listOf(GetPublicKeyCredentialOption(requestJson = requestJson)),
      )
      val response = credentialManager.getCredential(context, getRequest)
      val credential = response.credential
      if (credential !is PublicKeyCredential) {
        return PasskeyLoginResult.Error("Unexpected credential type: ${credential.type}")
      }

      val verifyResp = httpClient.post("$base/api/webauthn/auth/verify") {
        contentType(ContentType.Application.Json)
        setBody(WebAuthnAuthVerifyBody(responseJson = credential.authenticationResponseJson))
      }.body<WebAuthnAuthVerifyResponse>()

      val token = verifyResp.token
      val username = verifyResp.username
      if (verifyResp.verified && token != null && username != null) {
        PasskeyLoginResult.Success(username = username, token = token)
      } else {
        PasskeyLoginResult.Error(verifyResp.error ?: "Verification failed")
      }
    } catch (e: GetCredentialException) {
      Log.e(TAG, "Credential Manager error: ${e.message}", e)
      PasskeyLoginResult.Error(passkeyErrorMessage(e, base))
    } catch (e: Exception) {
      Log.e(TAG, "Passkey login failed: ${e.message}", e)
      PasskeyLoginResult.Error(e.message ?: "Passkey login failed")
    }
  }

  companion object {
    fun create(): PasskeyApi {
      val client = HttpClient(Android) {
        install(ContentNegotiation) {
          json(appJson)
        }
      }
      return PasskeyApi(client)
    }
  }
}
