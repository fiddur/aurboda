package net.aurboda.ui.screens

import androidx.activity.compose.BackHandler
import androidx.compose.foundation.background
import androidx.compose.foundation.clickable
import androidx.compose.foundation.layout.Column
import androidx.compose.foundation.layout.Row
import androidx.compose.foundation.layout.fillMaxSize
import androidx.compose.foundation.layout.fillMaxWidth
import androidx.compose.foundation.layout.padding
import androidx.compose.foundation.layout.width
import androidx.compose.foundation.rememberScrollState
import androidx.compose.foundation.verticalScroll
import androidx.compose.material.icons.Icons
import androidx.compose.material.icons.filled.KeyboardArrowDown
import androidx.compose.material.icons.filled.KeyboardArrowUp
import androidx.compose.material3.Badge
import androidx.compose.material3.HorizontalDivider
import androidx.compose.material3.Icon
import androidx.compose.material3.MaterialTheme
import androidx.compose.material3.Text
import androidx.compose.runtime.Composable
import androidx.compose.runtime.key
import androidx.compose.ui.Alignment
import androidx.compose.ui.Modifier
import androidx.compose.ui.graphics.Color
import androidx.compose.ui.semantics.clearAndSetSemantics
import androidx.compose.ui.semantics.semantics
import androidx.compose.ui.semantics.stateDescription
import androidx.compose.ui.unit.dp
import net.aurboda.BuildConfig
import net.aurboda.CredentialsManager
import net.aurboda.MainTab
import net.aurboda.MoreDestination
import net.aurboda.api.menu.NavLink
import net.aurboda.api.menu.appOnlyLinks
import net.aurboda.api.menu.customizeMenuLink
import net.aurboda.api.menu.helpLink
import net.aurboda.api.menu.menuAlwaysShown
import net.aurboda.api.menu.navSections
import net.aurboda.api.menu.navTopLinks
import net.aurboda.api.menu.notificationsLink
import net.aurboda.api.menu.settingsLink
import net.aurboda.badgeText

data class MoreItem(
    val label: String,
    val destination: MoreDestination,
    val icon: String? = null,
    val adminOnly: Boolean = false,
)

data class MoreSection(val id: String, val label: String, val icon: String, val items: List<MoreItem>)

/** [pinned] is the user's own block under [top], filled by [visibleMoreMenu]; its pages are in [sections] too. */
data class MoreMenu(
    val top: List<MoreItem>,
    val sections: List<MoreSection>,
    val bottom: List<MoreItem>,
    val pinned: List<MoreItem> = emptyList(),
)

/**
 * The URL an embedded page loads for a [MoreDestination.Web]: site paths are
 * resolved against [serverUrl], absolute URLs are taken as-is; both get the
 * `embed=1` flag that hides the web app's chrome. The Google Play build also adds
 * `store=play`, which hides prices and the Pay link (Play's payments policy). A
 * flag the URL already carries is not added again.
 */
fun embeddedPageUrl(serverUrl: String, path: String, channel: String = BuildConfig.CHANNEL): String {
    val absolute = path.startsWith("http://") || path.startsWith("https://")
    val page = if (absolute) path else "${serverUrl.trimEnd('/')}$path"
    val hashAt = page.indexOf('#')
    val base = if (hashAt >= 0) page.substring(0, hashAt) else page
    val fragment = if (hashAt >= 0) page.substring(hashAt) else ""
    val present = base.substringAfter('?', "").split('&')
    val flags = listOfNotNull("embed=1", "store=play".takeIf { channel == "play" }).filter { it !in present }
    if (flags.isEmpty()) return page
    val separator = if (base.contains('?')) '&' else '?'
    return "$base$separator${flags.joinToString("&")}$fragment"
}

private fun NavLink.toMoreItem(): MoreItem = MoreItem(label, MoreDestination.Web(href), icon, adminOnly)

private val NOTIFICATIONS_DESTINATION = MoreDestination.Web(notificationsLink.href)

/**
 * The "More" hub contents: everything not on the bottom bar. The sections are the
 * web menu's, from the shared definition (`packages/api-spec/src/menu.ts`, generated
 * as `net.aurboda.api.menu`), admin-only pages included ([visibleMoreMenu] drops them
 * for non-admins); around them sit the app's own entries. Web entries open the page
 * embedded; Live and Account stay native.
 */
val moreMenu: MoreMenu = MoreMenu(
    top = listOf(notificationsLink.toMoreItem()),
    sections = navSections.map { section ->
        MoreSection(
            id = section.id,
            label = section.label,
            icon = section.icon,
            items = section.links.map { it.toMoreItem() },
        )
    },
    bottom = listOf(helpLink.toMoreItem(), settingsLink.toMoreItem()) +
        appOnlyLinks.map { it.toMoreItem() } +
        listOf(
            MoreItem("Live sensors", MoreDestination.Live, "📡"),
            MoreItem("Account & server", MoreDestination.Account, "👤"),
        ),
)

