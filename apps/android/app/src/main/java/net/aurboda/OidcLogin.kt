package net.aurboda

import android.net.Uri
import kotlinx.coroutines.flow.MutableStateFlow
import kotlinx.coroutines.flow.StateFlow
import kotlinx.coroutines.flow.asStateFlow
import kotlinx.coroutines.flow.first
import kotlinx.coroutines.flow.merge
import kotlinx.coroutines.flow.update
import kotlinx.coroutines.withTimeoutOrNull

/**
 * Sign-in through an OpenID Connect provider (docs/sso.md, "In the Android app").
 *
 * The provider's page runs in the system browser. The server's callback sends it back to
 * [OIDC_CALLBACK_SCHEME]://[OIDC_CALLBACK_HOST] with `?code=` (a login), `?signup_code=` (a new
 * account), `?link_code=` (a link) or `?error=`. Another app could claim
 * the same scheme and see the code, but the code is worthless without the verifier `start`
 * answered with, which only this process holds (in [OidcLogin.pending]).
 */
const val OIDC_CALLBACK_SCHEME = "net.aurboda.oidc"
const val OIDC_CALLBACK_HOST = "callback"

/** As long as the server keeps a sign-in flow open. */
const val OIDC_PENDING_TTL_MS = 10 * 60 * 1000L

const val OIDC_NOT_STARTED_MESSAGE = "The sign-in could not be completed. Try again."
const val OIDC_NO_BROWSER_MESSAGE = "No browser is installed to sign in with."

sealed class OidcCallback {
  data class Code(val code: String) : OidcCallback()

  data class SignupCode(val code: String) : OidcCallback()

  data class LinkCode(val code: String) : OidcCallback()

  data class Failure(val error: String) : OidcCallback()
}

fun isOidcCallbackUri(uri: Uri): Boolean = uri.scheme == OIDC_CALLBACK_SCHEME && uri.host == OIDC_CALLBACK_HOST

/** The code or error the server's callback sent back, or null for any other URI or one carrying none. */
fun parseOidcCallback(uri: Uri): OidcCallback? {
  if (!isOidcCallbackUri(uri)) return null
  uri.getQueryParameter("code")?.takeIf { it.isNotEmpty() }?.let { return OidcCallback.Code(it) }
  uri.getQueryParameter("signup_code")?.takeIf { it.isNotEmpty() }?.let { return OidcCallback.SignupCode(it) }
  uri.getQueryParameter("link_code")?.takeIf { it.isNotEmpty() }?.let { return OidcCallback.LinkCode(it) }
  uri.getQueryParameter("error")?.takeIf { it.isNotEmpty() }?.let { return OidcCallback.Failure(it) }
  return null
}

/**
 * The web login page's sentences for the same codes (apps/web/src/utils/oidc.ts), except not_linked
 * and signup_closed, which point at what the app offers instead.
 */
fun oidcErrorMessage(error: String): String =
  when (error) {
    "already_linked" -> "That sign-in is already linked to another account here."
    "email_in_use" ->
      "An account here already has that email address. Log in to it, then link this sign-in under " +
        "Settings → Linked sign-in providers."
    "domain_not_allowed" ->
      "That account is not allowed here: its email is not verified, or not in a domain this server accepts."
    "expired" -> "The sign-in took too long or was already used. Please try again."
    "failed" -> OIDC_FAILED_MESSAGE
    "not_linked" ->
      "No Aurboda account is linked to this sign-in, and this provider does not create new accounts " +
        "here. Sign in another way and link it under Settings."
    "signup_closed" ->
      "No account is linked to that sign-in, and new accounts cannot be created here right now. " +
        "With an invitation link, use Create an account."
    else -> OIDC_FAILED_MESSAGE
  }

private const val OIDC_FAILED_MESSAGE = "The sign-in did not succeed. Please try again."

/**
 * What a pending flow was started for: signing in (or up) from the login screen, linking while signed
 * in, or signing in again for a page that asks to confirm who is there ([confirmNatively]).
 */
enum class OidcIntent { Login, Link, Confirm }

