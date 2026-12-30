package net.aurboda

import android.content.Context
import android.content.Intent
import android.os.Bundle
import android.util.Log
import android.widget.Toast
import androidx.activity.ComponentActivity
import androidx.activity.compose.rememberLauncherForActivityResult
import androidx.activity.compose.setContent
import androidx.activity.result.contract.ActivityResultContracts
import androidx.compose.material3.AlertDialog
import androidx.compose.foundation.layout.Arrangement
import androidx.compose.foundation.layout.Column
import androidx.compose.foundation.layout.Row
import androidx.compose.foundation.layout.WindowInsets
import androidx.compose.foundation.layout.fillMaxSize
import androidx.compose.foundation.layout.fillMaxWidth
import androidx.compose.foundation.layout.height
import androidx.compose.foundation.layout.ime
import androidx.compose.foundation.layout.padding
import androidx.compose.foundation.layout.width
import androidx.compose.foundation.layout.windowInsetsPadding
import androidx.compose.foundation.lazy.LazyColumn
import androidx.compose.material3.Button
import androidx.compose.material3.MaterialTheme
import androidx.compose.material3.Surface
import androidx.compose.material3.Switch
import androidx.compose.material3.Text
import androidx.compose.material3.TextButton
import androidx.compose.runtime.Composable
import androidx.compose.runtime.CompositionLocalProvider
import androidx.compose.runtime.DisposableEffect
import androidx.compose.runtime.LaunchedEffect
import androidx.compose.runtime.collectAsState
import androidx.compose.runtime.derivedStateOf
import androidx.compose.runtime.getValue
import androidx.compose.runtime.key
import androidx.compose.runtime.mutableStateOf
import androidx.compose.runtime.remember
import androidx.compose.runtime.rememberCoroutineScope
import androidx.compose.runtime.setValue
import androidx.compose.ui.Alignment
import androidx.compose.ui.Modifier
import androidx.compose.ui.platform.LocalContext
import androidx.lifecycle.compose.LocalLifecycleOwner
import androidx.compose.ui.text.font.FontWeight
import androidx.compose.ui.text.style.TextAlign
import androidx.compose.ui.tooling.preview.Preview
import androidx.compose.ui.unit.dp
import androidx.health.connect.client.HealthConnectClient
import androidx.health.connect.client.HealthConnectFeatures
import androidx.health.connect.client.permission.HealthPermission
import androidx.health.connect.client.records.*
import androidx.lifecycle.Lifecycle
import androidx.lifecycle.LifecycleEventObserver
import androidx.lifecycle.lifecycleScope
import androidx.lifecycle.repeatOnLifecycle
import kotlinx.coroutines.CancellationException
import kotlinx.coroutines.CoroutineScope
import kotlinx.coroutines.Dispatchers
import kotlinx.coroutines.delay
import kotlinx.coroutines.launch
import net.aurboda.ui.screens.LocalAuthHandback
import net.aurboda.ui.screens.LocalNativeConfirm
import net.aurboda.ui.screens.LocalNativeOidc
import net.aurboda.ui.screens.LocalNativePasskey
import net.aurboda.ui.screens.NativeConfirmRequest
import net.aurboda.ui.screens.NativeOidcRequest
import net.aurboda.ui.screens.LocalWebLeaveGuard
import net.aurboda.ui.screens.PhoneSensorsCard
import net.aurboda.ui.screens.WebLeaveGuard
import net.aurboda.ui.screens.canHandBackAuth
import net.aurboda.ui.screens.embeddedPageUrl
import net.aurboda.ui.screens.openInBrowserTab
import net.aurboda.ui.theme.AurbodaAppTheme
import net.aurboda.update.SelfUpdate
import net.aurboda.widget.challengeWidgetUrls
import net.aurboda.writableRecordTypes
import java.time.Instant
import java.time.LocalDate
import java.time.ZoneId
import java.time.temporal.ChronoUnit

private const val PREFS_NAME = "AurbodaAppPrefs"
private const val BACKGROUND_SYNC_ENABLED_KEY = "backgroundSyncEnabled"
private const val AUTH_HANDBACK_TAG = "AuthHandback"
private const val NATIVE_OIDC_TAG = "NativeOidc"

private fun isBackgroundSyncEnabled(context: Context): Boolean {
  val prefs = context.getSharedPreferences(PREFS_NAME, Context.MODE_PRIVATE)
  return prefs.getBoolean(BACKGROUND_SYNC_ENABLED_KEY, false)
}

private fun setBackgroundSyncEnabled(
  context: Context,
  enabled: Boolean,
) {
  val prefs = context.getSharedPreferences(PREFS_NAME, Context.MODE_PRIVATE)
  prefs.edit().putBoolean(BACKGROUND_SYNC_ENABLED_KEY, enabled).apply()
  if (enabled) {
    SyncWorker.schedule(context)
  } else {
    SyncWorker.cancel(context)
  }
}

class MainActivity : ComponentActivity() {
  companion object {
    const val EXTRA_OPEN_TAB = "open_tab"
    const val TAB_ADD = "add"
    const val TAB_FEED = "feed"
    const val TAB_MORE = "more"

    /** With [EXTRA_OPEN_TAB] = [TAB_MORE], the More web page to open (e.g. "/goals"). */
    const val EXTRA_MORE_PATH = "more_path"

    /** The server id of the central notification whose tap opened the app; marked read on arrival. */
    const val EXTRA_NOTIFICATION_ID = "notification_id"
  }

  /**
   * A deep link delivered while the activity was already running. Wrapped with a
   * sequence number so tapping the same widget twice re-navigates (a plain
   * DeepLink would compare equal and not retrigger the effect).
   */
  private var runningDeepLink by mutableStateOf<DeepLinkEvent?>(null)
  private var deepLinkSeq = 0L

  // Deep links (widget / notification) steer the initial screen on a cold start
  // and, because the activity is `singleTop`, arrive in onNewIntent when the app
  // is already open — where they navigate the running app to the same place.
  override fun onCreate(savedInstanceState: Bundle?) {
    super.onCreate(savedInstanceState)
    if (takeOidcCallback(intent) && !isTaskRoot) {
      // The browser started this instance on top of its Custom Tab, which sits on the running
      // activity (singleTop only reuses the top one). Hand over to that activity, whose login
      // screen holds the pending sign-in, and close the tab and this copy.
      startActivity(
        Intent(this, MainActivity::class.java)
          .addFlags(Intent.FLAG_ACTIVITY_CLEAR_TOP or Intent.FLAG_ACTIVITY_SINGLE_TOP),
      )
      finish()
      return
    }
    val link = deepLinkFrom(intent) ?: takeSharedRecipe(intent)
    markTappedNotificationRead(intent)
    setContent {
      AurbodaAppShell {
        AutoEnablePostNotifications()
        AurbodaApp(initialTab = link?.tab, initialMorePath = link?.morePath, deepLinkEvent = runningDeepLink)
      }
    }
  }

