package net.aurboda.ui.screens

import java.net.URI

/**
 * Whether [target] points outside the origin of [base] and should therefore open
 * in the external browser instead of the embedded WebView.
 *
 * A different scheme, host or port is external, a missing port counting as the scheme's
 * default; so are non-http(s) schemes (mailto:, tel:, intent:). Relative or unparseable
 * targets have no host of their own and stay in the WebView. Case is ignored.
 *
 * One exception: a server stored as `http://host` that redirects to `https://host` on the
 * default ports stays in the WebView, where it was before this compared more than the host.
 */
fun isExternalLink(base: String, target: String): Boolean {
    val baseUri = runCatching { URI(base) }.getOrNull() ?: return false
    val baseScheme = baseUri.scheme?.lowercase() ?: return false
    val baseHost = baseUri.host ?: return false
    val targetUri = runCatching { URI(target) }.getOrNull() ?: return false
    val scheme = targetUri.scheme?.lowercase() ?: baseScheme
    if (scheme != "http" && scheme != "https") return true
    val targetHost = targetUri.host ?: return false
    if (!targetHost.equals(baseHost, ignoreCase = true)) return true
    val basePort = effectivePort(baseScheme, baseUri.port)
    val targetPort = effectivePort(scheme, targetUri.port)
    val upgrade = baseScheme == "http" && scheme == "https" && basePort == 80 && targetPort == 443
    return !upgrade && (scheme != baseScheme || targetPort != basePort)
}

internal fun effectivePort(scheme: String, port: Int): Int = when {
    port != -1 -> port
    scheme == "https" -> 443
    scheme == "http" -> 80
    else -> -1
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

/**
 * Whether [url] is on [origin], compared as a WebView's `allowedOriginRules` are: a server URL is
 * kept the way it was typed, while the WebView gives a lower-case host and no default port.
 */
fun isOnOrigin(url: String?, origin: String?): Boolean {
    val page = originParts(url) ?: return false
    return page == originParts(origin)
}

private fun originParts(url: String?): Triple<String, String, Int>? {
    val uri = url?.let { runCatching { URI(it) }.getOrNull() } ?: return null
    val scheme = uri.scheme?.lowercase() ?: return null
    val host = uri.host?.lowercase() ?: return null
    return Triple(scheme, host, effectivePort(scheme, uri.port))
}

/** The web app's sign-in and one-time pages, from the routes in `apps/web/src/index.tsx`. */
private val UNRESTORABLE_PATHS = setOf(
    "/login",
    "/login/oidc",
    "/signup",
    "/signup/oidc",
    "/settings/oidc-link",
    "/confirm/oidc",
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
