package net.aurboda

/** A place the More tab can show and the bottom bar can hold: a web page, or one of the app's own screens. */
sealed interface MoreDestination {
    /**
     * A web page rendered in an embedded WebView: a site path on the user's own
     * server (e.g. "/timeline"), or an absolute URL for a page hosted on another
     * Aurboda instance (a challenge widget deep link to a joined remote challenge).
     */
    data class Web(val path: String) : MoreDestination

    /** The native form for adding an activity or a metric; its web page `/add` is not used in the app. */
    data object Add : MoreDestination

    /** The native Health Connect and sync screen. */
    data object Sync : MoreDestination

    /** The native live-sensor (BLE) screen. */
    data object Live : MoreDestination

    /** The native account / server-URL screen. */
    data object Account : MoreDestination
}

private const val SAVED_WEB_PREFIX = "web:"
private const val SAVED_ADD = "add"
private const val SAVED_SYNC = "sync"
private const val SAVED_LIVE = "live"
private const val SAVED_ACCOUNT = "account"

fun MoreDestination.toSaved(): String =
    when (this) {
        is MoreDestination.Web -> SAVED_WEB_PREFIX + path
        MoreDestination.Add -> SAVED_ADD
        MoreDestination.Sync -> SAVED_SYNC
        MoreDestination.Live -> SAVED_LIVE
        MoreDestination.Account -> SAVED_ACCOUNT
    }

fun moreDestinationFromSaved(saved: String): MoreDestination? =
    when {
        saved.startsWith(SAVED_WEB_PREFIX) -> MoreDestination.Web(saved.removePrefix(SAVED_WEB_PREFIX))
        saved == SAVED_ADD -> MoreDestination.Add
        saved == SAVED_SYNC -> MoreDestination.Sync
        saved == SAVED_LIVE -> MoreDestination.Live
        saved == SAVED_ACCOUNT -> MoreDestination.Account
        else -> null
    }
