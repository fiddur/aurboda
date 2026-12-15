package net.aurboda.ui.screens

import android.webkit.JavascriptInterface

internal const val KEEP_AWAKE_BRIDGE = "AurbodaKeepAwake"

/**
 * Exposed to the embedded web app as `window.AurbodaKeepAwake`: the live strength session calls
 * `set(true)` while it is open and `set(false)` when it closes (see
 * apps/web/src/pages/Strength/keepAwake.ts), since the WebView is not known to support the Screen
 * Wake Lock API.
 *
 * Security: like the auth bridge's fallback, it is reachable from every frame of the WebView, but it
 * can do nothing beyond keeping the screen on, and it is only added for a page on the signed-in
 * server's origin. [onSet] is called on the WebView's JavaBridge thread, not the main thread.
 */
internal class KeepAwakeBridge(private val onSet: (Boolean) -> Unit) {
    @JavascriptInterface
    fun set(on: Boolean) {
        onSet(on)
    }
}