  override fun onNewIntent(intent: Intent) {
    super.onNewIntent(intent)
    setIntent(intent)
    if (takeOidcCallback(intent)) return
    (deepLinkFrom(intent) ?: takeSharedRecipe(intent))?.let { runningDeepLink = DeepLinkEvent(++deepLinkSeq, it) }
    markTappedNotificationRead(intent)
  }

  private fun markTappedNotificationRead(intent: Intent?) {
    if (intent == null) return
    val id = intent.getStringExtra(EXTRA_NOTIFICATION_ID) ?: return
    intent.removeExtra(EXTRA_NOTIFICATION_ID)
    if (!isValidNotificationId(id)) return
    val credentials = CredentialsManager.getCredentials(this) ?: return
    lifecycleScope.launch(Dispatchers.IO) {
      val client = syncHttpClient()
      try {
        markNotificationRead(client, credentials.apiUrl, credentials.authToken, id)
      } finally {
        client.close()
      }
    }
  }

  /**
   * Routes a `net.aurboda.oidc://callback` intent through [OidcLogin]: to the login screen, or,
   * while signed in, a link's answer to the main screen and a confirmation's to the request that
   * waits for it; anything else is dropped. Clears the intent's data so a recreated activity does
   * not replay it. False for any other intent.
   */
  private fun takeOidcCallback(intent: Intent?): Boolean {
    val uri = intent?.data ?: return false
    if (!isOidcCallbackUri(uri)) return false
    intent.data = null
    OidcLogin.deliver(
      parseOidcCallback(uri) ?: OidcCallback.Failure("failed"),
      signedIn = CredentialsManager.hasCredentials(this),
    )
    return true
  }

  /**
   * The page for a recipe shared to the app. Removes the shared text, so a recreated activity does not
   * replay it; a task reopened from Recents is started with the original intent again, which is why that is
   * told apart by its flag. The action stays: tests find the activity by it.
   */
  private fun takeSharedRecipe(intent: Intent?): DeepLink? {
    if (intent == null || !intent.hasExtra(Intent.EXTRA_TEXT)) return null
    val text = intent.getCharSequenceExtra(Intent.EXTRA_TEXT)?.toString()
    val link = sharedRecipeLink(intent.action, intent.type, text) ?: return null
    intent.removeExtra(Intent.EXTRA_TEXT)
    return link.takeIf { intent.flags and Intent.FLAG_ACTIVITY_LAUNCHED_FROM_HISTORY == 0 }
  }

  private fun deepLinkFrom(intent: Intent?): DeepLink? =
    deepLinkFrom(
      intent?.getStringExtra(EXTRA_OPEN_TAB),
      intent?.getStringExtra(EXTRA_MORE_PATH),
      challengeWidgetUrls(this),
    )
}

/** A deep link that arrived at a running activity; [seq] makes every arrival distinct. */
data class DeepLinkEvent(val seq: Long, val link: DeepLink)

/** Native navigation held back until the user confirms leaving a guarded web page. */
data class PendingLeave(val message: String, val proceed: () -> Unit)

/**
 * The themed surface every screen is drawn on, sized to keep [content] above the
 * soft keyboard.
 *
 * Apps targeting API 35+ are edge-to-edge, so the window no longer resizes for
 * the IME (`adjustResize` is ignored) and the keyboard covers whatever is
 * focused — a native text field, or an input in an embedded web page. Consuming
 * [keyboardInsets] here shrinks the WebView too, which is what makes it scroll
 * the focused element into view. It also zeroes the navigation-bar inset the
 * bottom bar would otherwise add on top, so the bar lands flush above the
 * keyboard.
 *
 * [keyboardInsets] is a parameter so tests can supply a fixed inset instead of
 * driving the platform's IME.
 */
@Composable
fun AurbodaAppShell(
  keyboardInsets: WindowInsets = WindowInsets.ime,
  content: @Composable () -> Unit,
) {
  AurbodaAppTheme {
    Surface(
      modifier = Modifier.fillMaxSize().windowInsetsPadding(keyboardInsets),
      color = MaterialTheme.colorScheme.background,
    ) {
      content()
    }
  }
}

/** Starts linking [providerId] to the signed-in account: the provider opens in a browser tab, and its answer comes back to [finishOidcLink]. */
private suspend fun startOidcLink(
  context: Context,
  appState: AppState,
  authApi: AuthApi,
  providerId: String,
  loginHint: String? = null,
) {
  val creds = appState.credentials ?: return
  when (val result = authApi.oidcLinkStart(creds.serverUrl, creds.authToken, providerId, loginHint)) {
    is OidcStartResult.Success -> {
      OidcLogin.pending.start(creds.serverUrl, result.verifier, OidcIntent.Link)
      if (!openInBrowserTab(context, result.authorizationUrl)) {
        OidcLogin.pending.take()
        Toast.makeText(context, OIDC_NO_BROWSER_MESSAGE, Toast.LENGTH_LONG).show()
      }
    }
    is OidcStartResult.Error -> Toast.makeText(context, result.message, Toast.LENGTH_LONG).show()
  }
}

/**
 * Completes a link with the account's own token and the verifier of the pending link flow, then
 * opens the settings page that says how it went.
 */
private suspend fun finishOidcLink(
  appState: AppState,
  authApi: AuthApi,
  callback: OidcCallback,
  pending: PendingOidcLogin?,
) {
  val creds = appState.credentials ?: return
  val errorCode =
    when (callback) {
      is OidcCallback.LinkCode ->
        if (pending == null || pending.intent != OidcIntent.Link || pending.serverUrl != creds.serverUrl) {
          "expired"
        } else {
          authApi.oidcLinkComplete(creds.serverUrl, creds.authToken, callback.code, pending.verifier)
        }
      is OidcCallback.Failure -> callback.error
      is OidcCallback.Code, is OidcCallback.SignupCode -> return
    }
  appState.open(DeepLink(MainTab.More, linkSettingsPath(errorCode)))
}

