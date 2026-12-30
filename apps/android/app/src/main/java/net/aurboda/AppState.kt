package net.aurboda

import android.content.Context
import android.content.Intent
import androidx.compose.runtime.Composable
import androidx.compose.runtime.getValue
import androidx.compose.runtime.mutableIntStateOf
import androidx.compose.runtime.mutableStateOf
import androidx.compose.runtime.saveable.Saver
import androidx.compose.runtime.saveable.listSaver
import androidx.compose.runtime.saveable.rememberSaveable
import androidx.compose.runtime.setValue
import androidx.compose.ui.platform.LocalContext
import io.ktor.client.HttpClient

enum class AppScreen {
    Login,
    Signup,
    Main
}

enum class MainTab {
    Home,
    Add,
    Feed,
    Sync,
    More
}

/**
 * Where a widget or notification tap asks the app to go: a tab, and for the More
 * tab optionally the web page to push (a site path like "/goals", or the absolute
 * URL of a challenge on another instance that the user configured a widget for).
 */
data class DeepLink(val tab: MainTab, val morePath: String? = null)

/**
 * Decode the [MainActivity.EXTRA_OPEN_TAB] / [MainActivity.EXTRA_MORE_PATH] extras; null when there is no link.
 *
 * The activity is exported, so any app can send these. A More path is kept only when it is a site path or an
 * http(s) URL in [allowedAbsoluteUrls]; anything else opens the More hub instead.
 */
fun deepLinkFrom(openTab: String?, morePath: String?, allowedAbsoluteUrls: Set<String> = emptySet()): DeepLink? {
    val tab =
        when (openTab) {
            MainActivity.TAB_ADD -> MainTab.Add
            MainActivity.TAB_FEED -> MainTab.Feed
            MainActivity.TAB_MORE -> MainTab.More
            else -> return null
        }
    val path = morePath?.takeIf { tab == MainTab.More && isAllowedMorePath(it, allowedAbsoluteUrls) }
    return DeepLink(tab, path)
}

private fun isAllowedMorePath(path: String, allowedAbsoluteUrls: Set<String>): Boolean {
    if (path.startsWith("/")) return !path.startsWith("//")
    if (!path.startsWith("http://") && !path.startsWith("https://")) return false
    val normalized = path.trimEnd('/')
    return allowedAbsoluteUrls.any { it.trimEnd('/') == normalized }
}

private const val SHARED_RECIPE_PATH = "/meals/share"
private val SHARED_ADDRESS = Regex("""https://[^\s<>"]+""", RegexOption.IGNORE_CASE)
private const val SENTENCE_END = ".,;:!?'*]}»”’…"

/** Any app can send a text of any length, and it is read on the main thread. */
private const val SHARED_TEXT_READ = 4000

/**
 * The page a share to the app opens; null for any other intent.
 *
 * Any app can send a share, so all it can choose is the `url` parameter of the one page: the first https
 * address in the first [SHARED_TEXT_READ] characters of [text]. Without one the page asks for the address. The rest of
 * the text is not passed on.
 */
fun sharedRecipeLink(action: String?, type: String?, text: String?): DeepLink? {
    if (action != Intent.ACTION_SEND || type != "text/plain") return null
    val address = SHARED_ADDRESS.find(text.orEmpty().take(SHARED_TEXT_READ))?.value?.withoutSentenceEnd()
    return DeepLink(MainTab.More, SHARED_RECIPE_PATH + address?.let { "?url=${urlEncode(it)}" }.orEmpty())
}

/** Drops the punctuation of the sentence an address stands in. A bracket opened in the address stays. */
private fun String.withoutSentenceEnd(): String {
    var closedOutside = count { it == ')' } - count { it == '(' }
    var end = length
    while (end > 0) {
        val last = this[end - 1]
        if (last == ')' && closedOutside > 0) {
            closedOutside--
        } else if (last !in SENTENCE_END) {
            break
        }
        end--
    }
    return take(end)
}

