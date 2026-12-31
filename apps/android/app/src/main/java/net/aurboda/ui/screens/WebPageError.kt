package net.aurboda.ui.screens

import android.content.Context
import android.net.ConnectivityManager
import android.net.Network
import android.os.Handler
import android.os.Looper
import androidx.compose.foundation.layout.Arrangement
import androidx.compose.foundation.layout.Column
import androidx.compose.foundation.layout.padding
import androidx.compose.material3.Button
import androidx.compose.material3.MaterialTheme
import androidx.compose.material3.Text
import androidx.compose.runtime.Composable
import androidx.compose.runtime.DisposableEffect
import androidx.compose.ui.Alignment
import androidx.compose.ui.Modifier
import androidx.compose.ui.platform.LocalContext
import androidx.compose.ui.text.style.TextAlign
import androidx.compose.ui.unit.dp

internal const val WEB_PAGE_COVER = "web-page-cover"

/** Why an embedded page is not shown. */
internal sealed interface WebPageError {
    val host: String?

    /** No answer came. [network] is the phone's default one of that moment, null when there was none. */
    data class NoAnswer(override val host: String?, val network: Network?) : WebPageError

    data class Http(override val host: String?, val status: Int) : WebPageError
}

internal data class WebPageErrorText(val title: String, val detail: String)

internal fun webPageErrorText(error: WebPageError): WebPageErrorText {
    val host = error.host
    return when (error) {
        is WebPageError.NoAnswer ->
            WebPageErrorText("Can't reach ${host ?: "the server"}", "Check your connection. The page loads by itself when it is back.")
        is WebPageError.Http ->
            WebPageErrorText("${host ?: "The server"} answered with an error (${error.status})", "Try again in a while.")
    }
}

/**
 * Tells of a network the phone did not have when a page failed: another one than [last], or [last] itself back after it
 * was lost. A new callback is told at once of the network that is there, which would have a page whose server is away load
 * over and over.
 */
internal class NewNetworkCallback(private var last: Network?, private val onNewNetwork: () -> Unit) :
    ConnectivityManager.NetworkCallback() {
    override fun onAvailable(network: Network) {
        if (network == last) return
        last = network
        onNewNetwork()
    }

    override fun onLost(network: Network) {
        if (network == last) last = null
    }
}

internal fun activeNetwork(context: Context): Network? = context.getSystemService(ConnectivityManager::class.java)?.activeNetwork

/** Calls [reload] when the phone gets a network after [error], for as long as this is shown. */
@Composable
internal fun ReloadOnNewNetwork(error: WebPageError.NoAnswer, reload: () -> Unit) {
    val context = LocalContext.current.applicationContext
    DisposableEffect(error) {
        val manager = context.getSystemService(ConnectivityManager::class.java)
        // The callback comes on a thread of its own, and a WebView may be called on the main one only.
        val mainThread = Handler(Looper.getMainLooper())
        val callback = NewNetworkCallback(error.network) { mainThread.post(reload) }
        manager?.registerDefaultNetworkCallback(callback)
        onDispose {
            manager?.unregisterNetworkCallback(callback)
            mainThread.removeCallbacksAndMessages(null)
        }
    }
}

@Composable
internal fun WebPageErrorMessage(error: WebPageError, onRetry: () -> Unit) {
    val text = webPageErrorText(error)
    Column(
        modifier = Modifier.padding(24.dp),
        horizontalAlignment = Alignment.CenterHorizontally,
        verticalArrangement = Arrangement.spacedBy(12.dp),
    ) {
        Text(text.title, style = MaterialTheme.typography.titleMedium, textAlign = TextAlign.Center)
        Text(text.detail, textAlign = TextAlign.Center)
        Button(onClick = onRetry) { Text("Retry") }
    }
}