@Suppress("ASSIGNED_VALUE_IS_NEVER_READ") // Compose state vars trigger false "assigned but never read" warnings
@Composable
fun AurbodaApp(
  initialTab: MainTab? = null,
  initialMorePath: String? = null,
  deepLinkEvent: DeepLinkEvent? = null,
) {
  val appState = rememberAppState(initialTab = initialTab, initialMorePath = initialMorePath)
  LaunchedEffect(deepLinkEvent) { deepLinkEvent?.let { appState.open(it.link) } }
  val context = LocalContext.current
  val lifecycleOwner = LocalLifecycleOwner.current
  val scope = rememberCoroutineScope()
  val ktorHttpClient = remember { syncHttpClient(onTokenRefused = { forgetRefusedToken(context, it) }) }
  var pendingLeave by remember { mutableStateOf<PendingLeave?>(null) }
  val leaveGuard = remember {
    WebLeaveGuard().apply { confirm = { message, proceed -> pendingLeave = PendingLeave(message, proceed) } }
  }

  fun guarded(action: () -> Unit) = leaveGuard.confirmThen(action)

  val authApi = remember { AuthApi.create() }
  val passkeyApi = remember { PasskeyApi.create() }
  val storeToken: (CredentialsManager.Credentials, HandbackDecision.Accept, String) -> Unit = remember(appState, context) {
    { signedIn, accepted, token ->
      CredentialsManager.saveCredentials(context, signedIn.serverUrl, accepted.username, token)
      appState.onTokenReplaced(accepted.isAdmin)
    }
  }
  val authHandback: (String) -> Unit = remember(appState, authApi, storeToken) {
    { token ->
      scope.launch {
        val refusal = takeHandedBackToken(authApi, token, { appState.credentials }) { signedIn, accepted ->
          storeToken(signedIn, accepted, token)
        }
        if (refusal != null) Log.w(AUTH_HANDBACK_TAG, "Handed-back token refused: $refusal")
      }
    }
  }

  val nativeOidc: (NativeOidcRequest) -> Unit = remember(appState, authApi, context) {
    { request ->
      when (request) {
        is NativeOidcRequest.Link ->
          scope.launch { startOidcLink(context, appState, authApi, request.providerId, request.loginHint) }
        is NativeOidcRequest.Signup -> Log.w(NATIVE_OIDC_TAG, "A signed-in page asked for a signup; ignored")
      }
    }
  }

  val nativePasskey: suspend (String) -> PasskeyCreateResult = remember(appState, context) {
    { optionsJson ->
      val serverUrl = appState.credentials?.serverUrl
      if (serverUrl == null) {
        PasskeyCreateResult.Failed("failed", "Sign in again to add a passkey.")
      } else {
        createPasskeyForServer(context, serverUrl, optionsJson)
      }
    }
  }

  val nativeConfirm: suspend (NativeConfirmRequest) -> NativeConfirmResult =
    remember(appState, authApi, passkeyApi, context, storeToken) {
      { request ->
        confirmNatively(
          request,
          authApi,
          credentials = { appState.credentials },
          passkeyLogin = { serverUrl -> passkeyApi.login(context, serverUrl) },
          openInBrowser = { url -> openInBrowserTab(context, url) },
          store = storeToken,
        )
      }
    }

  val sessionRefused by remember(context) { sessionRefusedFlow(context) }.collectAsState()
  LaunchedEffect(sessionRefused) {
    if (sessionRefused) {
      clearSessionRefused(context)
      appState.logout(SESSION_REFUSED_MESSAGE)
    }
  }

  if (appState.currentScreen == AppScreen.Main) {
    DisposableEffect(lifecycleOwner) {
      val observer =
        LifecycleEventObserver { _, event ->
          if (event == Lifecycle.Event.ON_RESUME) {
            scope.launch { appState.refreshUnreadNotifications(ktorHttpClient) }
            scope.launch { appState.refreshMenuSettings(ktorHttpClient) }
            appState.onTokenRenewed()
            scope.launch { if (renewStoredSession(context, ktorHttpClient)) appState.onTokenRenewed() }
            SessionRenewalWorker.schedule(context)
            net.aurboda.widget.ActivityTimerSyncWorker.enqueue(context)
            net.aurboda.phonesensors.PhoneSensorService.ensureRunning(context)
          }
        }
      lifecycleOwner.lifecycle.addObserver(observer)
      onDispose { lifecycleOwner.lifecycle.removeObserver(observer) }
    }
  }

  SelfUpdate(ktorHttpClient, appState.credentials?.apiUrl)

  when (appState.currentScreen) {
    AppScreen.Login -> {
      val context = LocalContext.current
      net.aurboda.ui.screens.LoginScreen(
        initialServerUrl = appState.pendingServerUrl,
        notice = appState.loginNotice,
        onSaveCredentials = { serverUrl, username, token ->
          CredentialsManager.saveCredentials(context, serverUrl, username, token)
          cancelSignedOutNotification(context)
        },
        onLoginSuccess = { appState.onLoginSuccess() },
        onAddLoginMethod = { appState.open(DeepLink(MainTab.More, ADD_LOGIN_METHOD_PATH)) },
        authApi = authApi,
        canCreateAccount = canHandBackAuth(),
        onCreateAccount = { url -> appState.openSignup(url) },
      )
    }
    AppScreen.Signup -> {
      val signupServerUrl = appState.signupServerUrl
      if (signupServerUrl != null) {
        net.aurboda.ui.screens.SignupScreen(
          serverUrl = signupServerUrl,
          onBack = { appState.closeSignup() },
          onSignedUp = { username, token ->
            CredentialsManager.saveCredentials(context, signupServerUrl, username, token)
            cancelSignedOutNotification(context)
            appState.onLoginSuccess()
          },
          authApi = authApi,
        )
      } else {
        appState.closeSignup()
      }
    }
    AppScreen.Main -> {
      val credentials = appState.credentials
      if (credentials != null) {
        // Collected rather than keyed on: consuming the callback must not cancel the completion it starts.
        LaunchedEffect(Unit) {
          OidcLogin.linkCallback.collect { callback ->
            if (callback == null) return@collect
            OidcLogin.consumeLinkCallback()
            finishOidcLink(appState, authApi, callback, OidcLogin.takeForLink())
          }
        }
        CompositionLocalProvider(
          LocalWebLeaveGuard provides leaveGuard,
          LocalAuthHandback provides authHandback,
          LocalNativeOidc provides nativeOidc,
          LocalNativePasskey provides nativePasskey,
          LocalNativeConfirm provides nativeConfirm,
        ) {
          net.aurboda.ui.screens.MainScreen(
            currentTab = appState.currentTab,
            onTabSelected = { tab ->
              guarded {
                appState.selectTab(tab)
                // Any tab: the page being left, Home's guide or Settings, may have tailored the menu.
                scope.launch { appState.refreshMenuSettings(ktorHttpClient) }
                if (tab == MainTab.More) {
                  scope.launch { appState.refreshUnreadNotifications(ktorHttpClient) }
                }
              }
            },
            unreadNotifications = appState.unreadNotifications,
            hiddenPages = appState.hiddenPages,
            homeContent = { modifier ->
              key(appState.tabReselections) {
                net.aurboda.ui.screens.EmbeddedWebScreen(
                  url = embeddedPageUrl(credentials.serverUrl, "/"),
                  baseUrl = credentials.serverUrl,
                  username = credentials.username,
                  authToken = credentials.authToken,
                  isAdmin = appState.isAdmin,
                  modifier = modifier,
                )
              }
            },
            syncContent = { modifier ->
              HealthConnectScreen(
                apiUrl = credentials.apiUrl,
                username = credentials.username,
                authToken = credentials.authToken,
                modifier = modifier,
              )
            },
            addContent = { modifier ->
              net.aurboda.ui.screens.AddDataScreen(
                apiUrl = credentials.apiUrl,
                authToken = credentials.authToken,
                modifier = modifier,
                onOpenWebPage = { path ->
                  guarded {
                    appState.selectTab(MainTab.More)
                    appState.openMoreDestination(MoreDestination.Web(path))
                  }
                },
              )
            },
            feedContent = { modifier ->
              key(appState.tabReselections) {
                net.aurboda.ui.screens.EmbeddedWebScreen(
                  url = embeddedPageUrl(credentials.serverUrl, "/feed"),
                  baseUrl = credentials.serverUrl,
                  username = credentials.username,
                  authToken = credentials.authToken,
                  isAdmin = appState.isAdmin,
                  modifier = modifier,
                )
              }
            },
            moreContent = { modifier ->
              net.aurboda.ui.screens.MoreScreen(
                credentials = credentials,
                destination = appState.moreDestination,
                onSelect = { destination -> appState.openMoreDestination(destination) },
                onBack = {
                  guarded {
                    appState.closeMoreDestination()
                    scope.launch { appState.refreshUnreadNotifications(ktorHttpClient) }
                    scope.launch { appState.refreshMenuSettings(ktorHttpClient) }
                  }
                },
                onOpenWebPage = { path -> appState.openMoreDestination(MoreDestination.Web(path)) },
                onOpenTab = { tab -> guarded { appState.selectTab(tab) } },
                openSections = appState.openMenuSections,
                onToggleSection = { id -> appState.toggleMenuSection(id) },
                unreadNotifications = appState.unreadNotifications,
                hiddenPages = appState.hiddenPages,
                pinnedPages = appState.pinnedPages,
                isAdmin = appState.isAdmin,
                webPageLinks = appState.morePageLinks,
                onServerUrlChange = { newUrl -> appState.changeServerUrl(newUrl) },
                onLogout = { appState.logout() },
                modifier = modifier,
              )
            },
          )
        }
      } else {
        // Should not happen, but handle gracefully
        appState.logout()
      }
    }
  }

  pendingLeave?.let { leave ->
    AlertDialog(
      onDismissRequest = { pendingLeave = null },
      text = { Text(leave.message) },
      confirmButton = {
        TextButton(
          onClick = {
            pendingLeave = null
            leave.proceed()
          },
        ) {
          Text("Leave")
        }
      },
      dismissButton = {
        TextButton(onClick = { pendingLeave = null }) {
          Text("Stay")
        }
      },
    )
  }
}

