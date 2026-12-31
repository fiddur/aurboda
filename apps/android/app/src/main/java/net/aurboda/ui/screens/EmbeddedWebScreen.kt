package net.aurboda.ui.screens

import android.annotation.SuppressLint
import android.app.DownloadManager
import android.content.Context
import android.content.Intent
import android.graphics.Bitmap
import android.net.Uri
import android.os.Environment
import android.view.ContextThemeWrapper
import android.view.ViewGroup
import android.webkit.JavascriptInterface
import android.webkit.URLUtil
import android.webkit.WebResourceError
import android.webkit.WebResourceRequest
import android.webkit.WebResourceResponse
import android.webkit.WebView
import android.webkit.WebViewClient
import android.widget.Toast
import androidx.activity.compose.BackHandler
import androidx.compose.foundation.layout.Box
import androidx.compose.foundation.layout.fillMaxSize
import androidx.compose.material3.CircularProgressIndicator
import androidx.compose.material3.MaterialTheme
import androidx.compose.material3.Surface
import androidx.compose.runtime.Composable
import androidx.compose.runtime.DisposableEffect
import androidx.compose.runtime.LaunchedEffect
import androidx.compose.runtime.getValue
import androidx.compose.runtime.mutableStateOf
import androidx.compose.runtime.remember
import androidx.compose.runtime.rememberCoroutineScope
import androidx.compose.runtime.rememberUpdatedState
import androidx.compose.runtime.saveable.rememberSaveable
import androidx.compose.runtime.setValue
import androidx.compose.ui.Alignment
import androidx.compose.ui.Modifier
import androidx.compose.ui.platform.LocalContext
import androidx.compose.ui.platform.testTag
import androidx.compose.ui.viewinterop.AndroidView
import androidx.lifecycle.Lifecycle
import androidx.lifecycle.compose.LifecycleEventEffect
import androidx.webkit.ScriptHandler
import androidx.webkit.WebSettingsCompat
import androidx.webkit.WebViewCompat
import androidx.webkit.WebViewFeature
import kotlinx.coroutines.Dispatchers
import kotlinx.coroutines.withContext
import net.aurboda.NativeConfirmResult
import net.aurboda.PasskeyCreateResult
import net.aurboda.R
import net.aurboda.widget.TimerSoundService
import org.json.JSONObject

/**
 * Fallback bridge exposed to the embedded web app as `window.AurbodaNative` on
 * WebViews that lack document-start script support (see [installAuthBridge]).
 * The web app reads [getAuth] at startup to share the native app's bearer token
 * instead of prompting for a second login (see apps/web/src/embed.ts).
 *
 * Security: [getAuth] is reachable from every frame of the WebView. It is only
 * added for a page on the signed-in server's origin, where the feed sanitiser
 * strips `<iframe>`/`<script>` and external links open in the browser; a
 * third-party page (a challenge on another instance) never gets it.
 */
private class AuthBridge(private val installed: InstalledAuthBridge) {
    @JavascriptInterface
    fun getAuth(): String = installed.authJson
}

/**
 * What [installAuthBridge] installed, kept so a changed payload can replace it without rebuilding
 * the WebView: the document-start script's handler, or (fallback) the value [AuthBridge] reads.
 */
private class InstalledAuthBridge(@Volatile var authJson: String) {
    var scriptHandler: ScriptHandler? = null
}

internal const val NATIVE_AUTH_EVENT = "aurboda-native-auth"

/** The document-start script that defines `window.AurbodaNative` with [authJson] as its payload. */
internal fun authBridgeScript(authJson: String): String =
    "window.AurbodaNative={getAuth:function(){return ${JSONObject.quote(authJson)};}};"

/**
 * Run in the open page when the payload changes: re-defines the bridge where it is a script
 * ([reassignBridge]), then tells the web app to read it again.
 */
internal fun authRefreshScript(authJson: String, reassignBridge: Boolean): String =
    (if (reassignBridge) authBridgeScript(authJson) else "") +
        "window.dispatchEvent(new Event('$NATIVE_AUTH_EVENT'));"

/**
 * What [getAuth][AuthBridge.getAuth] hands the web app: the user and token, and `is_admin` only when
 * the server has said (so the web app keeps it unknown otherwise).
 */
internal fun nativeAuthJson(username: String, authToken: String, isAdmin: Boolean?): String =
    JSONObject()
        .put("user", username)
        .put("token", authToken)
        .apply { if (isAdmin != null) put("is_admin", isAdmin) }
        .toString()

