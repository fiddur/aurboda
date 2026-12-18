package net.aurboda.ui.screens

import android.webkit.WebView
import androidx.compose.runtime.staticCompositionLocalOf
import androidx.webkit.WebViewCompat
import kotlinx.serialization.json.Json
import kotlinx.serialization.json.JsonNull
import kotlinx.serialization.json.JsonObject
import kotlinx.serialization.json.JsonPrimitive

/** The page's `window.AurbodaOidc`; must match `NATIVE_OIDC_BRIDGE` in apps/web/src/embed.ts. */
internal const val NATIVE_OIDC_BRIDGE = "AurbodaOidc"

/** `OIDC_PROVIDER_ID_RE` in packages/api-spec/src/schemas/oidc.ts. */
private val PROVIDER_ID_RE = Regex("^[a-z][a-z0-9_-]{1,30}$")

private const val MAX_INVITATION_LENGTH = 2048

/** `EMAIL_MAX_LENGTH` in packages/api-spec/src/schemas/profile.ts: a login hint is the email typed. */
private const val MAX_LOGIN_HINT_LENGTH = 254

/** A provider sign-in an embedded page asks the app to run in a browser tab, keeping the verifier itself. */
sealed class NativeOidcRequest {
    /** [loginHint] is the email the visitor typed, passed to the provider as `login_hint`. */
    data class Link(val providerId: String, val loginHint: String? = null) : NativeOidcRequest()

    data class Signup(
        val providerId: String,
        val invitation: String?,
        val loginHint: String? = null,
    ) : NativeOidcRequest()
}

/**
 * Takes the provider sign-ins an embedded page asks for. Each screen provides only the action it
 * honours (a signed-in page links, the logged-out signup page signs up); null: no page gets the object.
 */
val LocalNativeOidc = staticCompositionLocalOf<((NativeOidcRequest) -> Unit)?> { null }

private fun JsonObject.string(key: String): String? =
    (this[key] as? JsonPrimitive)?.takeIf { it.isString }?.content

/** Absent or null is a null field; a value that is not a string of at most [maxLength] fails the request. */
private sealed class OptionalField {
    data class Value(val value: String?) : OptionalField()

    data object Invalid : OptionalField()
}

private fun JsonObject.optionalString(key: String, maxLength: Int): OptionalField =
    when (this[key]) {
        null, JsonNull -> OptionalField.Value(null)
        else ->
            string(key)?.takeIf { it.length <= maxLength }?.let { OptionalField.Value(it.trim().ifEmpty { null }) }
                ?: OptionalField.Invalid
    }

/**
 * The request in a message, or null unless it came from the main frame of [baseOrigin] and is
 * `{"action":"link","provider_id":…,"login_hint":…?}` or
 * `{"action":"signup","provider_id":…,"invitation":…?,"login_hint":…?}` with a valid provider id, an
 * invitation of a sane length and a login hint no longer than an email.
 */
internal fun nativeOidcRequest(
    data: String?,
    sourceOrigin: String,
    isMainFrame: Boolean,
    baseOrigin: String,
): NativeOidcRequest? {
    if (!isMainFrame || !sameOrigin(sourceOrigin, baseOrigin) || data == null) return null
    val message = runCatching { Json.parseToJsonElement(data) }.getOrNull() as? JsonObject ?: return null
    val providerId = message.string("provider_id")?.takeIf { PROVIDER_ID_RE.matches(it) } ?: return null
    val loginHint =
        when (val hint = message.optionalString("login_hint", MAX_LOGIN_HINT_LENGTH)) {
            is OptionalField.Value -> hint.value
            OptionalField.Invalid -> return null
        }
    return when (message.string("action")) {
        "link" -> NativeOidcRequest.Link(providerId, loginHint)
        "signup" -> {
            val invitation =
                when (message["invitation"]) {
                    null, JsonNull -> null
                    else -> message.string("invitation")?.takeIf { it.length <= MAX_INVITATION_LENGTH } ?: return null
                }
            NativeOidcRequest.Signup(providerId, invitation?.ifEmpty { null }, loginHint)
        }
        else -> null
    }
}

/**
 * Lets the page on [baseOrigin] ask for a provider sign-in through
 * `window.AurbodaOidc.postMessage(…)`, scoped like [installAuthHandback]: the object exists only in
 * frames of [baseOrigin], and only that origin's main frame is heard. No `addJavascriptInterface`
 * fallback, for the same reason. False when the WebView cannot do this (the page then keeps its
 * browser-only text).
 */
internal fun installNativeOidc(webView: WebView, baseOrigin: String, onRequest: (NativeOidcRequest) -> Unit): Boolean {
    if (!canHandBackAuth()) return false
    val listener = WebViewCompat.WebMessageListener { _, message, sourceOrigin, isMainFrame, _ ->
        // `data` throws for a message that is not a string (an ArrayBuffer).
        val data = runCatching { message.data }.getOrNull()
        nativeOidcRequest(data, sourceOrigin.toString(), isMainFrame, baseOrigin)?.let(onRequest)
    }
    return runCatching {
        WebViewCompat.addWebMessageListener(webView, NATIVE_OIDC_BRIDGE, setOf(baseOrigin), listener)
    }.isSuccess
}
