package net.aurboda

import kotlinx.coroutines.currentCoroutineContext
import kotlinx.coroutines.ensureActive
import kotlinx.coroutines.isActive
import net.aurboda.ui.screens.NativeConfirmRequest

internal const val CONFIRM_ACCOUNT_CHANGED_MESSAGE = "The app is no longer signed in to that account."

internal const val CONFIRM_NOT_KEPT_MESSAGE = "The sign-in could not be checked with the server. Try again."

internal const val CONFIRM_OTHER_ACCOUNT_MESSAGE = "That belongs to another account."

sealed class NativeConfirmResult {
  /** The user signed in again as [username], and the app now holds [token]. */
  data class Confirmed(val username: String, val token: String) : NativeConfirmResult()

  /**
   * [code] is one of `cancelled`, `other_account`, `not_linked`, `unsupported`, `no_answer`, `replaced` or `failed`;
   * [username] is the account signed in to when that is the wrong one (`other_account`).
   */
  data class Failed(val code: String, val message: String, val username: String? = null) : NativeConfirmResult()
}

private sealed class SignIn {
  data class Done(val username: String, val token: String) : SignIn()

  data class Failed(val code: String, val message: String) : SignIn()
}

/**
 * Signs the user in again for an embedded page that asks to confirm who is there. The new session is
 * kept, through the same check as a token a page hands back ([takeHandedBackToken]), only when it is for
 * the account and the server the app was signed in to when the page asked, and still is. The answer
 * comes after it is kept, so a page that has it goes on with a session the app has too.
 *
 * @param passkeyLogin the passkey login of the login screen, for a server
 * @param openInBrowser opens the provider's page; false when there is no browser
 * @param store keeps the token it is given in place of the one in the credentials
 */
suspend fun confirmNatively(
  request: NativeConfirmRequest,
  authApi: AuthApi,
  credentials: () -> CredentialsManager.Credentials?,
  passkeyLogin: suspend (serverUrl: String) -> PasskeyLoginResult,
  openInBrowser: (url: String) -> Boolean,
  store: (CredentialsManager.Credentials, HandbackDecision.Accept, token: String) -> Unit,
): NativeConfirmResult {
  val asked = credentials() ?: return NativeConfirmResult.Failed("failed", CONFIRM_ACCOUNT_CHANGED_MESSAGE)
  val context = currentCoroutineContext()
  val signedIn = {
    credentials()?.takeIf { context.isActive && it.serverUrl == asked.serverUrl && it.username == asked.username }
  }
  val signIn =
    when (request) {
      is NativeConfirmRequest.Passkey -> passkeySignIn(passkeyLogin(asked.serverUrl))
      is NativeConfirmRequest.Provider ->
        providerSignIn(authApi, asked.serverUrl, request, openInBrowser, stillAsked = { signedIn() != null })
    }
  context.ensureActive()
  return when (signIn) {
    is SignIn.Failed -> NativeConfirmResult.Failed(signIn.code, signIn.message)
    is SignIn.Done ->
      if (signIn.username != asked.username) {
        NativeConfirmResult.Failed("other_account", CONFIRM_OTHER_ACCOUNT_MESSAGE, signIn.username)
      } else {
        keep(authApi, signIn, signedIn, store).also { context.ensureActive() }
      }
  }
}

private fun passkeySignIn(result: PasskeyLoginResult): SignIn =
  when (result) {
    is PasskeyLoginResult.Success -> SignIn.Done(result.username, result.token)
    is PasskeyLoginResult.Error -> SignIn.Failed(result.code, result.message)
  }

private suspend fun providerSignIn(
  authApi: AuthApi,
  serverUrl: String,
  request: NativeConfirmRequest.Provider,
  openInBrowser: (url: String) -> Boolean,
  stillAsked: () -> Boolean,
): SignIn {
  val started =
    when (val result = authApi.oidcStart(serverUrl, request.providerId, loginHint = request.loginHint, confirm = true)) {
      is OidcStartResult.Error -> return SignIn.Failed(result.code, result.message)
      is OidcStartResult.Success -> result
    }
  if (!stillAsked()) return SignIn.Failed("failed", CONFIRM_ACCOUNT_CHANGED_MESSAGE)
  val flow = OidcLogin.pending.start(serverUrl, started.verifier, OidcIntent.Confirm)
  try {
    if (!openInBrowser(started.authorizationUrl)) return SignIn.Failed("failed", OIDC_NO_BROWSER_MESSAGE)
    return when (val callback = OidcLogin.awaitConfirm(flow)) {
      null, is OidcCallback.LinkCode -> SignIn.Failed("failed", OIDC_NOT_STARTED_MESSAGE)
      is OidcCallback.SignupCode -> notLinked()
      is OidcCallback.Failure ->
        if (callback.error == "not_linked") notLinked() else SignIn.Failed("failed", oidcErrorMessage(callback.error))
      is OidcCallback.Code ->
        if (stillAsked()) {
          exchange(authApi, flow, callback.code)
        } else {
          SignIn.Failed("failed", CONFIRM_ACCOUNT_CHANGED_MESSAGE)
        }
    }
  } finally {
    OidcLogin.endConfirm(flow)
  }
}

private fun notLinked(): SignIn = SignIn.Failed("not_linked", oidcErrorMessage("not_linked"))

private suspend fun exchange(authApi: AuthApi, flow: PendingOidcLogin, code: String): SignIn =
  when (val result = authApi.oidcExchange(flow.serverUrl, code, flow.verifier)) {
    is OidcExchangeResult.Success -> SignIn.Done(result.username, result.token)
    is OidcExchangeResult.Error -> SignIn.Failed(result.code, result.message)
  }

private suspend fun keep(
  authApi: AuthApi,
  signIn: SignIn.Done,
  signedIn: () -> CredentialsManager.Credentials?,
  store: (CredentialsManager.Credentials, HandbackDecision.Accept, token: String) -> Unit,
): NativeConfirmResult {
  var kept = false
  val refusal =
    takeHandedBackToken(authApi, signIn.token, signedIn) { current, accepted ->
      store(current, accepted, signIn.token)
      kept = true
    }
  return when {
    kept -> NativeConfirmResult.Confirmed(signIn.username, signIn.token)
    refusal != null -> NativeConfirmResult.Failed("failed", CONFIRM_NOT_KEPT_MESSAGE)
    else -> NativeConfirmResult.Failed("failed", CONFIRM_ACCOUNT_CHANGED_MESSAGE)
  }
}
