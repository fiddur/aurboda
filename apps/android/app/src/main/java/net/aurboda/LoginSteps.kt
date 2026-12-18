package net.aurboda

import net.aurboda.api.models.OidcPublicProvider

/** The web login page's sentence (apps/web/src/utils/login.ts). */
const val NO_PROVIDER_MESSAGE =
  "No sign-in provider was found for that address. Enter your username to sign in with a password."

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
    is LoginNextResult.Error -> LoginContinue.Stay(error = result.message)
  }