class AppState(
    private val context: Context,
    initialScreen: AppScreen,
    initialTab: MainTab = MainTab.Home,
    initialMoreDestination: MoreDestination? = null
) {
    var currentScreen by mutableStateOf(initialScreen)
        private set

    var currentTab by mutableStateOf(initialTab)
        private set

    /** The sub-page pushed inside the More tab, or null while its hub is showing. */
    var moreDestination by mutableStateOf(initialMoreDestination)
        private set

    /** Bumped when the current tab is tapped again; embedded tabs key on it to restart at their root page. */
    var tabReselections by mutableIntStateOf(0)
        private set

    /**
     * Bumped by every deep link that names a More page; the embedded page keys on it,
     * so a link reloads a page already showing.
     */
    var morePageLinks by mutableIntStateOf(0)
        private set

    var pendingServerUrl by mutableStateOf<String?>(null)
        private set

    /** Shown on the login screen to say why the user was logged out, e.g. [SESSION_REFUSED_MESSAGE]. */
    var loginNotice by mutableStateOf<String?>(null)
        private set

    /** Unread in-app notifications, shown as a badge on More and on its Notifications row. */
    var unreadNotifications by mutableIntStateOf(0)
        private set

    /** Menu paths the user hid from the menus (`hidden_pages`): the last list fetched, empty until one arrives. */
    var hiddenPages by mutableStateOf<List<String>>(emptyList())
        private set

    /** Menu paths the user pinned to the top of the menus (`pinned_pages`), in order; kept as [hiddenPages] is. */
    var pinnedPages by mutableStateOf<List<String>>(emptyList())
        private set

    /** Whether the server says the user is an admin (`is_admin`); null until it has answered. */
    var isAdmin by mutableStateOf<Boolean?>(null)
        private set

    /** The More hub's sections the user opened, by id; closed until opened, and remembered. */
    var openMenuSections by mutableStateOf(MenuSectionsStore.load(context))
        private set

    /** The server the signup page is shown for, while [currentScreen] is [AppScreen.Signup]. */
    var signupServerUrl by mutableStateOf<String?>(null)
        private set

    /** Bumped when the stored credentials change under a running Main screen, so it reads them again. */
    private var credentialsVersion by mutableIntStateOf(0)

    // Reading the version makes a composition that read the credentials read them again after a change.
    val credentials: CredentialsManager.Credentials?
        get() = credentialsVersion.let { CredentialsManager.getCredentials(context) }

    fun onLoginSuccess() {
        // Before the server is cleared: a composition in between would close a signup that has none.
        currentScreen = AppScreen.Main
        pendingServerUrl = null
        signupServerUrl = null
        loginNotice = null
    }

    /** The stored token may have been renewed: on resume by [SessionRenewalWorker] since, or just now by the app. */
    fun onTokenRenewed() {
        credentialsVersion++
    }

    /**
     * The stored token was replaced: by one an embedded page handed back (a password change, say), or by a new
     * sign-in to confirm who is there ([confirmNatively]).
     */
    fun onTokenReplaced(isAdmin: Boolean) {
        credentialsVersion++
        this.isAdmin = isAdmin
    }

    fun openSignup(serverUrl: String) {
        signupServerUrl = serverUrl
        pendingServerUrl = serverUrl
        loginNotice = null
        currentScreen = AppScreen.Signup
    }

    /** Back to the login screen, which keeps showing the server the signup was for. */
    fun closeSignup() {
        currentScreen = AppScreen.Login
    }

    fun logout(notice: String? = null) {
        CredentialsManager.clearCredentials(context)
        AddWhenStore.clear(context)
        loginNotice = notice
        currentTab = MainTab.Home
        moreDestination = null
        hiddenPages = emptyList()
        pinnedPages = emptyList()
        isAdmin = null
        currentScreen = AppScreen.Login
    }

    fun changeServerUrl(newUrl: String) {
        pendingServerUrl = newUrl
        logout()
    }

    fun selectTab(tab: MainTab) {
        // Tapping a tab returns it to its root: More always shows its hub (also
        // when More is already current on a sub-page), and tapping the current
        // tab again counts a reselection so embedded tabs reload their root page.
        // Otherwise those would be unreachable except by the back gesture.
        if (tab == MainTab.More) moreDestination = null
        if (tab == currentTab) tabReselections++
        currentTab = tab
    }

    fun openMoreDestination(destination: MoreDestination) {
        moreDestination = destination
    }

    /** Follow a deep link that arrived while the app was already running. */
    fun open(link: DeepLink) {
        // Not selectTab: a link to the tab already showing must not count as a
        // reselection, which would reload it and drop e.g. an unsaved article draft.
        if (link.tab == MainTab.More) moreDestination = null
        currentTab = link.tab
        link.morePath?.let {
            moreDestination = MoreDestination.Web(it)
            morePageLinks++
        }
    }

    fun closeMoreDestination() {
        moreDestination = null
    }

    fun toggleMenuSection(id: String) {
        openMenuSections = if (id in openMenuSections) openMenuSections - id else openMenuSections + id
        MenuSectionsStore.save(context, openMenuSections)
    }

    /** A null [count] (the server could not say) leaves the badge as it is. */
    fun setUnreadNotificationCount(count: Int?) {
        if (count != null) unreadNotifications = count
    }

    /**
     * Null [settings] (the server could not say) keep the last known values, and so does an `is_admin`
     * the server left out.
     */
    fun setMenuSettingsFrom(settings: MenuSettings?) {
        if (settings == null) return
        hiddenPages = settings.hiddenPages
        pinnedPages = settings.pinnedPages
        settings.isAdmin?.let { isAdmin = it }
    }

    suspend fun refreshMenuSettings(httpClient: HttpClient) {
        val creds = credentials ?: return
        setMenuSettingsFrom(fetchMenuSettings(httpClient, creds.apiUrl, creds.authToken))
    }

    suspend fun refreshUnreadNotifications(httpClient: HttpClient) {
        val creds = credentials ?: return
        setUnreadNotificationCount(fetchUnreadNotificationCount(httpClient, creds.apiUrl, creds.authToken))
    }
}

