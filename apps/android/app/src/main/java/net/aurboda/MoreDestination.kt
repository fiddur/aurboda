package net.aurboda

/** A destination reachable from the "More" hub. */
sealed interface MoreDestination {
    /**
     * A web page rendered in an embedded WebView: a site path on the user's own
     * server (e.g. "/timeline"), or an absolute URL for a page hosted on another
     * Aurboda instance (a challenge widget deep link to a joined remote challenge).
     */
    data class Web(val path: String) : MoreDestination

    /** The native live-sensor (BLE) screen. */
    data object Live : MoreDestination

    /** The native account / server-URL screen. */
    data object Account : MoreDestination
}

private const val SAVED_WEB_PREFIX = "web:"
private const val SAVED_LIVE = "live"
private const val SAVED_ACCOUNT = "account"

fun MoreDestination.toSaved(): String =
    when (this) {
        is MoreDestination.Web -> SAVED_WEB_PREFIX + path
        MoreDestination.Live -> SAVED_LIVE
        MoreDestination.Account -> SAVED_ACCOUNT
    }

fun moreDestinationFromSaved(saved: String): MoreDestination? =
    when {
        saved.startsWith(SAVED_WEB_PREFIX) -> MoreDestination.Web(saved.removePrefix(SAVED_WEB_PREFIX))
        saved == SAVED_LIVE -> MoreDestination.Live
        saved == SAVED_ACCOUNT -> MoreDestination.Account
        else -> null
    }
