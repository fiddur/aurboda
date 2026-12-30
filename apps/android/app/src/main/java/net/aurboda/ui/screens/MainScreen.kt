package net.aurboda.ui.screens

import androidx.compose.foundation.layout.padding
import androidx.compose.material3.Scaffold
import androidx.compose.runtime.Composable
import androidx.compose.ui.Modifier
import net.aurboda.MainTab
import net.aurboda.MoreDestination

@Composable
fun MainScreen(
    items: List<BottomNavItem>,
    currentTab: MainTab,
    onTabSelected: (MainTab) -> Unit,
    homeContent: @Composable (Modifier) -> Unit,
    placeContent: @Composable (MoreDestination, Modifier) -> Unit,
    moreContent: @Composable (Modifier) -> Unit,
    unreadNotifications: Int = 0,
) {
    Scaffold(
        bottomBar = {
            BottomBar(
                items = items,
                currentTab = currentTab,
                onTabSelected = onTabSelected,
                unreadNotifications = unreadNotifications,
            )
        }
    ) { innerPadding ->
        when (currentTab) {
            MainTab.Home -> homeContent(Modifier.padding(innerPadding))
            MainTab.More -> moreContent(Modifier.padding(innerPadding))
            is MainTab.Place -> placeContent(currentTab.destination, Modifier.padding(innerPadding))
        }
    }
}
