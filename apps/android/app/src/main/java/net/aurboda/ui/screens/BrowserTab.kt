package net.aurboda.ui.screens

import android.content.ActivityNotFoundException
import android.content.Context
import android.content.Intent
import android.net.Uri
import android.util.Log
import androidx.browser.customtabs.CustomTabsIntent
import net.aurboda.isHttpUrl

private const val TAG = "BrowserTab"

/**
 * Opens [url] in a Custom Tab (Google refuses OAuth inside a WebView), else in any browser.
 * False when nothing can open it, and for anything but an http(s) URL.
 */
internal fun openInBrowserTab(
  context: Context,
  url: String,
): Boolean {
  if (!isHttpUrl(url)) {
    Log.w(TAG, "Refusing to open a URL that is not http(s)")
    return false
  }
  val uri = Uri.parse(url)
  try {
    CustomTabsIntent.Builder().build().launchUrl(context, uri)
    return true
  } catch (e: ActivityNotFoundException) {
    Log.d(TAG, "No Custom Tabs browser: ${e.message}")
  }
  return try {
    context.startActivity(Intent(Intent.ACTION_VIEW, uri))
    true
  } catch (e: ActivityNotFoundException) {
    Log.w(TAG, "No browser: ${e.message}")
    false
  }
}
