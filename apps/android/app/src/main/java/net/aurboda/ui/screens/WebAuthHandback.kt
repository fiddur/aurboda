package net.aurboda.ui.screens

import android.webkit.WebView
import androidx.compose.runtime.staticCompositionLocalOf
import androidx.webkit.WebViewCompat
import androidx.webkit.WebViewFeature
import kotlinx.serialization.json.Json
import kotlinx.serialization.json.JsonObject
import kotlinx.serialization.json.JsonPrimitive
import java.net.URI

/** The page's `window.AurbodaAuthHandback`; must match `AUTH_HANDBACK_BRIDGE` in apps/web/src/embed.ts. */
internal const val AUTH_HANDBACK_BRIDGE = "AurbodaAuthHandback"

private const val MAX_HANDBACK_TOKEN_LENGTH = 4096

/**
 * Takes a session token an embedded page hands back (after a password change, or a signup), for
 * the app to verify and keep. Null where no hand-back is wanted: an embedded page then gets none.
 */
val LocalAuthHandback = staticCompositionLocalOf<((token: String) -> Unit)?> { null }

private fun defaultPort(scheme: String): Int =
    when (scheme) {
        "http" -> 80
        "https" -> 443
        else -> -1
    }

private data class Origin(val scheme: String, val host: String, val port: Int)

private fun parseOrigin(url: String): Origin? {
    val uri = runCatching { URI(url) }.getOrNull() ?: return null
    val scheme = uri.scheme?.lowercase() ?: return null
    val host = uri.host?.lowercase() ?: return null
    val port = if (uri.port == -1) defaultPort(scheme) else uri.port
    return Origin(scheme, host, port)
}

/** Whether [a] and [b] are the same web origin: scheme and host ignoring case, a default port as if absent. */
internal fun sameOrigin(a: String, b: String): Boolean {
    val first = parseOrigin(a) ?: return false
    return first == parseOrigin(b)
}

/**
 * The token in a hand-back message, or null unless it came from the main frame of [baseOrigin] and
 * is `{"token":"…"}` with a non-blank token of a sane length.
 */
internal fun handbackToken(data: String?, sourceOrigin: String, isMainFrame: Boolean, baseOrigin: String): String? {
    if (!isMainFrame || !sameOrigin(sourceOrigin, baseOrigin) || data == null) return null
    val message = runCatching { Json.parseToJsonElement(data) }.getOrNull() as? JsonObject ?: return null
    val token = message["token"] as? JsonPrimitive ?: return null
    if (!token.isString) return null
    return token.content.takeIf { it.isNotBlank() && it.length <= MAX_HANDBACK_TOKEN_LENGTH }
}

/**
 * Lets the page on [baseOrigin] hand a new session token back through
 * `window.AurbodaAuthHandback.postMessage('{"token":…}')`. `addWebMessageListener` injects the object
 * only into frames of [baseOrigin] and says which frame and origin posted, so a message is taken only
 * from that origin's main frame. There is deliberately no `addJavascriptInterface` fallback: that API
 * is reachable from every frame of every origin and cannot tell who called, and a token taken from it
 * would let any frame sign the app in. False when the WebView cannot do this (no hand-back then).
 */
internal fun installAuthHandback(webView: WebView, baseOrigin: String, onToken: (String) -> Unit): Boolean {
    if (!canHandBackAuth()) return false
    val listener = WebViewCompat.WebMessageListener { _, message, sourceOrigin, isMainFrame, _ ->
        // `data` throws for a message that is not a string (an ArrayBuffer).
        val data = runCatching { message.data }.getOrNull()
        handbackToken(data, sourceOrigin.toString(), isMainFrame, baseOrigin)?.let(onToken)
    }
    return runCatching {
        WebViewCompat.addWebMessageListener(webView, AUTH_HANDBACK_BRIDGE, setOf(baseOrigin), listener)
    }.isSuccess
}

/** Whether this device's WebView can take a token back from a page (see [installAuthHandback]). */
fun canHandBackAuth(): Boolean = WebViewFeature.isFeatureSupported(WebViewFeature.WEB_MESSAGE_LISTENER)
