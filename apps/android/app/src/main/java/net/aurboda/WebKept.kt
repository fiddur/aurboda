package net.aurboda

import android.annotation.SuppressLint
import android.content.Context
import android.os.Handler
import android.os.Looper
import android.util.Log
import android.webkit.WebChromeClient
import android.webkit.WebView
import net.aurboda.ui.screens.originOf
import java.io.File

private const val TAG = "WebKept"

/** What the WebView makes in the app's data directory when it is first used. */
internal const val WEB_VIEW_DIR = "app_webview"

private const val FORGOTTEN = "forgotten"

/** `aurboda-kept` is `DATABASE` in apps/web/src/state/kept-answers.ts. */
internal const val FORGET_PAGE =
  "<script>var r=indexedDB.deleteDatabase('aurboda-kept');" +
    "r.onsuccess=r.onerror=function(){document.title='$FORGOTTEN'}</script>"

/** What the web pages in the app keep on the device for when the server cannot be reached (docs/features/offline.md). */
object WebKept {
  internal const val GIVE_UP_MS = 5_000L

  internal var createWebView: (Context) -> WebView = ::WebView

  /**
   * Deletes what pages of [serverUrl] kept, from a page of its own that nobody sees: only that database, since what was
   * typed and not saved yet must be there after the next sign-in. Best effort, and later: it neither holds up nor fails
   * what calls it, and the next page of the app clears out as well.
   */
  fun forget(context: Context, serverUrl: String) {
    val origin = originOf(serverUrl) ?: return
    if (!File(context.dataDir, WEB_VIEW_DIR).exists()) return
    Handler(Looper.getMainLooper()).post {
      try {
        load(context.applicationContext, origin)
      } catch (e: Exception) {
        Log.w(TAG, "Deleting what the pages kept failed", e)
      }
    }
  }

  @SuppressLint("SetJavaScriptEnabled")
  private fun load(context: Context, origin: String) {
    val webView = createWebView(context)
    val main = Handler(Looper.getMainLooper())
    var destroyed = false
    val destroy = Runnable {
      if (!destroyed) webView.destroy()
      destroyed = true
    }
    main.postDelayed(destroy, GIVE_UP_MS)
    webView.settings.javaScriptEnabled = true
    webView.settings.domStorageEnabled = true
    webView.webChromeClient = object : WebChromeClient() {
      override fun onReceivedTitle(view: WebView, title: String?) {
        // Not from within the WebView's own callback.
        if (title == FORGOTTEN) main.post(destroy)
      }
    }
    webView.loadDataWithBaseURL("$origin/", FORGET_PAGE, "text/html", "utf-8", null)
  }
}
