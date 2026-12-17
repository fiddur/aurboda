package net.aurboda.ui.screens

import android.util.Log
import androidx.activity.compose.BackHandler
import androidx.compose.foundation.layout.Column
import androidx.compose.foundation.layout.fillMaxSize
import androidx.compose.foundation.layout.padding
import androidx.compose.material3.MaterialTheme
import androidx.compose.material3.Text
import androidx.compose.material3.TextButton
import androidx.compose.runtime.Composable
import androidx.compose.runtime.CompositionLocalProvider
import androidx.compose.runtime.getValue
import androidx.compose.runtime.mutableStateOf
import androidx.compose.runtime.remember
import androidx.compose.runtime.rememberCoroutineScope
import androidx.compose.runtime.rememberUpdatedState
import androidx.compose.runtime.setValue
import androidx.compose.ui.Modifier
import androidx.compose.ui.unit.dp
import kotlinx.coroutines.launch
import net.aurboda.AuthApi
import net.aurboda.HandbackDecision
import net.aurboda.verifyHandedBackToken

private const val TAG = "SignupScreen"

/**
 * Signs up on [serverUrl] with the web signup page, embedded logged out; the page hands the new
 * account's token back ([LocalAuthHandback]), and once the server has confirmed it, [onSignedUp].
 */
@Suppress("ASSIGNED_VALUE_IS_NEVER_READ") // Compose state vars trigger false "assigned but never read" warnings
@Composable
fun SignupScreen(
    serverUrl: String,
    onBack: () -> Unit,
    onSignedUp: (username: String, token: String) -> Unit,
    authApi: AuthApi = remember { AuthApi.create() },
    modifier: Modifier = Modifier,
) {
    val scope = rememberCoroutineScope()
    val signedUp by rememberUpdatedState(onSignedUp)
    var rejected by remember { mutableStateOf(false) }
    val handback: (String) -> Unit = remember(serverUrl, authApi) {
        { token ->
            scope.launch {
                when (val decision = verifyHandedBackToken(authApi, serverUrl, token, signedInAs = null)) {
                    is HandbackDecision.Accept -> signedUp(decision.username, token)
                    is HandbackDecision.Reject -> {
                        Log.w(TAG, "Handed-back token refused: ${decision.reason}")
                        rejected = true
                    }
                }
            }
        }
    }

    // Composed before the page, so the page's own back (through its history) is tried first.
    BackHandler { onBack() }

    Column(modifier = modifier.fillMaxSize()) {
        TextButton(onClick = onBack, modifier = Modifier.padding(horizontal = 8.dp)) {
            Text("Back to sign in")
        }
        if (rejected) {
            Text(
                "The new account could not be signed in here. Go back and sign in with it.",
                color = MaterialTheme.colorScheme.error,
                modifier = Modifier.padding(horizontal = 16.dp, vertical = 8.dp),
            )
        }
        CompositionLocalProvider(LocalAuthHandback provides handback) {
            EmbeddedWebScreen(
                url = embeddedPageUrl(serverUrl, "/signup"),
                baseUrl = serverUrl,
                username = null,
                authToken = null,
                modifier = Modifier.weight(1f),
            )
        }
    }
}