/**
 * Install the auth bridge (`window.AurbodaNative.getAuth()`) the embedded web
 * app reads at startup. Called only when the page is on the signed-in server's
 * origin; a third-party page (a challenge on another instance) gets no bridge.
 *
 * Preferred path: a document-start script scoped to [origin] via `WebViewCompat`,
 * present before the page's own scripts run. Falls back to
 * `addJavascriptInterface` (all frames, see [AuthBridge]) when the WebView lacks
 * document-start-script support.
 */
private fun installAuthBridge(webView: WebView, authJson: String, origin: String?): InstalledAuthBridge {
    val installed = InstalledAuthBridge(authJson)
    if (origin != null && WebViewFeature.isFeatureSupported(WebViewFeature.DOCUMENT_START_SCRIPT)) {
        installed.scriptHandler = runCatching {
            WebViewCompat.addDocumentStartJavaScript(webView, authBridgeScript(authJson), setOf(origin))
        }.getOrNull()
        if (installed.scriptHandler != null) return installed
    }
    webView.addJavascriptInterface(AuthBridge(installed), "AurbodaNative")
    return installed
}

/**
 * Hands a changed [authJson] to a WebView that already has the bridge: later page loads get it (a
 * new document-start script, or the value [AuthBridge] reads), and the open page is told now if it is
 * on [origin]: the refresh script carries the token.
 */
private fun updateAuthBridge(
    webView: WebView,
    installed: InstalledAuthBridge,
    authJson: String,
    origin: String?,
) {
    installed.authJson = authJson
    val previous = installed.scriptHandler
    val documentStart = WebViewFeature.isFeatureSupported(WebViewFeature.DOCUMENT_START_SCRIPT)
    if (previous != null && origin != null && documentStart) {
        runCatching { previous.remove() }
        installed.scriptHandler = runCatching {
            WebViewCompat.addDocumentStartJavaScript(webView, authBridgeScript(authJson), setOf(origin))
        }.getOrNull()
    }
    if (isOnOrigin(webView.url, origin)) {
        webView.evaluateJavascript(authRefreshScript(authJson, reassignBridge = previous != null), null)
    }
}

/**
 * Hand a download the page started (the data export, `/api/export/dump?token=…`)
 * to [DownloadManager], which saves it to Downloads with a notification. The URL
 * carries its own short-lived token, so no auth header is needed. Only URLs on
 * the signed-in server's origin are downloaded in-app; anything else opens in the
 * external browser.
 */
private fun startDownload(
    context: Context,
    baseOrigin: String?,
    url: String,
    contentDisposition: String?,
    mimeType: String?,
) {
    if (baseOrigin == null || originOf(url) != baseOrigin) {
        runCatching {
            context.startActivity(
                Intent(Intent.ACTION_VIEW, Uri.parse(url)).addFlags(Intent.FLAG_ACTIVITY_NEW_TASK),
            )
        }
        return
    }
    val fileName = URLUtil.guessFileName(url, contentDisposition, mimeType)
    val started = runCatching {
        val request = DownloadManager.Request(Uri.parse(url))
            .setTitle(fileName)
            .setNotificationVisibility(DownloadManager.Request.VISIBILITY_VISIBLE_NOTIFY_COMPLETED)
            .setDestinationInExternalPublicDir(Environment.DIRECTORY_DOWNLOADS, fileName)
        if (mimeType != null) request.setMimeType(mimeType)
        val downloadManager = context.getSystemService(Context.DOWNLOAD_SERVICE) as DownloadManager
        downloadManager.enqueue(request)
    }.isSuccess
    val message = if (started) "Downloading $fileName…" else "Could not start the download"
    Toast.makeText(context, message, Toast.LENGTH_SHORT).show()
}