fun isPageHidden(path: String, hiddenPages: Collection<String>): Boolean =
    path !in menuAlwaysShown && !path.startsWith("/admin/") && path in hiddenPages

private fun List<MoreItem>.visible(hiddenPages: Collection<String>, isAdmin: Boolean): List<MoreItem> =
    filterNot { item ->
        val destination = item.destination
        (item.adminOnly && !isAdmin) ||
            (destination is MoreDestination.Web && isPageHidden(destination.path, hiddenPages))
    }

/**
 * [menu] without the web pages in [hiddenPages], without the admin-only pages unless [isAdmin], and
 * without sections left empty; native screens always stay. The [pinnedPages] that are left in a section
 * show pinned too, in that order.
 */
fun visibleMoreMenu(
    menu: MoreMenu,
    hiddenPages: Collection<String>,
    isAdmin: Boolean = false,
    pinnedPages: List<String> = emptyList(),
): MoreMenu {
    val sections = menu.sections
        .map { it.copy(items = it.items.visible(hiddenPages, isAdmin)) }
        .filter { it.items.isNotEmpty() }
    val pages = sections.flatMap { it.items }
    return MoreMenu(
        top = menu.top.visible(hiddenPages, isAdmin),
        sections = sections,
        bottom = menu.bottom.visible(hiddenPages, isAdmin),
        pinned = pinnedPages.distinct().mapNotNull { path ->
            pages.firstOrNull { it.destination == MoreDestination.Web(path) }
        },
    )
}

/** What the hub lists between the pinned pages and the bottom entries. */
sealed interface MoreEntry {
    data class Section(val section: MoreSection) : MoreEntry

    data class Page(val item: MoreItem) : MoreEntry
}

/**
 * The sections of [menu], a [visibleMoreMenu]: one with a single page is that page's row, or nothing when
 * the page shows pinned.
 */
fun moreEntries(menu: MoreMenu): List<MoreEntry> = menu.sections.mapNotNull { section ->
    val only = section.items.singleOrNull()
    when {
        only == null -> MoreEntry.Section(section)
        menu.pinned.any { it.destination == only.destination } -> null
        else -> MoreEntry.Page(only)
    }
}

/** How many pages [hiddenPages] takes out of the menus: the number the web's Settings → Menu shows. */
fun hiddenMenuPageCount(hiddenPages: Collection<String>): Int =
    (navTopLinks + navSections.flatMap { it.links } + appOnlyLinks).count { isPageHidden(it.href, hiddenPages) }

fun customizeMenuLabel(hiddenPages: Collection<String>): String {
    val count = hiddenMenuPageCount(hiddenPages)
    return if (count > 0) "${customizeMenuLink.label} ($count hidden)" else customizeMenuLink.label
}

/**
 * The "More" tab: a hub listing every screen not on the bottom bar. Selecting an
 * entry pushes it in place (embedded web page, or the native Live / Account
 * screens); the system back gesture returns to the hub — after any embedded page
 * has exhausted its own WebView history (EmbeddedWebScreen owns that inner
 * BackHandler, which is composed after this one so it takes precedence).
 *
 * [destination] is hoisted into `AppState` so the bottom bar can pop back to the
 * hub when More is tapped while a sub-page is showing. [webPageLinks] is
 * `AppState.morePageLinks`: the [webPage] is keyed on it and the path, since it
 * loads its URL only when built, so a deep link rebuilds it (also for the page
 * already showing).
 */
@Composable
fun MoreScreen(
    credentials: CredentialsManager.Credentials,
    destination: MoreDestination?,
    onSelect: (MoreDestination) -> Unit,
    onBack: () -> Unit,
    onServerUrlChange: (String) -> Unit,
    onLogout: () -> Unit,
    modifier: Modifier = Modifier,
    onOpenWebPage: (String) -> Unit = {},
    onOpenTab: (MainTab) -> Unit = {},
    openSections: Set<String> = emptySet(),
    onToggleSection: (String) -> Unit = {},
    unreadNotifications: Int = 0,
    hiddenPages: List<String> = emptyList(),
    pinnedPages: List<String> = emptyList(),
    isAdmin: Boolean? = null,
    webPageLinks: Int = 0,
    webPage: @Composable (url: String, modifier: Modifier) -> Unit = { url, pageModifier ->
        EmbeddedWebScreen(
            url = url,
            baseUrl = credentials.serverUrl,
            username = credentials.username,
            authToken = credentials.authToken,
            isAdmin = isAdmin,
            modifier = pageModifier,
        )
    },
) {
    when (val dest = destination) {
        null ->
            MoreHub(
                onSelect = onSelect,
                onOpenTab = onOpenTab,
                openSections = openSections,
                onToggleSection = onToggleSection,
                unreadNotifications = unreadNotifications,
                hiddenPages = hiddenPages,
                pinnedPages = pinnedPages,
                isAdmin = isAdmin == true,
                modifier = modifier,
            )
        else -> {
            BackHandler { onBack() }
            when (dest) {
                is MoreDestination.Web ->
                    key(dest.path, webPageLinks) {
                        webPage(embeddedPageUrl(credentials.serverUrl, dest.path), modifier)
                    }

                MoreDestination.Live -> LiveScreen(modifier = modifier)

                MoreDestination.Account ->
                    AccountScreen(
                        username = credentials.username,
                        serverUrl = credentials.serverUrl,
                        onServerUrlChange = onServerUrlChange,
                        onLogout = onLogout,
                        onChooseNotificationKinds = { onOpenWebPage("/settings#notifications") },
                        modifier = modifier,
                    )
            }
        }
    }
}

