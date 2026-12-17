package net.aurboda.ui.screens

import androidx.compose.foundation.layout.Column
import androidx.compose.foundation.layout.Spacer
import androidx.compose.foundation.layout.fillMaxWidth
import androidx.compose.foundation.layout.height
import androidx.compose.foundation.layout.size
import androidx.compose.material3.Button
import androidx.compose.material3.CircularProgressIndicator
import androidx.compose.material3.MaterialTheme
import androidx.compose.material3.OutlinedTextField
import androidx.compose.material3.Text
import androidx.compose.material3.TextButton
import androidx.compose.runtime.Composable
import androidx.compose.runtime.LaunchedEffect
import androidx.compose.runtime.getValue
import androidx.compose.runtime.mutableStateOf
import androidx.compose.runtime.remember
import androidx.compose.runtime.rememberCoroutineScope
import androidx.compose.runtime.setValue
import androidx.compose.ui.Alignment
import androidx.compose.ui.Modifier
import androidx.compose.ui.unit.dp
import kotlinx.coroutines.launch
import net.aurboda.AuthApi
import net.aurboda.OidcExchangeResult
import net.aurboda.api.models.OidcSignupInfoResponse

/** A provider signup waiting for its username: the server, the one-time signup code and the verifier of its start. */
data class OidcSignupState(
  val serverUrl: String,
  val code: String,
  val verifier: String,
)

internal const val OIDC_SIGNUP_EXPIRED_MESSAGE = "This sign-up has expired. Start again."

private sealed class SignupInfoLoad {
  data object Loading : SignupInfoLoad()

  data object Failed : SignupInfoLoad()

  data class Loaded(val info: OidcSignupInfoResponse) : SignupInfoLoad()
}

/**
 * The username step of a signup through a provider, as the web's /signup/oidc page has it: what
 * the provider said, a username (suggested from the email) and an optional display name. A refused
 * username keeps the step open, since the server keeps the code for another try.
 */
@Suppress("ASSIGNED_VALUE_IS_NEVER_READ") // Compose state vars trigger false "assigned but never read" warnings
@Composable
fun OidcSignupStep(
  state: OidcSignupState,
  authApi: AuthApi,
  onSignedUp: (username: String, token: String) -> Unit,
  onCancel: () -> Unit,
) {
  val scope = rememberCoroutineScope()
  var load by remember(state) { mutableStateOf<SignupInfoLoad>(SignupInfoLoad.Loading) }
  var username by remember(state) { mutableStateOf("") }
  var displayName by remember(state) { mutableStateOf("") }
  var saving by remember(state) { mutableStateOf(false) }
  var error by remember(state) { mutableStateOf<String?>(null) }

  LaunchedEffect(state) {
    val info = authApi.oidcSignupInfo(state.serverUrl, state.code)
    if (info == null || !info.success) {
      load = SignupInfoLoad.Failed
    } else {
      username = info.suggestedUsername.orEmpty()
      displayName = info.displayName.orEmpty()
      load = SignupInfoLoad.Loaded(info)
    }
  }

  Column(modifier = Modifier.fillMaxWidth(), horizontalAlignment = Alignment.CenterHorizontally) {
    when (val current = load) {
      SignupInfoLoad.Loading -> CircularProgressIndicator(modifier = Modifier.size(32.dp))
      SignupInfoLoad.Failed -> {
        Text(OIDC_SIGNUP_EXPIRED_MESSAGE, color = MaterialTheme.colorScheme.error)
        Spacer(modifier = Modifier.height(16.dp))
        Button(onClick = onCancel, modifier = Modifier.fillMaxWidth()) { Text("Back") }
      }
      is SignupInfoLoad.Loaded -> {
        val provider = current.info.providerDisplayName ?: "the provider"
        val email = current.info.email
        Text(
          if (email.isNullOrEmpty()) "Signing up with $provider" else "Signing up with $provider as $email",
          style = MaterialTheme.typography.bodyLarge,
        )
        Spacer(modifier = Modifier.height(16.dp))
        OutlinedTextField(
          value = username,
          onValueChange = { username = it },
          label = { Text("Username") },
          supportingText = {
            Text("3-31 characters, start with a letter, lowercase letters, numbers, and underscores only")
          },
          modifier = Modifier.fillMaxWidth(),
          singleLine = true,
          enabled = !saving,
        )
        Spacer(modifier = Modifier.height(8.dp))
        OutlinedTextField(
          value = displayName,
          onValueChange = { displayName = it },
          label = { Text("Display name (optional)") },
          modifier = Modifier.fillMaxWidth(),
          singleLine = true,
          enabled = !saving,
        )
        error?.let {
          Spacer(modifier = Modifier.height(8.dp))
          Text(it, color = MaterialTheme.colorScheme.error, style = MaterialTheme.typography.bodySmall)
        }
        Spacer(modifier = Modifier.height(16.dp))
        Button(
          onClick = {
            scope.launch {
              saving = true
              error = null
              val result =
                authApi.oidcSignup(
                  state.serverUrl,
                  state.code,
                  state.verifier,
                  username.trim(),
                  displayName.trim().ifBlank { null },
                )
              when (result) {
                is OidcExchangeResult.Success -> onSignedUp(result.username, result.token)
                is OidcExchangeResult.Error -> error = result.message
              }
              saving = false
            }
          },
          modifier = Modifier.fillMaxWidth(),
          enabled = !saving && username.isNotBlank(),
        ) {
          if (saving) {
            CircularProgressIndicator(modifier = Modifier.size(20.dp), strokeWidth = 2.dp)
          } else {
            Text("Create account")
          }
        }
        TextButton(onClick = onCancel, enabled = !saving) { Text("Cancel") }
      }
    }
  }
}