/**
 * Hosts a page of the web app inside a WebView so native and web share one
 * implementation. The native app supplies navigation, the web app renders in
 * embed mode (chrome hidden). Auth is shared through an origin-scoped bridge
 * ([installAuthBridge]), installed only when [url] is on [baseUrl]'s origin;
 * links to other domains open in the external browser, same-origin links stay
 * in the WebView.
 *
 * Without [username] and [authToken] the page is shown logged out (the signup page): no auth
 * bridge is installed. When a [LocalAuthHandback] is provided, a page on [baseUrl]'s origin can
 * hand a new session token back to it ([installAuthHandback]); when a [LocalNativeOidc] is, it can
 * ask the app to run a provider sign-in ([installNativeOidc]); when a [LocalNativePasskey] is, it can
 * ask the app to create a passkey ([installNativePasskey]); when a [LocalNativeConfirm] is, it can ask
 * the app to sign the user in again ([installNativeConfirm]); when a [LocalMenuChanged] is, it can say
 * that the menu settings changed ([MenuChangedBridge]).
 *
 * When the activity is rebuilt, the page comes back at the URL it was showing where
 * [restorablePageUrl] allows it, else at [url]. Its history is not kept: back on a restored page
 * other than [url]'s own ([isSamePage]) first goes to [url], and the next back leaves the screen.
 *
 * @param url the web page to load (already carrying `?embed=1`)
 * @param baseUrl the server origin, used to decide which links are external and
 *   whether [url] is trusted with the auth bridge
 * @param username the signed-in user, or null for a logged-out page
 * @param authToken the session token, or null for a logged-out page
 * @param isAdmin whether the user is an admin, passed through the auth bridge when known
 *   (the web admin pages need it); null leaves it out
 */