@Suppress("ASSIGNED_VALUE_IS_NEVER_READ") // Compose state vars trigger false "assigned but never read" warnings
@Composable
fun HealthConnectScreen(
  apiUrl: String,
  username: String,
  authToken: String,
  modifier: Modifier = Modifier,
) {
  val context = LocalContext.current
  val lifecycleOwner = LocalLifecycleOwner.current
  val healthConnectClient = remember { HealthConnectClient.getOrCreate(context) }
  val readableRecordTypes = remember { healthConnectClient.availableRecordTypes() }

  var grantedPermissions by remember { mutableStateOf<Set<String>>(emptySet()) }
  val grantedRecordTypes by remember(grantedPermissions) {
    derivedStateOf { getGrantedRecordTypes(grantedPermissions, readableRecordTypes) }
  }
  val hasAnyPermissions by remember(grantedRecordTypes) {
    derivedStateOf { grantedRecordTypes.isNotEmpty() }
  }
  val hasAllReadPermissions by remember(grantedPermissions) {
    derivedStateOf {
      val readPerms = readableRecordTypes.map { HealthPermission.getReadPermission(it) }.toSet()
      grantedPermissions.containsAll(readPerms)
    }
  }
  val hasAllWritePermissions by remember(grantedPermissions) {
    derivedStateOf {
      val writePerms = writableRecordTypes.map { HealthPermission.getWritePermission(it) }.toSet()
      grantedPermissions.containsAll(writePerms)
    }
  }
  val hasAllPermissions by remember(hasAllReadPermissions, hasAllWritePermissions) {
    derivedStateOf { hasAllReadPermissions && hasAllWritePermissions }
  }
  val categoryStatuses by remember(grantedPermissions) {
    derivedStateOf {
      val readableCategories =
        healthDataCategories
          .map { category -> category.copy(recordTypes = category.recordTypes.filter { it in readableRecordTypes }) }
          .filter { it.recordTypes.isNotEmpty() }
      getCategoryStatuses(grantedPermissions, readableCategories)
    }
  }

  val reporter = remember(context) { context.syncProgressReporter() }
  val progressState by reporter.state.collectAsState()
  val isProcessing = progressState.isRunning
  var permissionStatusMessage by remember { mutableStateOf("Checking permissions...") }
  var backgroundSyncEnabled by remember { mutableStateOf(isBackgroundSyncEnabled(context)) }
  var showBatteryOptimizationDialog by remember { mutableStateOf(false) }
  val bgSyncStatusFlow = remember(context) {
    (context.applicationContext as? AurbodaApplication)?.backgroundSyncStatus
      ?: kotlinx.coroutines.flow.MutableStateFlow(BackgroundSyncStatus())
  }
  val bgSyncStatus by bgSyncStatusFlow.collectAsState()
  val requestCount =
    remember(isProcessing, bgSyncStatus) {
      healthConnectSyncStore(context).requestCount().on(LocalDate.now())
    }

  var awSyncEnabled by remember { mutableStateOf(isActivityWatchSyncEnabled(context)) }
  var awSyncResult by remember { mutableStateOf<ActivityWatchSyncResult?>(null) }

  val batteryOptimizationLauncher =
    rememberLauncherForActivityResult(
      contract = ActivityResultContracts.StartActivityForResult(),
    ) {
      if (isIgnoringBatteryOptimizations(context)) {
        Log.d("BatteryOptimization", "Battery optimization exemption granted")
      } else {
        Log.d("BatteryOptimization", "Battery optimization exemption was not granted")
      }
    }

  val scope = rememberCoroutineScope()
  val allPermissions =
    remember(readableRecordTypes) {
      val readPerms = readableRecordTypes.map { HealthPermission.getReadPermission(it) }
      val writePerms = writableRecordTypes.map { HealthPermission.getWritePermission(it) }
      (readPerms + writePerms + HC_BACKGROUND_READ_PERMISSION + HC_HISTORY_READ_PERMISSION).toSet()
    }
  val hasBackgroundReadPermission by remember(grantedPermissions) {
    derivedStateOf { HC_BACKGROUND_READ_PERMISSION in grantedPermissions }
  }
  val hasHistoryReadPermission by remember(grantedPermissions) {
    derivedStateOf { HC_HISTORY_READ_PERMISSION in grantedPermissions }
  }
  val historyReadAvailable =
    remember {
      runCatching {
        healthConnectClient.features.getFeatureStatus(HealthConnectFeatures.FEATURE_READ_HEALTH_DATA_HISTORY) ==
          HealthConnectFeatures.FEATURE_STATUS_AVAILABLE
      }.getOrDefault(false)
    }
  val ktorHttpClient = remember { syncHttpClient(onTokenRefused = { forgetRefusedToken(context, it) }) }

  val syncStore = remember(context) { healthConnectSyncStore(context) }
  val countForegroundRequest = { syncStore.countRequest(LocalDate.now(), background = false) }

  /**
   * With no changes token, or types granted since it was taken, runs [runHealthConnectImport] (all the
   * history Health Connect allows, of every type or only the added ones, resumable across runs) first;
   * then [runHealthConnectSync] (changes since the token, then the totals of the days they touched).
   * [manual] (Sync Now) refreshes every day's totals and reads even while a rate-limit pause lasts.
   */
  suspend fun syncHealthData(
    currentActiveContext: Context,
    manual: Boolean,
  ) {
    if (grantedRecordTypes.isEmpty()) {
      reporter.updateStage(SyncStage.HealthConnect) {
        it.copy(status = SyncStageStatus.Skipped, message = "No permissions granted")
      }
      Log.d("SyncData", "syncHealthData called but no granted types.")
      return
    }
    val typesToFetch = grantedRecordTypes
    Log.d("SyncData", "Starting sync for ${typesToFetch.size} granted types...")
    val grantedNames = typesToFetch.map { it.simpleName.orEmpty() }.sorted()
    syncStore.noteGrantedTypes(grantedNames)

    if (syncStore.needsImport(grantedNames)) {
      val pausedUntil = if (manual) null else syncStore.activePause(Instant.now())
      if (pausedUntil != null) {
        reporter.updateStage(SyncStage.HealthConnect) {
          it.copy(status = SyncStageStatus.Skipped, message = pausedMessage(pausedUntil, ZoneId.systemDefault()))
        }
        return
      }
      Log.d("SyncData", "Importing from Health Connect.")
      try {
        val result =
          runHealthConnectImport(
            reader = healthConnectReader(healthConnectClient, countForegroundRequest),
            store = syncStore,
            grantedTypes = typesToFetch.toSet(),
            uploadPage = { records, deletionIds ->
              sendPage(records, deletionIds, apiUrl, authToken, ktorHttpClient, reporter, "SyncData")
            },
            reporter = reporter,
          )
        Log.d("SyncData", "Health Connect import: $result")
        if (result is HealthConnectSyncResult.Paused) return
        if (syncStore.loadToken() == null && result != HealthConnectSyncResult.Done) return
      } catch (e: CancellationException) {
        throw e
      } catch (e: Exception) {
        Log.e("SyncData", "Error during the Health Connect import.", e)
        reporter.updateStage(SyncStage.HealthConnect) {
          it.copy(status = SyncStageStatus.Failed, errorMessage = "import error: ${e.message}")
        }
        return
      }
    }

    try {
      val result =
        runHealthConnectSync(
          reader = healthConnectReader(healthConnectClient, countForegroundRequest),
          store = syncStore,
          grantedTypes = typesToFetch.toSet(),
          manual = manual,
          uploadPage = { records, deletionIds ->
            sendPage(records, deletionIds, apiUrl, authToken, ktorHttpClient, reporter, "SyncData")
          },
          uploadAggregates = { aggregates ->
            sendDailyAggregates(aggregates, apiUrl, authToken, ktorHttpClient, reporter)
          },
          reporter = reporter,
        )
      Log.d("SyncData", "Health Connect sync: $result")
      if (result == HealthConnectSyncResult.Done) clearStaleRateLimitStatus(currentActiveContext)
    } catch (e: CancellationException) {
      throw e
    } catch (e: Exception) {
      Log.e("SyncData", "Error during incremental sync.", e)
      reporter.updateStage(SyncStage.HealthConnect) {
        it.copy(status = SyncStageStatus.Failed, errorMessage = e.message)
      }
    }
  }

  suspend fun refreshPermissions() {
    grantedPermissions = healthConnectClient.permissionController.getGrantedPermissions()
    val count = grantedRecordTypes.size
    Log.d("HealthConnect", "Permissions refreshed: $count/${readableRecordTypes.size} types granted")
    permissionStatusMessage =
      if (count > 0) "$count of ${readableRecordTypes.size} data types authorized."
      else "No permissions granted."
  }

  val requestPermissionLauncher =
    rememberLauncherForActivityResult(
      contract = ActivityResultContracts.RequestMultiplePermissions(),
    ) { _ ->
      // Don't trust the launcher result -- re-query actual permissions from system
      scope.launch {
        val hadHistoryAccess = HC_HISTORY_READ_PERMISSION in grantedPermissions
        refreshPermissions()
        if (!hadHistoryAccess && HC_HISTORY_READ_PERMISSION in grantedPermissions) {
          Log.d("HealthConnect", "History access granted, importing everything again")
          syncStore.restartImport()
        }
        if (grantedRecordTypes.isNotEmpty() && !reporter.state.value.isRunning) {
          reporter.begin()
          try {
            syncHealthData(context, manual = false)
          } finally {
            reporter.end()
          }
        }
      }
    }

  suspend fun checkPermissionsAndSync(
    coroutineScope: CoroutineScope,
    currentContext: Context,
  ) {
    grantedPermissions = healthConnectClient.permissionController.getGrantedPermissions()
    val grantedCount = grantedRecordTypes.size
    Log.d("HealthConnect", "Permission check: $grantedCount/${readableRecordTypes.size} types granted")

    if (grantedCount > 0) {
      permissionStatusMessage = "$grantedCount of ${readableRecordTypes.size} data types authorized."
      coroutineScope.launch {
        if (reporter.state.value.isRunning) return@launch
        reporter.begin()
        try {
          syncHealthData(currentContext, manual = false)
        } finally {
          reporter.end()
        }
      }
    } else {
      permissionStatusMessage = "No permissions granted. Requesting access..."
      requestPermissionLauncher.launch(allPermissions.toTypedArray())
    }
  }

  /** Perform full sync: Health Connect data and daily totals + outbound + ActivityWatch. */
  suspend fun syncNow(
    currentContext: Context,
    manual: Boolean,
  ) {
    if (reporter.state.value.isRunning) return
    reporter.begin()
    var fatal: String? = null
    try {
      syncHealthData(currentContext, manual)

      try {
        processOutboundSync(
          apiUrl = apiUrl,
          authToken = authToken,
          httpClient = ktorHttpClient,
          healthConnectClient = healthConnectClient,
          grantedPermissions = grantedPermissions,
          reporter = reporter,
        )
      } catch (e: Exception) {
        Log.w("OutboundSync", "Outbound sync failed in syncNow: ${e.message}", e)
        reporter.updateStage(SyncStage.Outbound) {
          it.copy(status = SyncStageStatus.Failed, errorMessage = e.message)
        }
      }

      if (awSyncEnabled) {
        reporter.updateStage(SyncStage.ActivityWatch) {
          it.copy(status = SyncStageStatus.Active, message = "Syncing app usage…")
        }
        try {
          val r =
            processActivityWatchSync(
              apiUrl = apiUrl,
              username = username,
              authToken = authToken,
              httpClient = ktorHttpClient,
              context = currentContext,
            )
          awSyncResult = r
          reporter.updateStage(SyncStage.ActivityWatch) {
            when {
              r.error != null -> it.copy(status = SyncStageStatus.Failed, errorMessage = r.error)
              !r.available -> it.copy(status = SyncStageStatus.Skipped, message = "Not detected")
              else -> it.copy(status = SyncStageStatus.Done, message = r.progressMessage(), sentRecords = r.eventsPushed)
            }
          }
        } catch (e: Exception) {
          Log.w("ActivityWatch", "AW sync failed in syncNow: ${e.message}", e)
          awSyncResult = ActivityWatchSyncResult(error = e.message)
          reporter.updateStage(SyncStage.ActivityWatch) {
            it.copy(status = SyncStageStatus.Failed, errorMessage = e.message)
          }
        }
      }
    } catch (e: Exception) {
      fatal = e.message
      Log.e("SyncNow", "syncNow fatal: ${e.message}", e)
    } finally {
      reporter.end(fatal)
    }
  }

  LaunchedEffect(Unit) {
    Log.d("HealthConnectScreen", "LaunchedEffect: Initial check")
    checkPermissionsAndSync(this, context)
    if (backgroundSyncEnabled) {
      SyncWorker.schedule(context)
    }
  }

  DisposableEffect(lifecycleOwner) {
    val observer =
      LifecycleEventObserver { _, event ->
        if (event == Lifecycle.Event.ON_RESUME) {
          Log.d("HealthConnectScreen", "App resumed. HasAny: $hasAnyPermissions, IsProcessing: $isProcessing")
          if (hasAnyPermissions && !reporter.state.value.isRunning) {
            scope.launch {
              refreshPermissions()
              if (reporter.state.value.isRunning) return@launch
              reporter.begin()
              try {
                syncHealthData(context, manual = false)
                try {
                  processOutboundSync(
                    apiUrl = apiUrl,
                    authToken = authToken,
                    httpClient = ktorHttpClient,
                    healthConnectClient = healthConnectClient,
                    grantedPermissions = grantedPermissions,
                    reporter = reporter,
                  )
                } catch (e: Exception) {
                  Log.w("OutboundSync", "Outbound sync failed on resume: ${e.message}")
                  reporter.updateStage(SyncStage.Outbound) {
                    it.copy(status = SyncStageStatus.Failed, errorMessage = e.message)
                  }
                }
              } finally {
                reporter.end()
              }
              net.aurboda.widget.HrZoneWidgetProvider
                .triggerUpdate(context)
              net.aurboda.widget.ChallengeWidgetProvider
                .triggerUpdate(context)
              net.aurboda.widget.MetricWidgetProvider
                .triggerUpdate(context)
              net.aurboda.widget.LastSleepWidgetProvider
                .triggerUpdate(context)
            }
          }
        }
      }
    lifecycleOwner.lifecycle.addObserver(observer)
    onDispose {
      lifecycleOwner.lifecycle.removeObserver(observer)
    }
  }

  LaunchedEffect(backgroundSyncEnabled, hasAnyPermissions, lifecycleOwner) {
    if (backgroundSyncEnabled && hasAnyPermissions) {
      lifecycleOwner.repeatOnLifecycle(Lifecycle.State.RESUMED) {
        Log.d("HealthConnectScreen", "Starting periodic sync loop (60s interval)")
        while (true) {
          delay(60_000L)
          if (!reporter.state.value.isRunning) {
            Log.d("HealthConnectScreen", "Periodic sync: fetching and sending data")
            // In the screen's scope, so the app going to the background does not cancel a run halfway.
            scope.launch { syncNow(context, manual = false) }
          }
        }
      }
    }
  }

  LazyColumn(
    modifier = modifier.fillMaxSize().padding(16.dp),
    verticalArrangement = Arrangement.spacedBy(12.dp),
    horizontalAlignment = Alignment.CenterHorizontally,
  ) {
    item {
      androidx.compose.material3.Card(
        modifier = Modifier.fillMaxWidth(),
      ) {
        Column(
          modifier = Modifier.padding(16.dp),
          verticalArrangement = Arrangement.spacedBy(8.dp),
        ) {
          Row(
            verticalAlignment = Alignment.CenterVertically,
            horizontalArrangement = Arrangement.spacedBy(8.dp),
          ) {
            Text(
              "Health Connect Sync",
              style = MaterialTheme.typography.titleMedium,
              fontWeight = FontWeight.Bold,
            )
            if (isProcessing) {
              androidx.compose.material3.CircularProgressIndicator(
                modifier = Modifier.height(16.dp).width(16.dp),
                strokeWidth = 2.dp,
              )
            }
          }

          SyncProgressView(
            state = progressState,
            permissionStatusMessage = permissionStatusMessage,
            activityWatchEnabled = awSyncEnabled,
          )

          Text(
            "${grantedRecordTypes.size} of ${readableRecordTypes.size} data types authorized",
            style = MaterialTheme.typography.bodyMedium,
          )

          Row(
            verticalAlignment = Alignment.CenterVertically,
            horizontalArrangement = Arrangement.spacedBy(8.dp),
          ) {
            Text("Background Sync", style = MaterialTheme.typography.bodyMedium)
            Switch(
              checked = backgroundSyncEnabled,
              onCheckedChange = { enabled ->
                backgroundSyncEnabled = enabled
                setBackgroundSyncEnabled(context, enabled)
                if (enabled && !isIgnoringBatteryOptimizations(context)) {
                  showBatteryOptimizationDialog = true
                }
              },
            )
          }

          if (backgroundSyncEnabled) {
            BackgroundSyncStatusRow(bgSyncStatus)
          }

          Text(
            requestCountLine(requestCount),
            style = MaterialTheme.typography.bodySmall,
            color = MaterialTheme.colorScheme.onSurfaceVariant,
          )

          // Background read permission is granted separately from foreground reads:
          // Health Connect requires the user to grant at least one foreground read first,
          // then offers a separate "all the time" / "while in use" prompt for this one.
          if (hasAnyPermissions && !hasBackgroundReadPermission) {
            androidx.compose.material3.Surface(
              shape = MaterialTheme.shapes.small,
              color = MaterialTheme.colorScheme.surfaceVariant,
              modifier = Modifier.fillMaxWidth(),
            ) {
              Column(modifier = Modifier.padding(12.dp)) {
                Text(
                  "Background access not granted",
                  style = MaterialTheme.typography.bodyMedium,
                  fontWeight = FontWeight.Bold,
                )
                androidx.compose.foundation.layout
                  .Spacer(modifier = Modifier.height(4.dp))
                Text(
                  "Periodic background sync needs Health Connect to allow reads " +
                    "while Aurboda is closed. Without it, the every-15-minute job " +
                    "fails until you open the app.",
                  style = MaterialTheme.typography.bodySmall,
                  color = MaterialTheme.colorScheme.onSurfaceVariant,
                )
                androidx.compose.foundation.layout
                  .Spacer(modifier = Modifier.height(8.dp))
                androidx.compose.material3.OutlinedButton(
                  onClick = {
                    requestPermissionLauncher.launch(arrayOf(HC_BACKGROUND_READ_PERMISSION))
                  },
                  modifier = Modifier.fillMaxWidth(),
                ) {
                  Text("Allow Background Access")
                }
              }
            }
          }

          if (hasAnyPermissions && !hasHistoryReadPermission && historyReadAvailable) {
            androidx.compose.material3.Surface(
              shape = MaterialTheme.shapes.small,
              color = MaterialTheme.colorScheme.surfaceVariant,
              modifier = Modifier.fillMaxWidth(),
            ) {
              Column(modifier = Modifier.padding(12.dp)) {
                Text(
                  "Older history not readable",
                  style = MaterialTheme.typography.bodyMedium,
                  fontWeight = FontWeight.Bold,
                )
                androidx.compose.foundation.layout
                  .Spacer(modifier = Modifier.height(4.dp))
                Text(
                  "Health Connect lets Aurboda read only the 30 days before it was first " +
                    "given access. Allow history access to import everything Health Connect holds.",
                  style = MaterialTheme.typography.bodySmall,
                  color = MaterialTheme.colorScheme.onSurfaceVariant,
                )
                androidx.compose.foundation.layout
                  .Spacer(modifier = Modifier.height(8.dp))
                androidx.compose.material3.OutlinedButton(
                  onClick = {
                    requestPermissionLauncher.launch(arrayOf(HC_HISTORY_READ_PERMISSION))
                  },
                  modifier = Modifier.fillMaxWidth(),
                ) {
                  Text("Allow History Access")
                }
              }
            }
          }

          Button(
            onClick = { scope.launch { syncNow(context, manual = true) } },
            enabled = hasAnyPermissions && !isProcessing,
            modifier = Modifier.fillMaxWidth(),
          ) {
            Text("Sync Now")
          }

          if (!hasAllPermissions) {
            var permissionsExpanded by remember { mutableStateOf(false) }
            val missingLabel =
              if (!hasAllReadPermissions && !hasAllWritePermissions) {
                "Read & write permissions pending"
              } else if (!hasAllReadPermissions) {
                "Read permissions pending"
              } else {
                "Write permissions pending"
              }

            androidx.compose.material3.Surface(
              onClick = { permissionsExpanded = !permissionsExpanded },
              shape = MaterialTheme.shapes.small,
              color = MaterialTheme.colorScheme.surfaceVariant,
              modifier = Modifier.fillMaxWidth(),
            ) {
              Column(modifier = Modifier.padding(12.dp)) {
                Row(
                  verticalAlignment = Alignment.CenterVertically,
                  horizontalArrangement = Arrangement.SpaceBetween,
                  modifier = Modifier.fillMaxWidth(),
                ) {
                  Text(
                    missingLabel,
                    style = MaterialTheme.typography.bodySmall,
                    color = MaterialTheme.colorScheme.onSurfaceVariant,
                  )
                  Text(
                    if (permissionsExpanded) "\u25B2" else "\u25BC",
                    style = MaterialTheme.typography.bodySmall,
                    color = MaterialTheme.colorScheme.onSurfaceVariant,
                  )
                }

                if (permissionsExpanded) {
                  androidx.compose.foundation.layout
                    .Spacer(modifier = Modifier.height(8.dp))
                  if (hasAllReadPermissions && !hasAllWritePermissions) {
                    Text(
                      "Write access allows outbound sync (pushing data to Health Connect). " +
                        "If the button has no effect, use Health Connect Settings.",
                      style = MaterialTheme.typography.bodySmall,
                      color = MaterialTheme.colorScheme.onSurfaceVariant,
                    )
                    androidx.compose.foundation.layout
                      .Spacer(modifier = Modifier.height(8.dp))
                  }
                  androidx.compose.material3.OutlinedButton(
                    onClick = {
                      requestPermissionLauncher.launch(allPermissions.toTypedArray())
                    },
                    modifier = Modifier.fillMaxWidth(),
                  ) {
                    Text(if (hasAllReadPermissions) "Grant Write Permissions" else "Grant All Permissions")
                  }
                  androidx.compose.material3.TextButton(
                    onClick = {
                      val intent =
                        Intent("androidx.health.ACTION_MANAGE_HEALTH_PERMISSIONS")
                          .putExtra(Intent.EXTRA_PACKAGE_NAME, context.packageName)
                      try {
                        context.startActivity(intent)
                      } catch (e: Exception) {
                        Log.w("HealthConnect", "Could not open HC settings: ${e.message}")
                      }
                    },
                  ) {
                    Text(
                      "Open Health Connect Settings",
                      style = MaterialTheme.typography.bodySmall,
                    )
                  }
                }
              }
            }
          }

          Text(
            "Build ${BuildConfig.BUILD_TIMESTAMP}",
            style = MaterialTheme.typography.labelSmall,
            color = MaterialTheme.colorScheme.onSurfaceVariant.copy(alpha = 0.5f),
            modifier = Modifier.align(Alignment.End),
          )
        }
      }
    }

    item {
      androidx.compose.material3.Card(
        modifier = Modifier.fillMaxWidth(),
      ) {
        Column(
          modifier = Modifier.padding(16.dp),
          verticalArrangement = Arrangement.spacedBy(8.dp),
        ) {
          Text(
            "ActivityWatch",
            style = MaterialTheme.typography.titleMedium,
            fontWeight = FontWeight.Bold,
          )
          Text(
            "Sync app usage data from ActivityWatch for Android.",
            style = MaterialTheme.typography.bodySmall,
            color = MaterialTheme.colorScheme.onSurfaceVariant,
          )

          Row(
            verticalAlignment = Alignment.CenterVertically,
            horizontalArrangement = Arrangement.spacedBy(8.dp),
          ) {
            Text("ActivityWatch Sync", style = MaterialTheme.typography.bodyMedium)
            Switch(
              checked = awSyncEnabled,
              onCheckedChange = { enabled ->
                awSyncEnabled = enabled
                setActivityWatchSyncEnabled(context, enabled)
              },
            )
          }

          if (awSyncEnabled) {
            ActivityWatchKeySetting()
            ActivityWatchBrowserSetting()
            val result = awSyncResult
            val awStatusText =
              when {
                result == null -> "Sync on next run"
                result.error != null -> "Error: ${result.error}"
                !result.available -> "ActivityWatch not detected"
                result.bucketsFound == 0 -> "No app-usage buckets found"
                else -> result.progressMessage()
              }
            val awStatusColor =
              when {
                result == null -> MaterialTheme.colorScheme.onSurfaceVariant
                result.error != null -> MaterialTheme.colorScheme.error
                !result.available -> MaterialTheme.colorScheme.onSurfaceVariant
                result.eventsPushed > 0 -> MaterialTheme.colorScheme.primary
                else -> MaterialTheme.colorScheme.onSurfaceVariant
              }
            Text(
              awStatusText,
              style = MaterialTheme.typography.bodySmall,
              color = awStatusColor,
            )

            if (result != null && !result.available) {
              Text(
                "Install ActivityWatch for Android to sync app usage data.",
                style = MaterialTheme.typography.bodySmall,
                color = MaterialTheme.colorScheme.onSurfaceVariant,
              )
            }
          }
        }
      }
    }

    item {
      PhoneSensorsCard()
    }

    items(categoryStatuses.size) { index ->
      val status = categoryStatuses[index]
      val iconText =
        when {
          status.allGranted -> "\u2705" // green check
          status.partiallyGranted -> "\u26A0\uFE0F" // amber warning
          else -> "\u274C" // red X
        }
      val iconColor =
        when {
          status.allGranted -> MaterialTheme.colorScheme.primary
          status.partiallyGranted -> MaterialTheme.colorScheme.tertiary
          else -> MaterialTheme.colorScheme.error
        }

      androidx.compose.material3.Card(
        modifier = Modifier.fillMaxWidth(),
      ) {
        Row(
          modifier = Modifier.padding(12.dp).fillMaxWidth(),
          verticalAlignment = Alignment.CenterVertically,
          horizontalArrangement = Arrangement.spacedBy(12.dp),
        ) {
          Text(iconText, style = MaterialTheme.typography.titleLarge)

          Column(modifier = Modifier.weight(1f)) {
            Text(
              status.category.name,
              style = MaterialTheme.typography.titleSmall,
              fontWeight = FontWeight.Bold,
            )
            Text(
              status.category.description,
              style = MaterialTheme.typography.bodySmall,
              color = MaterialTheme.colorScheme.onSurfaceVariant,
            )
            if (!status.allGranted) {
              Text(
                "${status.grantedCount}/${status.totalCount} types",
                style = MaterialTheme.typography.bodySmall,
                color = iconColor,
              )
            }
          }

          if (!status.allGranted) {
            androidx.compose.material3.OutlinedButton(
              onClick = {
                val categoryPermissions =
                  status.category.recordTypes
                    .flatMap { type ->
                      buildList {
                        add(HealthPermission.getReadPermission(type))
                        if (type in writableRecordTypes) add(HealthPermission.getWritePermission(type))
                      }
                    }.toTypedArray()
                requestPermissionLauncher.launch(categoryPermissions)
              },
            ) {
              Text("Grant")
            }
          }
        }
      }
    }

    if (!hasAnyPermissions && !isProcessing) {
      item {
        Text(
          "Grant at least one data category to start syncing your health data.",
          style = MaterialTheme.typography.bodyMedium,
          color = MaterialTheme.colorScheme.onSurfaceVariant,
          textAlign = TextAlign.Center,
          modifier = Modifier.padding(vertical = 16.dp),
        )
      }
    }
  }

  if (showBatteryOptimizationDialog) {
    AlertDialog(
      onDismissRequest = { showBatteryOptimizationDialog = false },
      title = { Text("Battery Optimization") },
      text = {
        Text(
          "For reliable background sync, allow Aurboda to run " +
            "without battery restrictions. This helps ensure your " +
            "health data syncs even when the app is closed.",
        )
      },
      confirmButton = {
        Button(
          onClick = {
            showBatteryOptimizationDialog = false
            batteryOptimizationLauncher.launch(
              createBatteryOptimizationIntent(context),
            )
          },
        ) {
          Text("Allow")
        }
      },
      dismissButton = {
        Button(
          onClick = { showBatteryOptimizationDialog = false },
        ) {
          Text("Not Now")
        }
      },
    )
  }
}

@Preview(showBackground = true)
@Composable
fun HealthConnectScreenPreview() {
  AurbodaAppTheme {
    HealthConnectScreen(
      apiUrl = "https://example.com/api",
      username = "preview",
      authToken = "preview-token",
    )
  }
}
