package net.aurboda

import android.content.Context
import android.util.Log
import androidx.credentials.CreatePublicKeyCredentialRequest
import androidx.credentials.CreatePublicKeyCredentialResponse
import androidx.credentials.CredentialManager
import androidx.credentials.exceptions.CreateCredentialCancellationException
import androidx.credentials.exceptions.CreateCredentialException
import androidx.credentials.exceptions.CreateCredentialInterruptedException
import androidx.credentials.exceptions.CreateCredentialNoCreateOptionException
import androidx.credentials.exceptions.CreateCredentialProviderConfigurationException
import androidx.credentials.exceptions.CreateCredentialUnsupportedException
import kotlinx.coroutines.CancellationException
import kotlinx.serialization.json.Json
import kotlinx.serialization.json.JsonObject
import kotlinx.serialization.json.JsonPrimitive

private const val TAG = "PasskeyCreation"

internal const val PASSKEY_CANCELLED_MESSAGE = "Passkey prompt was cancelled."

internal const val PASSKEY_UNSUPPORTED_MESSAGE =
  "This device has no passkey provider the app can use. " +
    "Android 14 or newer with a password manager that supports passkeys is needed."

/** Makes a passkey from PublicKeyCredentialCreationOptions JSON and returns the registration response JSON. */
interface PasskeyCreator {
  suspend fun create(context: Context, requestJson: String): String
}

/** [context] must be an Activity: Credential Manager shows its prompt over it. */
object CredentialManagerPasskeyCreator : PasskeyCreator {
  override suspend fun create(context: Context, requestJson: String): String {
    val response = CredentialManager.create(context).createCredential(
      context,
      CreatePublicKeyCredentialRequest(requestJson),
    )
    return (response as? CreatePublicKeyCredentialResponse)?.registrationResponseJson
      ?: throw IllegalStateException("Unexpected credential type: ${response.type}")
  }
}

/** The creator the app uses; the instrumented tests swap in a software authenticator. */
object PasskeyCreation {
  @Volatile
  var creator: PasskeyCreator = CredentialManagerPasskeyCreator
}

/** The `rp.id` of PublicKeyCredentialCreationOptions JSON, or null when it names none. */
internal fun passkeyCreationRpId(optionsJson: String): String? {
  val options = runCatching { Json.parseToJsonElement(optionsJson) }.getOrNull() as? JsonObject ?: return null
  val rp = options["rp"] as? JsonObject ?: return null
  val id = rp["id"] as? JsonPrimitive ?: return null
  return id.content.takeIf { id.isString && it.isNotBlank() }
}

sealed class PasskeyCreateResult {
  data class Created(val responseJson: String) : PasskeyCreateResult()

  /** [code] is one of `cancelled`, `unsupported`, `other_site`, `busy` or `failed` (see WebNativePasskey.kt). */
  data class Failed(val code: String, val message: String, val helpUrl: String? = null) : PasskeyCreateResult()
}

/**
 * Creates a passkey for [serverUrl] from the creation options its page fetched, refusing options
 * for another site before any prompt (see [passkeyRpMatchesServer]).
 */
suspend fun createPasskeyForServer(
  context: Context,
  serverUrl: String,
  optionsJson: String,
  creator: PasskeyCreator = PasskeyCreation.creator,
): PasskeyCreateResult {
  val base = serverUrl.trimEnd('/')
  val rpId = passkeyCreationRpId(optionsJson)
  if (!passkeyRpMatchesServer(rpId, base)) {
    return PasskeyCreateResult.Failed("other_site", passkeyOtherSiteError(rpId, base).message)
  }
  return try {
    PasskeyCreateResult.Created(creator.create(context, optionsJson))
  } catch (e: CancellationException) {
    throw e
  } catch (e: CreateCredentialException) {
    Log.e(TAG, "Credential Manager error: ${e.message}", e)
    passkeyCreateError(e, rpId, base)
  } catch (e: Exception) {
    Log.e(TAG, "Passkey creation failed: ${e.message}", e)
    PasskeyCreateResult.Failed("failed", e.message?.takeIf { it.isNotBlank() } ?: "Passkey creation failed")
  }
}

internal fun passkeyCreateError(e: CreateCredentialException, rpId: String?, serverUrl: String): PasskeyCreateResult.Failed =
  when (e) {
    is CreateCredentialCancellationException,
    is CreateCredentialInterruptedException -> PasskeyCreateResult.Failed("cancelled", PASSKEY_CANCELLED_MESSAGE)
    is CreateCredentialUnsupportedException,
    is CreateCredentialProviderConfigurationException,
    is CreateCredentialNoCreateOptionException -> PasskeyCreateResult.Failed("unsupported", PASSKEY_UNSUPPORTED_MESSAGE)
    else -> PasskeyCreateResult.Failed(
      "failed",
      withAssetLinksHelp(e.message?.takeIf { it.isNotBlank() } ?: "Passkey creation failed", rpId, serverUrl),
      PASSKEY_DOCS_URL,
    )
  }