data class PendingOidcLogin(
  val serverUrl: String,
  val verifier: String,
  val startedAtMs: Long,
  val intent: OidcIntent,
)

/** Where [OidcLogin.deliver] sends a callback. */
enum class OidcCallbackRoute { LoginScreen, Link, Confirm, Drop }

/**
 * Signed in, only the answer to a link or a confirmation has somewhere to go: a link code or, while
 * the pending flow is a link, a failure; and everything but a link code while the pending flow is a
 * confirmation. Signed out, a confirmation is over, and everything but a link code goes to the login
 * screen.
 */
fun routeOidcCallback(
  callback: OidcCallback,
  signedIn: Boolean,
  pendingIntent: OidcIntent?,
): OidcCallbackRoute =
  if (signedIn) {
    when (callback) {
      is OidcCallback.LinkCode -> OidcCallbackRoute.Link
      is OidcCallback.Failure ->
        when (pendingIntent) {
          OidcIntent.Link -> OidcCallbackRoute.Link
          OidcIntent.Confirm -> OidcCallbackRoute.Confirm
          OidcIntent.Login, null -> OidcCallbackRoute.Drop
        }
      is OidcCallback.Code, is OidcCallback.SignupCode ->
        if (pendingIntent == OidcIntent.Confirm) OidcCallbackRoute.Confirm else OidcCallbackRoute.Drop
    }
  } else {
    when (callback) {
      is OidcCallback.LinkCode -> OidcCallbackRoute.Drop
      is OidcCallback.Code, is OidcCallback.SignupCode, is OidcCallback.Failure ->
        if (pendingIntent == OidcIntent.Confirm) OidcCallbackRoute.Drop else OidcCallbackRoute.LoginScreen
    }
  }

/**
 * Whether a stray callback takes the pending flow with it. A stray login answer (a code, a signup
 * code or a failure arriving while signed in) leaves a link in progress alone, so the link can still
 * complete; only a pending login goes with it. To a confirmation in progress none but a link code is a
 * stray: it takes the others as its answer ([routeOidcCallback]).
 */
fun dropsPendingFlow(
  callback: OidcCallback,
  pendingIntent: OidcIntent?,
): Boolean =
  when (pendingIntent) {
    OidcIntent.Login, null -> true
    OidcIntent.Link -> callback is OidcCallback.LinkCode
    OidcIntent.Confirm -> false
  }

private val OIDC_ERROR_CODE_RE = Regex("^[a-z_]{1,40}$")

/**
 * The embedded settings page that says how a link from the app ended ([errorCode] null: linked).
 * The code can come from any app that opens the callback scheme, so anything but a plain code is
 * shown as failed rather than put into the URL.
 */
fun linkSettingsPath(errorCode: String?): String =
  when {
    errorCode == null -> "/settings?oidc=linked#sign-in-providers"
    OIDC_ERROR_CODE_RE.matches(errorCode) -> "/settings?oidc_error=$errorCode#sign-in-providers"
    else -> "/settings?oidc_error=failed#sign-in-providers"
  }

/** The one sign-in waiting for the browser to come back. In memory only: gone when the process dies. */
class PendingOidcLoginHolder(
  private val now: () -> Long = { System.currentTimeMillis() },
) {
  private val state = MutableStateFlow<PendingOidcLogin?>(null)

  /** The pending flow, stale or not, for whoever must know when another one takes its place. */
  val current: StateFlow<PendingOidcLogin?> = state.asStateFlow()

  @Synchronized
  fun start(
    serverUrl: String,
    verifier: String,
    intent: OidcIntent = OidcIntent.Login,
  ): PendingOidcLogin = PendingOidcLogin(serverUrl, verifier, now(), intent).also { state.value = it }

  /** The pending flow without clearing it; null when there is none or it is stale. */
  @Synchronized
  fun peek(): PendingOidcLogin? = state.value?.takeIf { now() - it.startedAtMs <= OIDC_PENDING_TTL_MS }

  /** What the pending flow is for, without clearing it; null when there is none or it is stale. */
  fun peekIntent(): OidcIntent? = peek()?.intent

  /** The pending sign-in, cleared as it is read; null when there is none or it is older than [OIDC_PENDING_TTL_MS]. */
  @Synchronized
  fun take(): PendingOidcLogin? = peek().also { state.value = null }

  /** Clears [flow], and leaves any other that was started since. */
  @Synchronized
  fun drop(flow: PendingOidcLogin) {
    if (state.value == flow) state.value = null
  }
}

