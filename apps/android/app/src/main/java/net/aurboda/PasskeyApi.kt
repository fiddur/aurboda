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
import androidx.credentials.exceptions.GetCredentialProviderConfigurationException
import androidx.credentials.exceptions.GetCredentialUnsupportedException
import androidx.credentials.exceptions.NoCredentialException
import io.ktor.client.HttpClient
import io.ktor.client.call.body
import io.ktor.client.engine.android.Android
import io.ktor.client.plugins.contentnegotiation.ContentNegotiation
import io.ktor.client.request.post
import io.ktor.client.request.setBody
import io.ktor.client.statement.bodyAsText
import io.ktor.http.ContentType
import io.ktor.http.contentType
import io.ktor.http.isSuccess
import io.ktor.serialization.kotlinx.json.json
import kotlinx.coroutines.CancellationException
import kotlinx.serialization.json.Json
import kotlinx.serialization.json.JsonObject
import kotlinx.serialization.json.contentOrNull
import kotlinx.serialization.json.jsonObject
import kotlinx.serialization.json.jsonPrimitive
import net.aurboda.api.models.WebAuthnAuthOptionsResponse
import net.aurboda.api.models.WebAuthnAuthVerifyBody
import net.aurboda.api.models.WebAuthnAuthVerifyResponse

private const val TAG = "PasskeyApi"

internal const val PASSKEY_DOCS_URL =
  "https://github.com/fiddur/aurboda/blob/main/docs/passkeys.md#linking-the-android-app-to-your-domain"

/** The `rpId` of a PublicKeyCredentialRequestOptions JSON, or null when it names none. */
internal fun passkeyRpId(requestJson: String): String? =
  runCatching { Json.parseToJsonElement(requestJson).jsonObject["rpId"]?.jsonPrimitive?.contentOrNull }
    .getOrNull()
    ?.takeIf { it.isNotBlank() }

/**
 * A password manager (Bitwarden, Play Services for security keys, ...) refuses
 * the app when Google's Digital Asset Links check of the RP ID's
 * assetlinks.json fails, which on a self-hosted server is a setup problem the
 * provider's own message does not name. Google fetches the file from the RP ID,
 * which `WEBAUTHN_RP_ID` can set to a parent domain of the server host.
 */
internal fun passkeyLoginError(e: GetCredentialException, rpId: String?, serverUrl: String): PasskeyLoginResult.Error {
  val base = e.message?.takeIf { it.isNotBlank() } ?: "Passkey unavailable"
  return when (e) {
    is GetCredentialCancellationException,
    is GetCredentialInterruptedException -> PasskeyLoginResult.Error(base, code = "cancelled")
    is NoCredentialException -> PasskeyLoginResult.Error(base)
    is GetCredentialProviderConfigurationException,
    is GetCredentialUnsupportedException -> PasskeyLoginResult.Error(base, code = "unsupported")
    else -> PasskeyLoginResult.Error(withAssetLinksHelp(base, rpId, serverUrl), helpUrl = PASSKEY_DOCS_URL)
  }
}

/** [base] followed by where a self-hoster's asset-links file must be for the app to be accepted. */
internal fun withAssetLinksHelp(base: String, rpId: String?, serverUrl: String): String {
  val host = runCatching { java.net.URI(serverUrl).host }.getOrNull() ?: serverUrl
  val assetLinksHost = rpId ?: host
  return "$base\n\nIf $host is a self-hosted server: password managers only accept this app when " +
    "https://$assetLinksHost/.well-known/assetlinks.json lists it and Google can fetch that file from the internet. " +
    "The server needs Aurboda 1.0.4172 or newer."
}

/**
 * A browser lets a site ask only for passkeys of its own host or a parent domain of it. Credential
 * Manager checks the app against the RP ID instead, and this app is linked to every server it is
 * built for, so without this check a server could ask for a passkey of another one and relay the
 * answer there.
 */
