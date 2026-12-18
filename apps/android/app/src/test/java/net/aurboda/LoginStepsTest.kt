package net.aurboda

import net.aurboda.api.models.OidcPublicProvider
import org.junit.Assert.assertEquals
import org.junit.Test

class LoginStepsTest {
    private val work = OidcPublicProvider(allowSignup = false, displayName = "Work SSO", id = "work", preset = null)
    private val other = OidcPublicProvider(allowSignup = true, displayName = "Other", id = "other", preset = null)

    @Test
    fun `a password answer is the password step with the linked providers`() {
        assertEquals(
            LoginContinue.Step(LoginStep.Password("ada", listOf(work))),
            loginContinue("ada", LoginNextResult.Password(listOf(work))),
        )
    }

    @Test
    fun `one provider is started at once, with the hint`() {
        assertEquals(
            LoginContinue.StartProvider(work, "ada@example.org"),
            loginContinue("ada@example.org", LoginNextResult.Provider(listOf(work), "ada@example.org")),
        )
    }

    @Test
    fun `several providers are offered to choose from`() {
        assertEquals(
            LoginContinue.Step(LoginStep.ChooseProvider("ada", listOf(work, other), null)),
            loginContinue("ada", LoginNextResult.Provider(listOf(work, other), null)),
        )
    }

    @Test
    fun `no provider stays on the field with the web's sentence, and an error stays with the error`() {
        assertEquals(LoginContinue.Stay(message = NO_PROVIDER_MESSAGE), loginContinue("a@b.example", LoginNextResult.NoProvider))
        assertEquals(LoginContinue.Stay(error = "offline"), loginContinue("ada", LoginNextResult.Error("offline")))
    }

    @Test
    fun `no password stays on the field with the web's sentence`() {
        assertEquals(LoginContinue.Stay(message = NO_PASSWORD_MESSAGE), loginContinue("ada", LoginNextResult.NoPassword))
        assertEquals(
            "This server has no password sign-in. Use Sign in with passkey, or type your email to find your sign-in provider.",
            NO_PASSWORD_MESSAGE,
        )
    }
}