/** What the browser brought back for the confirmation [flow]. */
data class OidcConfirmAnswer(
  val flow: PendingOidcLogin,
  val callback: OidcCallback,
)

object OidcLogin {
  val pending = PendingOidcLoginHolder()

  private val callbackState = MutableStateFlow<OidcCallback?>(null)

  private val linkCallbackState = MutableStateFlow<OidcCallback?>(null)

  private val confirmCallbackState = MutableStateFlow<OidcConfirmAnswer?>(null)

  /** The latest callback from the browser, until the login screen takes it with [consumeCallback]. */
  val callback: StateFlow<OidcCallback?> = callbackState.asStateFlow()

  /** The latest answer to a link the signed-in app started, until the main screen takes it with [consumeLinkCallback]. */
  val linkCallback: StateFlow<OidcCallback?> = linkCallbackState.asStateFlow()

  /**
   * The answer to a confirmation, with the flow it answers, until the request that started that flow
   * ends it ([endConfirm]).
   */
  val confirmCallback: StateFlow<OidcConfirmAnswer?> = confirmCallbackState.asStateFlow()

  /**
   * Hands [callback] to the login screen, or, while signed in, a link's answer to the main screen and a
   * confirmation's to the request waiting for it ([routeOidcCallback]). Anything else is dropped rather
   * than left for a later screen, with the pending flow unless that is a link in progress
   * ([dropsPendingFlow]).
   *
   * A callback does not say which sign-in it came from, so one of an earlier sign-in also ends a
   * confirmation in progress. The server refuses its code, which does not belong to the verifier.
   */
  fun deliver(
    callback: OidcCallback,
    signedIn: Boolean,
  ) {
    val flow = pending.peek()
    when (routeOidcCallback(callback, signedIn, flow?.intent)) {
      OidcCallbackRoute.LoginScreen -> callbackState.value = callback
      OidcCallbackRoute.Link -> linkCallbackState.value = callback
      OidcCallbackRoute.Confirm ->
        if (flow != null) {
          // The answer first: whoever then finds the flow gone finds its answer too.
          confirmCallbackState.value = OidcConfirmAnswer(flow, callback)
          pending.drop(flow)
        }
      OidcCallbackRoute.Drop -> {
        if (!signedIn || dropsPendingFlow(callback, flow?.intent)) pending.take()
        callbackState.value = null
      }
    }
  }

  fun consumeCallback() {
    callbackState.value = null
  }

  fun consumeLinkCallback() {
    linkCallbackState.value = null
  }

  /** The pending flow for a link's answer. A confirmation in progress is not its own, and stays. */
  fun takeForLink(): PendingOidcLogin? = if (pending.peekIntent() == OidcIntent.Confirm) null else pending.take()

  /**
   * Waits for the answer to the confirmation [flow]; null when another sign-in took its place, or when
   * the server has given it up.
   */
  suspend fun awaitConfirm(flow: PendingOidcLogin): OidcCallback? {
    withTimeoutOrNull(OIDC_PENDING_TTL_MS) {
      merge(pending.current, confirmCallbackState).first {
        pending.current.value != flow || confirmCallbackState.value?.flow == flow
      }
    }
    return confirmCallbackState.value?.takeIf { it.flow == flow }?.callback
  }

  /** Ends the confirmation [flow]: an answer that comes later is dropped, and one already here is not kept. */
  fun endConfirm(flow: PendingOidcLogin) {
    pending.drop(flow)
    confirmCallbackState.update { answer -> answer?.takeIf { it.flow != flow } }
  }
}
