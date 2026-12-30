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
import net.aurboda.api.menu.defaultAppTabs
import net.aurboda.ui.screens.BottomNavItem
import net.aurboda.ui.screens.bottomBarItems

enum class AppScreen {
    Login,
    Signup,
    Main
}

sealed interface MainTab {
    data object More : MainTab

    /** A place the user chose for the bottom bar (`app_tabs`). */
    data class Place(val destination: MoreDestination) : MainTab
}

/** The tab the app opens on: the first on the bottom bar. */
fun startTab(menu: MenuSettings?): MainTab =
    bottomBarItems(
        appTabs = menu?.appTabs ?: defaultAppTabs,
        hiddenPages = menu?.hiddenPages ?: emptyList(),
        isAdmin = menu?.isAdmin == true,
    ).first().tab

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
    val tab: MainTab =
        when (openTab) {
            MainActivity.TAB_ADD -> MainTab.Place(MoreDestination.Add)
            MainActivity.TAB_FEED -> MainTab.Place(MoreDestination.Web("/feed"))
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

/**
 * [menu] is what the menus start with, before the server has answered: the settings kept on the device.
 * Without an [initialTab] the app opens on its [startTab].
 */
class AppState(
    private val context: Context,
    initialScreen: AppScreen,
    initialTab: MainTab? = null,
    initialMoreDestination: MoreDestination? = null,
    menu: MenuSettings? = null,
    private val storedCredentials: () -> CredentialsManager.Credentials? = { CredentialsManager.getCredentials(context) }
) {
    var currentScreen by mutableStateOf(initialScreen)
        private set

    var currentTab by mutableStateOf(initialTab ?: startTab(menu))
        private set

    /** The app opened on the usual first tab, not knowing the user's, and no other has been asked for since. */
    private var isStartTabGuessed = initialTab == null && menu == null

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

    /** Unread in-app notifications, shown as a badge on More, or on Notifications when that is a tab, and on its row. */
    var unreadNotifications by mutableIntStateOf(0)
        private set

    /** Menu paths the user hid from the menus (`hidden_pages`): the last list known, empty until there is one. */
    var hiddenPages by mutableStateOf(menu?.hiddenPages ?: emptyList())
        private set

    /** Menu paths the user pinned to the top of the menus (`pinned_pages`), in order; kept as [hiddenPages] is. */
    var pinnedPages by mutableStateOf(menu?.pinnedPages ?: emptyList())
        private set

    /** What the user put on the bottom bar (`app_tabs`), in order: the last list known, the usual tabs until then. */
    var appTabs by mutableStateOf(menu?.appTabs ?: defaultAppTabs)
        private set

    /** Whether the server says the user is an admin (`is_admin`); null until it has answered once. */
    var isAdmin by mutableStateOf(menu?.isAdmin)
        private set

    private val menuAnswers = NewestAnswer()

    val bottomBar: List<BottomNavItem>
        get() = bottomBarItems(appTabs, hiddenPages, isAdmin == true)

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
        get() = credentialsVersion.let { storedCredentials() }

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
        MenuSettingsStore.clear(context)
        loginNotice = notice
        currentTab = startTab(null)
        isStartTabGuessed = true
        moreDestination = null
        hiddenPages = emptyList()
        pinnedPages = emptyList()
        appTabs = defaultAppTabs
        isAdmin = null
        unreadNotifications = 0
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
        isStartTabGuessed = false
        currentTab = tab
    }

    fun openMoreDestination(destination: MoreDestination) {
        moreDestination = destination
    }

    /** Follow a deep link. One to a place that is not on the bottom bar opens it inside More. */
    fun open(link: DeepLink) {
        isStartTabGuessed = false
        val place = link.tab as? MainTab.Place
        if (place != null && bottomBar.none { it.tab == place }) {
            // Not a page link either, for the same reason as below: the page may be showing already.
            moreDestination = place.destination
            currentTab = MainTab.More
            return
        }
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
     * the server left out. The first ones after a sign-in also say which tab the app opens on.
     */
    fun setMenuSettingsFrom(settings: MenuSettings?) {
        if (settings == null) return
        hiddenPages = settings.hiddenPages
        pinnedPages = settings.pinnedPages
        appTabs = settings.appTabs
        settings.isAdmin?.let { isAdmin = it }
        if (isStartTabGuessed) currentTab = bottomBar.first().tab
        isStartTabGuessed = false
    }

    suspend fun refreshMenuSettings(httpClient: HttpClient) {
        val creds = credentials ?: return
        val asked = menuAnswers.ask()
        val settings = fetchMenuSettings(httpClient, creds.apiUrl, creds.authToken)
        val now = credentials
        if (now == null || now.serverUrl != creds.serverUrl || now.username != creds.username) return
        if (settings == null) {
            // The next answer may be far off, and the page it would leave may hold something unsaved by then.
            isStartTabGuessed = false
            return
        }
        if (!menuAnswers.take(asked)) return
        setMenuSettingsFrom(settings)
        MenuSettingsStore.save(context, creds, settings.copy(isAdmin = isAdmin))
    }

    suspend fun refreshUnreadNotifications(httpClient: HttpClient) {
        val creds = credentials ?: return
        val count = fetchUnreadNotificationCount(httpClient, creds.apiUrl, creds.authToken)
        if (creds.isSameAccount(credentials)) setUnreadNotificationCount(count)
    }
}

private const val SAVED_MORE = "More"
private const val SAVED_PLACE_PREFIX = "place:"

private fun MainTab.toSaved(): String =
    when (this) {
        MainTab.More -> SAVED_MORE
        is MainTab.Place -> SAVED_PLACE_PREFIX + destination.toSaved()
    }

private fun mainTabFromSaved(saved: String): MainTab? =
    when {
        saved == SAVED_MORE -> MainTab.More
        saved.startsWith(SAVED_PLACE_PREFIX) ->
            moreDestinationFromSaved(saved.removePrefix(SAVED_PLACE_PREFIX))?.let { MainTab.Place(it) }
        else -> null
    }

fun savedNavigation(tab: MainTab, more: MoreDestination?): List<String> = listOf(tab.toSaved(), more?.toSaved() ?: "")

/** The inverse of [savedNavigation]; no tab for one this version does not know. */
fun restoredNavigation(saved: List<String>): Pair<MainTab?, MoreDestination?> {
    val tab = saved.getOrNull(0)?.let(::mainTabFromSaved)
    val more = saved.getOrNull(1)?.takeIf { tab == MainTab.More }?.let(::moreDestinationFromSaved)
    return tab to more
}

/**
 * Signed out, the saved place is dropped, so a later login does not land on it. Only a shared recipe is
 * kept: it still waits for that login.
 */
fun navigationToRestore(saved: List<String>, signedIn: Boolean): Pair<MainTab?, MoreDestination?> {
    val place = restoredNavigation(saved)
    val isShare = (place.second as? MoreDestination.Web)?.path?.startsWith(SHARED_RECIPE_PATH) == true
    return if (signedIn || isShare) place else null to null
}

private fun newAppState(context: Context, tab: MainTab?, more: MoreDestination?): AppState {
    val credentials = CredentialsManager.getCredentials(context)
    return AppState(
        context = context,
        initialScreen = if (credentials != null) AppScreen.Main else AppScreen.Login,
        initialTab = tab,
        initialMoreDestination = more,
        menu = MenuSettingsStore.load(context, credentials)
    )
}

private fun appStateSaver(context: Context): Saver<AppState, Any> =
    listSaver(
        save = { savedNavigation(it.currentTab, it.moreDestination) },
        restore = { saved ->
            val (tab, more) = navigationToRestore(saved, signedIn = CredentialsManager.hasCredentials(context))
            newAppState(context, tab, more)
        }
    )

/** [initialLink] is for a fresh start only: a restored place wins over it. */
@Composable
fun rememberAppState(initialLink: DeepLink? = null): AppState {
    val context = LocalContext.current
    return rememberSaveable(saver = appStateSaver(context)) {
        newAppState(context, null, null).also { state -> initialLink?.let { state.open(it) } }
    }
}
