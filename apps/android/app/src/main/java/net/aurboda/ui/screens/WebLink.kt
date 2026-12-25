package net.aurboda.ui.screens

import java.net.URI

/**
 * Whether [target] points outside the origin of [base] and should therefore open
 * in the external browser instead of the embedded WebView.
 *
 * A different host is external; non-http(s) schemes (mailto:, tel:, intent:) are
 * external too. Relative or unparseable targets have no host of their own and
 * stay in the WebView. Host comparison ignores case and port.
 */
fun isExternalLink(base: String, target: String): Boolean {
    val baseHost = runCatching { URI(base).host }.getOrNull() ?: return false
    val targetUri = runCatching { URI(target) }.getOrNull() ?: return false
    val scheme = targetUri.scheme?.lowercase()
    if (scheme != null && scheme != "http" && scheme != "https") return true
    val targetHost = targetUri.host ?: return false
    return !targetHost.equals(baseHost, ignoreCase = true)
}

/**
 * The origin (`scheme://host[:port]`) of [url], suitable as a WebView
 * `allowedOriginRules` entry so a document-start script is injected only into
 * the trusted origin's frames. Returns null when [url] lacks a scheme or host.
 */
fun originOf(url: String): String? {
    val uri = runCatching { URI(url) }.getOrNull() ?: return null
    val scheme = uri.scheme ?: return null
    val host = uri.host ?: return null
    val port = if (uri.port != -1) ":${uri.port}" else ""
    return "$scheme://$host$port"
}

/** The web app's sign-in and one-time pages, from the routes in `apps/web/src/index.tsx`. */
private val UNRESTORABLE_PATHS = setOf(
    "/login",
    "/login/oidc",
    "/signup",
    "/signup/oidc",
    "/settings/oidc-link",
    "/oauth/authorize",
    "/recover",
    "/recover-request",
    "/verify-email",
)

private val ONE_TIME_PARAMETERS = setOf("code", "state", "token")

/**
 * [current] when an embedded page of the server at [baseUrl] may be loaded at it again after the
 * activity was rebuilt, else null: another origin, a sign-in or one-time page, or a URL carrying a
 * one-time code or token.
 */
fun restorablePageUrl(current: String?, baseUrl: String): String? {
    val uri = current?.let { runCatching { URI(it) }.getOrNull() } ?: return null
    val origin = originOf(current) ?: return null
    if (!origin.equals(originOf(baseUrl), ignoreCase = true)) return null
    if (uri.path.orEmpty().removeSuffix("/") in UNRESTORABLE_PATHS) return null
    val parameters = uri.rawQuery.orEmpty().split('&').map { it.substringBefore('=') }
    return current.takeIf { parameters.none { it in ONE_TIME_PARAMETERS } }
}

/**
 * Whether [first] and [second] are the same page of a server: the origin, compared without case as
 * a server URL is kept the way it was typed, and the path. The query and fragment are the page's own state.
 */
fun isSamePage(first: String, second: String): Boolean {
    val firstPath = runCatching { URI(first) }.getOrNull()?.path ?: return false
    val secondPath = runCatching { URI(second) }.getOrNull()?.path ?: return false
    val firstOrigin = originOf(first) ?: return false
    return firstOrigin.equals(originOf(second), ignoreCase = true) &&
        firstPath.removeSuffix("/") == secondPath.removeSuffix("/")
}