@Composable
private fun MoreHub(
    onSelect: (MoreDestination) -> Unit,
    onOpenTab: (MainTab) -> Unit,
    openSections: Set<String>,
    onToggleSection: (String) -> Unit,
    unreadNotifications: Int,
    hiddenPages: List<String>,
    pinnedPages: List<String>,
    isAdmin: Boolean,
    modifier: Modifier = Modifier,
) {
    val menu = visibleMoreMenu(moreMenu, hiddenPages, isAdmin, pinnedPages)
    val openItem: (MoreItem) -> Unit = { item ->
        val destination = item.destination
        val tab = (destination as? MoreDestination.Web)?.let { mainTabForPath(it.path) }
        if (tab != null) onOpenTab(tab) else onSelect(destination)
    }
    val badge = { item: MoreItem ->
        if (item.destination == NOTIFICATIONS_DESTINATION && unreadNotifications > 0) unreadNotifications else 0
    }
    Column(
        modifier = modifier
            .fillMaxSize()
            .background(MaterialTheme.colorScheme.background)
            .verticalScroll(rememberScrollState()),
    ) {
        menu.top.forEach { item -> MoreRow(item.icon, item.label, badge(item)) { openItem(item) } }
        menu.pinned.forEach { item -> MoreRow(item.icon, item.label, badge(item)) { openItem(item) } }
        HorizontalDivider()
        moreEntries(menu).forEach { entry ->
            when (entry) {
                is MoreEntry.Page ->
                    MoreRow(entry.item.icon, entry.item.label, badge(entry.item)) { openItem(entry.item) }

                is MoreEntry.Section -> {
                    val section = entry.section
                    val isOpen = section.id in openSections
                    SectionRow(section, isOpen) { onToggleSection(section.id) }
                    if (isOpen) {
                        section.items.forEach { item -> MoreRow(null, item.label, badge(item)) { openItem(item) } }
                    }
                }
            }
        }
        MoreRow(customizeMenuLink.icon, customizeMenuLabel(hiddenPages), badgeCount = 0, quiet = true) {
            onSelect(MoreDestination.Web(customizeMenuLink.href))
        }
        HorizontalDivider()
        menu.bottom.forEach { item -> MoreRow(item.icon, item.label, badge(item)) { openItem(item) } }
    }
}

@Composable
private fun SectionRow(section: MoreSection, isOpen: Boolean, onToggle: () -> Unit) {
    Row(
        modifier = Modifier
            .fillMaxWidth()
            .clickable(onClick = onToggle)
            .semantics { stateDescription = if (isOpen) "Expanded" else "Collapsed" }
            .padding(horizontal = 16.dp, vertical = 14.dp),
        verticalAlignment = Alignment.CenterVertically,
    ) {
        IconSlot(section.icon)
        Text(
            text = section.label,
            style = MaterialTheme.typography.bodyLarge,
            modifier = Modifier.weight(1f),
        )
        Icon(
            if (isOpen) Icons.Filled.KeyboardArrowUp else Icons.Filled.KeyboardArrowDown,
            contentDescription = null,
        )
    }
}

@Composable
private fun IconSlot(icon: String?) {
    Text(
        text = icon ?: "",
        style = MaterialTheme.typography.bodyLarge,
        modifier = Modifier.width(40.dp).clearAndSetSemantics {},
    )
}

@Composable
private fun MoreRow(
    icon: String?,
    label: String,
    badgeCount: Int,
    quiet: Boolean = false,
    onClick: () -> Unit,
) {
    Row(
        modifier = Modifier
            .fillMaxWidth()
            .clickable(onClick = onClick)
            .padding(horizontal = 16.dp, vertical = 14.dp),
        verticalAlignment = Alignment.CenterVertically,
    ) {
        IconSlot(icon)
        Text(
            text = label,
            style = if (quiet) MaterialTheme.typography.bodyMedium else MaterialTheme.typography.bodyLarge,
            color = if (quiet) MaterialTheme.colorScheme.onSurfaceVariant else Color.Unspecified,
            modifier = Modifier.weight(1f),
        )
        if (badgeCount > 0) {
            Badge(modifier = Modifier.padding(end = 8.dp)) { Text(badgeText(badgeCount)) }
        }
    }
}
