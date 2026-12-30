package net.aurboda.ui.screens

import android.webkit.JavascriptInterface
import androidx.compose.runtime.staticCompositionLocalOf

/** The page's `window.AurbodaMenu`; must match `tellAppMenuChanged` in apps/web/src/embed.ts. */
internal const val MENU_BRIDGE = "AurbodaMenu"

/** Reads the menu settings again. Null where there is no menu to refresh: an embedded page then gets no bridge. */
val LocalMenuChanged = staticCompositionLocalOf<(() -> Unit)?> { null }

/**
 * Exposed to the embedded web app as `window.AurbodaMenu`: a page that saved the menu settings (the pages
 * hidden or pinned, the places on the bottom bar) calls `changed()`, so the bottom bar follows at once.
 *
 * Security: like [KeepAwakeBridge], it is reachable from every frame of the WebView, but it carries nothing
 * and can only make the app read the settings from the server again, and it is only added for a page on the
 * signed-in server's origin. [onChanged] is called on the WebView's JavaBridge thread, not the main thread.
 */
internal class MenuChangedBridge(private val onChanged: () -> Unit) {
    @JavascriptInterface
    fun changed() {
        onChanged()
    }
}
