package net.aurboda.ui.screens

import androidx.compose.material.icons.Icons
import androidx.compose.material.icons.automirrored.filled.List
import androidx.compose.material.icons.filled.Add
import androidx.compose.material.icons.filled.Home
import androidx.compose.material.icons.filled.Menu
import androidx.compose.material.icons.filled.Refresh
import androidx.compose.material3.Badge
import androidx.compose.material3.BadgedBox
import androidx.compose.material3.Icon
import androidx.compose.material3.MaterialTheme
import androidx.compose.material3.NavigationBar
import androidx.compose.material3.NavigationBarItem
import androidx.compose.material3.Text
import androidx.compose.runtime.Composable
import androidx.compose.ui.Modifier
import androidx.compose.ui.graphics.vector.ImageVector
import androidx.compose.ui.semantics.clearAndSetSemantics
import androidx.compose.ui.text.style.TextOverflow
import net.aurboda.MainTab
import net.aurboda.MoreDestination
import net.aurboda.api.menu.appTabLinks
import net.aurboda.api.menu.maxAppTabs
import net.aurboda.api.menu.notificationsLink
import net.aurboda.badgeText

/** [icon] is the menu's emoji, shown where [materialIcon] has none for the tab. */
data class BottomNavItem(val tab: MainTab, val label: String, val icon: String? = null)

internal val NOTIFICATIONS_DESTINATION = MoreDestination.Web(notificationsLink.href)

/** What the menu link [href] opens in the app; null for an `app:` screen this version does not have. */
fun destinationForHref(href: String): MoreDestination? =
    when {
        href == "/add" -> MoreDestination.Add
        href == "app:sync" -> MoreDestination.Sync
        href == "app:live" -> MoreDestination.Live
        href == "app:account" -> MoreDestination.Account
        href.startsWith("/") -> MoreDestination.Web(href)
        else -> null
    }

/**
 * Home, the places of [appTabs] (`app_tabs`) that show, and More. A page in [hiddenPages], an admin-only page
 * unless [isAdmin], and an entry this version does not know are left out.
 */
fun bottomBarItems(
    appTabs: List<String>,
    hiddenPages: Collection<String>,
    isAdmin: Boolean,
): List<BottomNavItem> {
    val places = appTabs.distinct().mapNotNull { href ->
        val link = appTabLinks.firstOrNull { it.href == href }
        val destination = destinationForHref(href)
        if (link == null || destination == null || isPageHidden(href, hiddenPages) || (link.adminOnly && !isAdmin)) {
            null
        } else {
            BottomNavItem(MainTab.Place(destination), link.label, link.icon)
        }
    }
    return buildList {
        add(BottomNavItem(MainTab.Home, "Home"))
        addAll(places.take(maxAppTabs))
        add(BottomNavItem(MainTab.More, "More"))
    }
}

/** The places between Home and More. */
fun List<BottomNavItem>.places(): List<MoreDestination> = mapNotNull { (it.tab as? MainTab.Place)?.destination }

/** The item to mark for [currentTab]: More for a place that is no longer on the bar, since it is under More now. */
fun selectedTab(items: List<BottomNavItem>, currentTab: MainTab): MainTab =
    if (items.any { it.tab == currentTab }) currentTab else MainTab.More

/** The item that carries the unread notifications: Notifications where it is on the bar, else More. */
fun unreadBadgeTab(items: List<BottomNavItem>): MainTab =
    if (NOTIFICATIONS_DESTINATION in items.places()) MainTab.Place(NOTIFICATIONS_DESTINATION) else MainTab.More

private fun materialIcon(tab: MainTab): ImageVector? =
    when (tab) {
        MainTab.Home -> Icons.Default.Home
        MainTab.More -> Icons.Default.Menu
        MainTab.Place(MoreDestination.Add) -> Icons.Default.Add
        MainTab.Place(MoreDestination.Web("/feed")) -> Icons.AutoMirrored.Filled.List
        MainTab.Place(MoreDestination.Sync) -> Icons.Default.Refresh
        else -> null
    }

@Composable
fun BottomBar(
    items: List<BottomNavItem>,
    currentTab: MainTab,
    onTabSelected: (MainTab) -> Unit,
    unreadNotifications: Int,
) {
    val selected = selectedTab(items, currentTab)
    val badged = unreadBadgeTab(items)
    NavigationBar {
        items.forEach { item ->
            NavigationBarItem(
                selected = item.tab == selected,
                onClick = { onTabSelected(item.tab) },
                icon = {
                    if (item.tab == badged && unreadNotifications > 0) {
                        BadgedBox(badge = { Badge { Text(badgeText(unreadNotifications)) } }) { TabIcon(item) }
                    } else {
                        TabIcon(item)
                    }
                },
                label = { Text(item.label, maxLines = 1, overflow = TextOverflow.Ellipsis) },
            )
        }
    }
}

@Composable
private fun TabIcon(item: BottomNavItem) {
    val icon = materialIcon(item.tab)
    if (icon != null) {
        Icon(icon, contentDescription = item.label)
    } else {
        Text(
            text = item.icon.orEmpty(),
            style = MaterialTheme.typography.titleMedium,
            modifier = Modifier.clearAndSetSemantics {},
        )
    }
}
