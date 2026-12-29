package net.aurboda.ui.screens

import android.webkit.WebView
import androidx.compose.runtime.staticCompositionLocalOf
import androidx.webkit.WebViewCompat
import kotlinx.coroutines.CoroutineScope
import kotlinx.coroutines.Job
import kotlinx.coroutines.launch
import kotlinx.serialization.json.buildJsonObject
import kotlinx.serialization.json.put
import kotlinx.serialization.json.putJsonObject
import net.aurboda.NativeConfirmResult

/** The page's `window.AurbodaConfirm`; must match `NATIVE_CONFIRM_BRIDGE` in apps/web/src/embed.ts. */
internal const val NATIVE_CONFIRM_BRIDGE = "AurbodaConfirm"

internal const val CONFIRM_REPLACED_MESSAGE = "Another sign-in was started."

/** How the user of an embedded page wants to show who they are, for the app to run as on its login screen. */
sealed class NativeConfirmRequest {
    /** The page's own name for the request: the answer carries it. */
    abstract val id: String

    data class Passkey(override val id: String) : NativeConfirmRequest()

    /** [loginHint] is the account's email, passed to the provider as `login_hint`. */
    data class Provider(
        override val id: String,
        val providerId: String,
        val loginHint: String? = null,
    ) : NativeConfirmRequest()
}

/**
 * Signs the user of the app in again for an embedded page, and keeps the new session before it
 * answers. Null: no page gets the object.
 */
val LocalNativeConfirm = staticCompositionLocalOf<(suspend (NativeConfirmRequest) -> NativeConfirmResult)?> { null }

/**
 * The request in a message, or null unless it came from the main frame of [baseOrigin] and is
 * `{"id":…,"method":"passkey"}` or `{"id":…,"method":"provider","provider_id":…,"login_hint":…?}` with
 * an id of 1 to 64 of `[A-Za-z0-9_-]`, a valid provider id and a login hint no longer than an email.
 */
internal fun nativeConfirmRequest(
    data: String?,
    sourceOrigin: String,
    isMainFrame: Boolean,
    baseOrigin: String,
): NativeConfirmRequest? {
    val message = bridgeMessage(data, sourceOrigin, isMainFrame, baseOrigin) ?: return null
    val id = message.string("id")?.takeIf { REQUEST_ID_RE.matches(it) } ?: return null
    return when (message.string("method")) {
        "passkey" -> NativeConfirmRequest.Passkey(id)
        "provider" -> {
            val providerId = message.string("provider_id")?.takeIf { PROVIDER_ID_RE.matches(it) } ?: return null
            when (val hint = message.optionalString("login_hint", MAX_LOGIN_HINT_LENGTH)) {
                is OptionalField.Value -> NativeConfirmRequest.Provider(id, providerId, hint.value)
                OptionalField.Invalid -> null
            }
        }
        else -> null
    }
}

/**
 * The answer to request [id]: `{"id":…,"token":…,"username":…}`, or
 * `{"id":…,"error":{"code":…,"message":…,"username":…?}}`.
 */
internal fun nativeConfirmReply(id: String, result: NativeConfirmResult): String =
    buildJsonObject {
        put("id", id)
        when (result) {
            is NativeConfirmResult.Confirmed -> {
                put("token", result.token)
                put("username", result.username)
            }
            is NativeConfirmResult.Failed -> putJsonObject("error") {
                put("code", result.code)
                put("message", result.message)
                result.username?.let { put("username", it) }
            }
        }
    }.toString()

private class RunningConfirm(val id: String, val job: Job, val reply: (String) -> Unit)

/**
 * Runs one request of a page at a time, each answered once. A new one ends the one before, which is
 * answered `replaced`: the app does not hear of a browser tab that was closed, so asking again is how a
 * user starts over. To be called from one thread, the one [scope] runs on.
 */
internal fun latestConfirm(
    scope: CoroutineScope,
    confirm: suspend (NativeConfirmRequest) -> NativeConfirmResult,
): (request: NativeConfirmRequest, reply: (String) -> Unit) -> Unit {
    var running: RunningConfirm? = null
    return { request, reply ->
        running?.takeIf { it.job.isActive }?.let { previous ->
            previous.job.cancel()
            previous.reply(
                nativeConfirmReply(previous.id, NativeConfirmResult.Failed("replaced", CONFIRM_REPLACED_MESSAGE)),
            )
        }
        val job = scope.launch { reply(nativeConfirmReply(request.id, confirm(request))) }
        running = RunningConfirm(request.id, job, reply)
    }
}

/**
 * Lets the page on [baseOrigin] ask the app to sign its user in again through
 * `window.AurbodaConfirm.postMessage(…)`, scoped like [installAuthHandback]: the object exists only in
 * frames of [baseOrigin], and only that origin's main frame is heard. The answer goes back through the
 * object (its `message` event), and the latest request wins ([latestConfirm]). False when the WebView
 * cannot do this (the page then says what else to do).
 */
internal fun installNativeConfirm(
    webView: WebView,
    baseOrigin: String,
    scope: CoroutineScope,
    confirm: suspend (NativeConfirmRequest) -> NativeConfirmResult,
): Boolean {
    if (!canHandBackAuth()) return false
    val ask = latestConfirm(scope, confirm)
    val listener = WebViewCompat.WebMessageListener { _, message, sourceOrigin, isMainFrame, replyProxy ->
        // `data` throws for a message that is not a string (an ArrayBuffer).
        val data = runCatching { message.data }.getOrNull()
        nativeConfirmRequest(data, sourceOrigin.toString(), isMainFrame, baseOrigin)?.let { request ->
            ask(request) { reply -> replyProxy.postMessage(reply) }
        }
    }
    return runCatching {
        WebViewCompat.addWebMessageListener(webView, NATIVE_CONFIRM_BRIDGE, setOf(baseOrigin), listener)
    }.isSuccess
}