fun savedNavigation(tab: MainTab, more: MoreDestination?): List<String> = listOf(tab.name, more?.toSaved() ?: "")

/** The inverse of [savedNavigation]; a tab this version does not know gives Home. */
fun restoredNavigation(saved: List<String>): Pair<MainTab, MoreDestination?> {
    val tab = MainTab.entries.firstOrNull { it.name == saved.getOrNull(0) } ?: MainTab.Home
    val more = saved.getOrNull(1)?.takeIf { tab == MainTab.More }?.let(::moreDestinationFromSaved)
    return tab to more
}

/**
 * Signed out, the saved place is dropped, so a later login does not land on it. Only a shared recipe is
 * kept: it still waits for that login.
 */
fun navigationToRestore(saved: List<String>, signedIn: Boolean): Pair<MainTab, MoreDestination?> {
    val place = restoredNavigation(saved)
    val isShare = (place.second as? MoreDestination.Web)?.path?.startsWith(SHARED_RECIPE_PATH) == true
    return if (signedIn || isShare) place else MainTab.Home to null
}

private fun newAppState(context: Context, tab: MainTab, more: MoreDestination?): AppState =
    AppState(
        context = context,
        initialScreen = if (CredentialsManager.hasCredentials(context)) AppScreen.Main else AppScreen.Login,
        initialTab = tab,
        initialMoreDestination = more
    )

private fun appStateSaver(context: Context): Saver<AppState, Any> =
    listSaver(
        save = { savedNavigation(it.currentTab, it.moreDestination) },
        restore = { saved ->
            val (tab, more) = navigationToRestore(saved, signedIn = CredentialsManager.hasCredentials(context))
            newAppState(context, tab, more)
        }
    )

/** The initial tab and More path are for a fresh start only: a restored place wins over them. */
@Composable
fun rememberAppState(initialTab: MainTab? = null, initialMorePath: String? = null): AppState {
    val context = LocalContext.current
    return rememberSaveable(saver = appStateSaver(context)) {
        newAppState(context, initialTab ?: MainTab.Home, initialMorePath?.let { MoreDestination.Web(it) })
    }
}