@Suppress("ASSIGNED_VALUE_IS_NEVER_READ") // Compose state vars trigger false "assigned but never read" warnings
@SuppressLint("SetJavaScriptEnabled")
@Composable
fun EmbeddedWebScreen(
    url: String,
    baseUrl: String,
    username: String?,
    authToken: String?,
    isAdmin: Boolean? = null,
    modifier: Modifier = Modifier,
) {
    val context = LocalContext.current
    var loading by remember { mutableStateOf(true) }
    var pageError by remember { mutableStateOf<WebPageError?>(null) }
    // From an error until another page is drawn: what the WebView shows meanwhile is an error page of its own.
    var covered by remember { mutableStateOf(false) }
    var canGoBack by remember { mutableStateOf(false) }
    var webView by remember { mutableStateOf<WebView?>(null) }
    var authBridge by remember { mutableStateOf<InstalledAuthBridge?>(null) }
    // The explicit key holds in a rebuilt activity, where the `key` groups around this screen differ.
    // It names the user: a value saved for one account is not restored for the next to sign in.
    var pageUrl by rememberSaveable(key = "embedded-page:$username:$url") { mutableStateOf<String?>(null) }
    val startUrl = remember { restorablePageUrl(pageUrl, baseUrl)?.let { embeddedPageUrl(baseUrl, it) } ?: url }
    var backToStart by remember { mutableStateOf(!isSamePage(startUrl, url)) }
    var clearHistoryOnLoad by remember { mutableStateOf(false) }
    val showFileChooser = rememberWebFileChooser()
    val cameraPermission = rememberWebCameraPermission(baseUrl)

    val authJson = remember(username, authToken, isAdmin) {
        if (username != null && authToken != null) nativeAuthJson(username, authToken, isAdmin) else null
    }
    val authHandback = LocalAuthHandback.current
    val currentHandback by rememberUpdatedState(authHandback)
    val nativeOidc = LocalNativeOidc.current
    val currentNativeOidc by rememberUpdatedState(nativeOidc)
    val nativePasskey = LocalNativePasskey.current
    val currentNativePasskey by rememberUpdatedState(nativePasskey)
    val nativeConfirm = LocalNativeConfirm.current
    val currentNativeConfirm by rememberUpdatedState(nativeConfirm)
    val menuChanged = LocalMenuChanged.current
    val currentMenuChanged by rememberUpdatedState(menuChanged)
    val scope = rememberCoroutineScope()
    val baseOrigin = originOf(baseUrl)
    val trusted = baseOrigin != null && originOf(url) == baseOrigin

    // The factory installed the bridge with the payload of its time; an `is_admin` learnt later
    // (a page can open before `GET /user/settings/menu` answers) reaches the open page here,
    // without a reload that would lose the page the user is on.
    LaunchedEffect(authJson, webView, authBridge) {
        val view = webView ?: return@LaunchedEffect
        val installed = authBridge ?: return@LaunchedEffect
        if (!trusted || authJson == null || installed.authJson == authJson) return@LaunchedEffect
        // Where an effect always starts in the app; a Compose test can start one on a background thread.
        withContext(Dispatchers.Main.immediate) { updateAuthBridge(view, installed, authJson, baseOrigin) }
    }

    val leaveGuard = if (trusted) LocalWebLeaveGuard.current else null
    val guardedWebView = webView
    if (leaveGuard != null && guardedWebView != null) {
        DisposableEffect(leaveGuard, guardedWebView) {
            val ask: ((String?) -> Unit) -> Unit = { onAnswer ->
                guardedWebView.evaluateJavascript(LEAVE_GUARD_JS) { onAnswer(parseLeaveGuardResult(it)) }
            }
            leaveGuard.ask = ask
            onDispose {
                if (leaveGuard.ask === ask) leaveGuard.ask = null
            }
        }
    }

    // Let the WebView consume the system back gesture to walk its own history
    // before the back press falls through to leaving the screen.
    BackHandler(enabled = canGoBack || backToStart) {
        val goBack: () -> Unit = {
            if (canGoBack) {
                webView?.goBack()
            } else {
                backToStart = false
                clearHistoryOnLoad = true
                webView?.loadUrl(url)
            }
        }
        if (leaveGuard != null) leaveGuard.confirmThen(goBack) else goBack()
    }

    val reload: () -> Unit = {
        pageError = null
        loading = true
        webView?.reload()
    }
    (pageError as? WebPageError.NoAnswer)?.let { ReloadOnNewNetwork(it, reload) }
    LifecycleEventEffect(Lifecycle.Event.ON_RESUME) {
        if (pageError is WebPageError.NoAnswer) reload()
    }

    Box(modifier = modifier.fillMaxSize()) {
        AndroidView(
            modifier = Modifier.fillMaxSize(),
            factory = { ctx ->
                // Build the WebView against a day/night-themed context so its
                // `isLightTheme` (and thus the page's `prefers-color-scheme`)
                // follows the system dark-mode setting, even though the native
                // app UI stays on the light Theme.Aurboda.
                val webViewContext = ContextThemeWrapper(ctx, R.style.Theme_Aurboda_WebView)
                WebView(webViewContext).apply {
                    // Chromium forces a zero layout height on a WRAP_CONTENT
                    // WebView, which is what makes CSS `vh` resolve to 0 (#1356).
                    layoutParams = ViewGroup.LayoutParams(
                        ViewGroup.LayoutParams.MATCH_PARENT,
                        ViewGroup.LayoutParams.MATCH_PARENT,
                    )
                    settings.javaScriptEnabled = true
                    settings.domStorageEnabled = true
                    // Establish a proper layout viewport from the page's
                    // `<meta viewport>` (width=device-width, initial-scale=1).
                    // Without this the WebView doesn't give viewport-height /
                    // flex-fill layouts a stable height, collapsing full-height
                    // pages like the timeline (scale stays 1:1 either way).
                    settings.useWideViewPort = true
                    settings.loadWithOverviewMode = true
                    // Let the embedded web app's own dark styles apply when the
                    // system is in dark mode (the page declares color-scheme
                    // support, so WebView uses its CSS rather than auto-inverting).
                    if (WebViewFeature.isFeatureSupported(WebViewFeature.ALGORITHMIC_DARKENING)) {
                        WebSettingsCompat.setAlgorithmicDarkeningAllowed(settings, true)
                    }
                    if (trusted) {
                        if (authJson != null) authBridge = installAuthBridge(this, authJson, baseOrigin)
                        if (authHandback != null) {
                            installAuthHandback(this, baseOrigin) { token -> currentHandback?.invoke(token) }
                        }
                        if (nativeOidc != null) {
                            installNativeOidc(this, baseOrigin) { request -> currentNativeOidc?.invoke(request) }
                        }
                        if (nativePasskey != null) {
                            installNativePasskey(this, baseOrigin, scope) { optionsJson ->
                                currentNativePasskey?.invoke(optionsJson)
                                    ?: PasskeyCreateResult.Failed("unsupported", "The app cannot create a passkey here.")
                            }
                        }
                        if (nativeConfirm != null) {
                            installNativeConfirm(this, baseOrigin, scope) { request ->
                                currentNativeConfirm?.invoke(request)
                                    ?: NativeConfirmResult.Failed("unsupported", "The app cannot sign you in again here.")
                            }
                        }
                        addJavascriptInterface(
                            KeepAwakeBridge { on -> post { keepScreenOn = on } },
                            KEEP_AWAKE_BRIDGE,
                        )
                        if (menuChanged != null) {
                            addJavascriptInterface(
                                MenuChangedBridge { post { currentMenuChanged?.invoke() } },
                                MENU_BRIDGE,
                            )
                        }
                        val app = ctx.applicationContext
                        addJavascriptInterface(
                            TimerSoundsBridge(
                                onPlay = { run -> TimerSoundService.play(app, run) },
                                onAttach = { runId, activityId -> TimerSoundService.attach(app, runId, activityId) },
                                onCancel = { runId -> TimerSoundService.cancel(app, runId) },
                            ),
                            TIMER_BRIDGE,
                        )
                    }
                    webChromeClient = embeddedWebChromeClient(
                        context,
                        showFileChooser,
                        if (trusted) cameraPermission else denyWebPermissions,
                    )
                    webViewClient = object : WebViewClient() {
                        override fun shouldOverrideUrlLoading(
                            view: WebView,
                            request: WebResourceRequest,
                        ): Boolean {
                            if (isExternalLink(baseUrl, request.url.toString())) {
                                runCatching {
                                    context.startActivity(
                                        Intent(Intent.ACTION_VIEW, request.url)
                                            .addFlags(Intent.FLAG_ACTIVITY_NEW_TASK),
                                    )
                                }
                                return true
                            }
                            return false
                        }

                        // The WebView tells of an error status before it starts the page that came with it.
                        private var errorAnswerToStart: String? = null

                        override fun onPageStarted(view: WebView, url: String?, favicon: Bitmap?) {
                            // A full page load never inherits the previous page's keep-awake.
                            view.keepScreenOn = false
                            if (url != null && url == errorAnswerToStart) return
                            loading = true
                            pageError = null
                        }

                        override fun onPageCommitVisible(view: WebView, url: String?) {
                            if (pageError == null) covered = false
                        }

                        override fun onPageFinished(view: WebView, url: String?) {
                            errorAnswerToStart = null
                            loading = false
                            if (pageError == null) covered = false
                            if (url != null) pageUrl = url
                            // Not when the restored page's own load ends, cut short by the back that set this.
                            if (clearHistoryOnLoad && (url == null || !isSamePage(url, startUrl))) {
                                // Else the next back returns to the restored page instead of leaving.
                                view.clearHistory()
                                clearHistoryOnLoad = false
                            }
                            canGoBack = view.canGoBack()
                        }

                        override fun doUpdateVisitedHistory(view: WebView, url: String?, isReload: Boolean) {
                            if (url != null) pageUrl = url
                            // The embedded app is a client-side SPA: in-app
                            // navigation happens via pushState, which does not
                            // fire onPageFinished. Refresh here too so the back
                            // gesture walks WebView history instead of leaving.
                            canGoBack = view.canGoBack()
                        }

                        override fun onReceivedError(
                            view: WebView,
                            request: WebResourceRequest,
                            error: WebResourceError,
                        ) {
                            // Only the main frame failing is a page load error;
                            // ignore failed sub-resources (images, tiles, etc.).
                            if (request.isForMainFrame) {
                                loading = false
                                pageError = WebPageError.NoAnswer(request.url.host, activeNetwork(context))
                                covered = true
                            }
                        }

                        override fun onReceivedHttpError(
                            view: WebView,
                            request: WebResourceRequest,
                            errorResponse: WebResourceResponse,
                        ) {
                            // A main-frame HTTP error (e.g. a 5xx or 404 on the
                            // page shell) would otherwise render the server's
                            // error body; show the native retry state instead.
                            // (Token-expiry 401s hit client-side fetches to
                            // /api, not the main-frame load, so not this branch.)
                            if (request.isForMainFrame) {
                                loading = false
                                pageError = WebPageError.Http(request.url.host, errorResponse.statusCode)
                                errorAnswerToStart = request.url.toString()
                                covered = true
                            }
                        }
                    }
                    setDownloadListener { downloadUrl, _, contentDisposition, mimeType, _ ->
                        startDownload(context, baseOrigin, downloadUrl, contentDisposition, mimeType)
                    }
                    webView = this
                    loadUrl(startUrl)
                }
            },
            onRelease = { it.destroy() },
        )

        if (covered) {
            Surface(modifier = Modifier.fillMaxSize().testTag(WEB_PAGE_COVER), color = MaterialTheme.colorScheme.background) {
                Box(contentAlignment = Alignment.Center) { pageError?.let { WebPageErrorMessage(it, onRetry = reload) } }
            }
        }

        if (loading && pageError == null) {
            CircularProgressIndicator(modifier = Modifier.align(Alignment.Center))
        }
    }
}
