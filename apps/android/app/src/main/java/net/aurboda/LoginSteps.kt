package net.aurboda

import net.aurboda.api.models.OidcPublicProvider

/** The web login page's sentence (apps/web/src/utils/login.ts). */
const val NO_PROVIDER_MESSAGE =
  "No sign-in provider was found for that address. Enter your username to sign in with a password."

/** The web login page's sentence for a server with no password sign-in (apps/web/src/utils/login.ts). */
const val NO_PASSWORD_MESSAGE =
  "This server has no password sign-in. Use Sign in with passkey, or type your email to find your sign-in provider."

/** The embedded Settings page that asks for a passkey or a provider (apps/web/src/utils/login.ts). */
const val ADD_LOGIN_METHOD_PATH = "/settings?add_login_method=1#passkeys"

/** Where the two-step login screen is: the one field, the password, or a choice of providers. */
sealed class LoginStep {
  data object Identify : LoginStep()

  data class Password(
    val identifier: String,
    val providers: List<OidcPublicProvider>,
  ) : LoginStep()

  data class ChooseProvider(
    val identifier: String,
    val providers: List<OidcPublicProvider>,
    val loginHint: String?,
  ) : LoginStep()
}

/** What Continue leads to: another step, a provider started at once, or a line under the field. */
sealed class LoginContinue {
  data class Step(
    val step: LoginStep,
  ) : LoginContinue()

  data class StartProvider(
    val provider: OidcPublicProvider,
    val loginHint: String?,
  ) : LoginContinue()

  data class Stay(
    val message: String? = null,
    val error: String? = null,
  ) : LoginContinue()
}

fun loginContinue(
  identifier: String,
  result: LoginNextResult,
): LoginContinue =
  when (result) {
    is LoginNextResult.Password -> LoginContinue.Step(LoginStep.Password(identifier, result.providers))
    is LoginNextResult.Provider ->
      if (result.providers.size == 1) {
        LoginContinue.StartProvider(result.providers.single(), result.loginHint)
      } else {
        LoginContinue.Step(LoginStep.ChooseProvider(identifier, result.providers, result.loginHint))
      }
    LoginNextResult.NoProvider -> LoginContinue.Stay(message = NO_PROVIDER_MESSAGE)
    LoginNextResult.NoPassword -> LoginContinue.Stay(message = NO_PASSWORD_MESSAGE)
    is LoginNextResult.Error -> LoginContinue.Stay(error = result.message)
  }