internal fun passkeyRpMatchesServer(rpId: String?, serverUrl: String): Boolean {
  val host = runCatching { java.net.URI(serverUrl).host }.getOrNull()?.let(::normalizedHost)
  val rp = rpId?.let(::normalizedHost)
  if (host.isNullOrEmpty() || rp.isNullOrEmpty()) return false
  if (host == rp) return true
  // A parent domain needs two labels (never a bare TLD), and an IP address has no parent domains.
  return !isIpAddress(host) && rp.contains('.') && host.endsWith(".$rp")
}

private fun normalizedHost(host: String): String = host.lowercase().trimEnd('.').removePrefix("[").removeSuffix("]")

private val IPV4_RE = Regex("""^\d{1,3}(\.\d{1,3}){3}$""")

private fun isIpAddress(host: String): Boolean = host.contains(':') || IPV4_RE.matches(host)

internal fun passkeyOtherSiteError(rpId: String?, serverUrl: String): PasskeyLoginResult.Error {
  val host = runCatching { java.net.URI(serverUrl).host }.getOrNull() ?: serverUrl
  return PasskeyLoginResult.Error(
    "This server asked for a passkey of ${rpId ?: "an unnamed site"}, which is not its own address ($host). " +
      "The app only uses a passkey with the server it was made for.",
  )
}

private const val PASSKEY_LOGIN_FAILED_MESSAGE = "Passkey login failed"

/** The server's own words in the [body] of a refusal. Without any, something else answered in its place. */
private fun passkeyRefusal(body: String): PasskeyLoginResult.Error =
  errorBodyMessage(body)?.let { PasskeyLoginResult.Error(it) }
    ?: PasskeyLoginResult.Error(PASSKEY_LOGIN_FAILED_MESSAGE, code = "no_answer")

sealed class PasskeyLoginResult {
  data class Success(val username: String, val token: String) : PasskeyLoginResult()

  /** [code] is `cancelled`, `unsupported`, `no_answer` ([requestErrorCode]) or `failed`. */
  data class Error(
    val message: String,
    val helpUrl: String? = null,
    val code: String = "failed",
  ) : PasskeyLoginResult()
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
    var rpId: String? = null
    return try {
      // /auth/options expects an empty body — see schema (always discoverable).
      val optionsAnswer = httpClient.post("$base/api/webauthn/auth/options") {
        contentType(ContentType.Application.Json)
        setBody(JsonObject(emptyMap()))
      }
      if (!optionsAnswer.status.isSuccess()) return passkeyRefusal(optionsAnswer.bodyAsText())

      val requestJson = optionsAnswer.body<WebAuthnAuthOptionsResponse>().optionsJson
      rpId = passkeyRpId(requestJson)
      if (!passkeyRpMatchesServer(rpId, base)) return passkeyOtherSiteError(rpId, base)

      val credentialManager = credentialManagerFactory(context)
      val getRequest = GetCredentialRequest(
        listOf(GetPublicKeyCredentialOption(requestJson = requestJson)),
      )
      val response = credentialManager.getCredential(context, getRequest)
      val credential = response.credential
      if (credential !is PublicKeyCredential) {
        return PasskeyLoginResult.Error("Unexpected credential type: ${credential.type}")
      }

      val verifyAnswer = httpClient.post("$base/api/webauthn/auth/verify") {
        contentType(ContentType.Application.Json)
        setBody(WebAuthnAuthVerifyBody(responseJson = credential.authenticationResponseJson))
      }
      if (!verifyAnswer.status.isSuccess()) return passkeyRefusal(verifyAnswer.bodyAsText())

      val verifyResp = verifyAnswer.body<WebAuthnAuthVerifyResponse>()
      val token = verifyResp.token
      val username = verifyResp.username
      if (verifyResp.verified && token != null && username != null) {
        PasskeyLoginResult.Success(username = username, token = token)
      } else {
        PasskeyLoginResult.Error(verifyResp.error ?: "Verification failed")
      }
    } catch (e: GetCredentialException) {
      Log.e(TAG, "Credential Manager error: ${e.message}", e)
      passkeyLoginError(e, rpId, base)
    } catch (e: CancellationException) {
      throw e
    } catch (e: Exception) {
      Log.e(TAG, "Passkey login failed: ${e.message}", e)
      PasskeyLoginResult.Error(e.message ?: PASSKEY_LOGIN_FAILED_MESSAGE, code = requestErrorCode(e))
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
