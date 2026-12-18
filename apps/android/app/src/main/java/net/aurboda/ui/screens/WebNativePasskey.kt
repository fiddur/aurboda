package net.aurboda.ui.screens

import android.webkit.WebView
import androidx.compose.runtime.staticCompositionLocalOf
import androidx.webkit.WebViewCompat
import kotlinx.coroutines.CoroutineScope
import kotlinx.coroutines.launch
import kotlinx.serialization.json.Json
import kotlinx.serialization.json.JsonObject
import kotlinx.serialization.json.JsonPrimitive
import kotlinx.serialization.json.buildJsonObject
import kotlinx.serialization.json.put
import kotlinx.serialization.json.putJsonObject
import net.aurboda.PasskeyCreateResult
import java.util.concurrent.atomic.AtomicBoolean

/** The page's `window.AurbodaPasskey`; must match `NATIVE_PASSKEY_BRIDGE` in apps/web/src/embed.ts. */
internal const val NATIVE_PASSKEY_BRIDGE = "AurbodaPasskey"

private val REQUEST_ID_RE = Regex("^[A-Za-z0-9_-]{1,64}$")

private const val MAX_OPTIONS_LENGTH = 16_384

internal const val PASSKEY_BUSY_MESSAGE = "A passkey prompt is already open."

/** A passkey an embedded page asks the app to create: the server's creation options, as fetched by the page. */
data class NativePasskeyRequest(val id: String, val optionsJson: String)

/**
 * Creates a passkey for the server of the embedded page from its creation options. Null: no page
 * gets the object.
 */
val LocalNativePasskey = staticCompositionLocalOf<(suspend (optionsJson: String) -> PasskeyCreateResult)?> { null }

private fun JsonObject.stringField(key: String): String? =
    (this[key] as? JsonPrimitive)?.takeIf { it.isString }?.content

/**
 * The request in a message, or null unless it came from the main frame of [baseOrigin] and is
 * `{"id":…,"options_json":…}` with an id of 1 to 64 of `[A-Za-z0-9_-]` and options that are a JSON
 * object of a sane length.
 */
internal fun nativePasskeyRequest(
    data: String?,
    sourceOrigin: String,
    isMainFrame: Boolean,
    baseOrigin: String,
): NativePasskeyRequest? {
    if (!isMainFrame || !sameOrigin(sourceOrigin, baseOrigin) || data == null) return null
    val message = runCatching { Json.parseToJsonElement(data) }.getOrNull() as? JsonObject ?: return null
    val id = message.stringField("id")?.takeIf { REQUEST_ID_RE.matches(it) } ?: return null
    val optionsJson = message.stringField("options_json")?.takeIf { it.length <= MAX_OPTIONS_LENGTH } ?: return null
    if (runCatching { Json.parseToJsonElement(optionsJson) }.getOrNull() !is JsonObject) return null
    return NativePasskeyRequest(id, optionsJson)
}

/**
 * The answer to request [id]: `{"id":…,"response_json":…}`, or
 * `{"id":…,"error":{"code":…,"message":…,"help_url":…?}}`.
 */
internal fun nativePasskeyReply(id: String, result: PasskeyCreateResult): String =
    buildJsonObject {
        put("id", id)
        when (result) {
            is PasskeyCreateResult.Created -> put("response_json", result.responseJson)
            is PasskeyCreateResult.Failed -> putJsonObject("error") {
                put("code", result.code)
                put("message", result.message)
                result.helpUrl?.let { put("help_url", it) }
            }
        }
    }.toString()

/**
 * Lets the page on [baseOrigin] ask the app to create a passkey through
 * `window.AurbodaPasskey.postMessage(…)`, scoped like [installAuthHandback]: the object exists only in
 * frames of [baseOrigin], and only that origin's main frame is heard. The answer goes back through the
 * object (its `message` event). One ceremony at a time: a request while one runs is answered `busy`.
 * False when the WebView cannot do this (the page then keeps its browser-only path).
 */
internal fun installNativePasskey(
    webView: WebView,
    baseOrigin: String,
    scope: CoroutineScope,
    create: suspend (optionsJson: String) -> PasskeyCreateResult,
): Boolean {
    if (!canHandBackAuth()) return false
    val running = AtomicBoolean(false)
    val listener = WebViewCompat.WebMessageListener { _, message, sourceOrigin, isMainFrame, replyProxy ->
        // `data` throws for a message that is not a string (an ArrayBuffer).
        val data = runCatching { message.data }.getOrNull()
        val request = nativePasskeyRequest(data, sourceOrigin.toString(), isMainFrame, baseOrigin)
        if (request != null) {
            if (running.compareAndSet(false, true)) {
                scope.launch {
                    try {
                        replyProxy.postMessage(nativePasskeyReply(request.id, create(request.optionsJson)))
                    } finally {
                        running.set(false)
                    }
                }
            } else {
                replyProxy.postMessage(
                    nativePasskeyReply(request.id, PasskeyCreateResult.Failed("busy", PASSKEY_BUSY_MESSAGE)),
                )
            }
        }
    }
    return runCatching {
        WebViewCompat.addWebMessageListener(webView, NATIVE_PASSKEY_BRIDGE, setOf(baseOrigin), listener)
    }.isSuccess
}
