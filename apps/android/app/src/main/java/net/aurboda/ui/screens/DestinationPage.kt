package net.aurboda.ui.screens

import androidx.compose.runtime.Composable
import androidx.compose.ui.Modifier
import net.aurboda.CredentialsManager
import net.aurboda.HealthConnectScreen
import net.aurboda.MoreDestination

/**
 * The screen of a [MoreDestination], the same on a tab of the bottom bar and inside More. A web page loads its
 * URL only when built, so the caller keys it on what should load it anew.
 */
@Composable
fun DestinationPage(
    destination: MoreDestination,
    credentials: CredentialsManager.Credentials,
    isAdmin: Boolean?,
    onOpenWebPage: (String) -> Unit,
    onServerUrlChange: (String) -> Unit,
    onLogout: () -> Unit,
    modifier: Modifier = Modifier,
) {
    when (destination) {
        is MoreDestination.Web ->
            EmbeddedWebScreen(
                url = embeddedPageUrl(credentials.serverUrl, destination.path),
                baseUrl = credentials.serverUrl,
                username = credentials.username,
                authToken = credentials.authToken,
                isAdmin = isAdmin,
                modifier = modifier,
            )

        MoreDestination.Add ->
            AddDataScreen(
                credentials = credentials,
                modifier = modifier,
                onOpenWebPage = onOpenWebPage,
            )

        MoreDestination.Sync ->
            HealthConnectScreen(
                account = credentials.account,
                apiUrl = credentials.apiUrl,
                username = credentials.username,
                authToken = credentials.authToken,
                modifier = modifier,
            )

        MoreDestination.Live -> LiveScreen(account = credentials.account, modifier = modifier)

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
