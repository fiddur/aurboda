package net.aurboda

import androidx.compose.runtime.CompositionLocalProvider
import androidx.compose.ui.test.assertCountEquals
import androidx.compose.ui.test.assertIsDisplayed
import androidx.compose.ui.test.assertIsEnabled
import androidx.compose.ui.test.assertIsNotEnabled
import androidx.compose.ui.test.junit4.createComposeRule
import androidx.compose.ui.test.onAllNodesWithText
import androidx.compose.ui.test.onNodeWithText
import androidx.compose.ui.test.performClick
import androidx.compose.ui.test.performScrollTo
import androidx.compose.ui.test.performTextClearance
import androidx.compose.ui.test.performTextInput
import androidx.lifecycle.Lifecycle
import androidx.lifecycle.LifecycleOwner
import androidx.lifecycle.LifecycleRegistry
import androidx.lifecycle.compose.LocalLifecycleOwner
import io.mockk.coEvery
import io.mockk.coVerify
import io.mockk.mockk
import kotlinx.coroutines.CompletableDeferred
import kotlinx.coroutines.flow.MutableSharedFlow
import kotlinx.coroutines.test.runTest
import net.aurboda.api.models.OidcPublicProvider
import net.aurboda.api.models.OidcSignupInfoResponse
import net.aurboda.api.models.SignupMode
import net.aurboda.ui.screens.LoginScreen
import org.junit.Assert.*
import org.junit.Rule
import org.junit.Test
import org.junit.runner.RunWith
import org.robolectric.RobolectricTestRunner
import org.robolectric.annotation.Config

@RunWith(RobolectricTestRunner::class)
@Config(sdk = [34], application = android.app.Application::class)
class LoginScreenTest {
    private class TestLifecycleOwner : LifecycleOwner {
        val registry = LifecycleRegistry(this)
        override val lifecycle: Lifecycle
            get() = registry
    }

    @get:Rule
    val composeTestRule = createComposeRule()

    private val provider = OidcPublicProvider(allowSignup = true, displayName = "Work SSO", id = "work", preset = null)

    private fun authApiMock(): AuthApi =
        mockk<AuthApi>().also {
            coEvery { it.loginStatus(any()) } returns LoginStatus(emailEnabled = false, signupMode = SignupMode.closed)
            coEvery { it.oidcProviders(any()) } returns emptyList()
        }

    private fun resume(owner: TestLifecycleOwner) {
        composeTestRule.runOnUiThread {
            owner.registry.currentState = Lifecycle.State.CREATED
            owner.registry.currentState = Lifecycle.State.RESUMED
        }
    }

    private fun waitForText(text: String) {
        composeTestRule.waitUntil(timeoutMillis = 5_000) {
            composeTestRule.onAllNodesWithText(text).fetchSemanticsNodes().isNotEmpty()
        }
    }

    @Test
    fun `login screen displays all fields`() {
        composeTestRule.setContent {
            LoginScreen(
                onSaveCredentials = { _, _, _ -> },
                onLoginSuccess = {}
            )
        }

        composeTestRule.onNodeWithText("Aurboda").assertIsDisplayed()
        composeTestRule.onNodeWithText("Server URL").assertIsDisplayed()
        composeTestRule.onNodeWithText("Username").performScrollTo().assertIsDisplayed()
        composeTestRule.onNodeWithText("Password").performScrollTo().assertIsDisplayed()
        composeTestRule.onNodeWithText("Login").performScrollTo().assertIsDisplayed()
    }

    @Test
    fun `login screen shows default server URL`() {
        composeTestRule.setContent {
            LoginScreen(
                onSaveCredentials = { _, _, _ -> },
                onLoginSuccess = {}
            )
        }

        composeTestRule.onNodeWithText("https://aurboda.net").assertIsDisplayed()
    }

    @Test
    fun `login screen shows custom initial server URL`() {
        composeTestRule.setContent {
            LoginScreen(
                initialServerUrl = "https://custom.example.com",
                onSaveCredentials = { _, _, _ -> },
                onLoginSuccess = {}
            )
        }

        composeTestRule.onNodeWithText("https://custom.example.com").assertIsDisplayed()
    }

    @Test
    fun `login button is disabled when fields are empty`() {
        composeTestRule.setContent {
            LoginScreen(
                onSaveCredentials = { _, _, _ -> },
                onLoginSuccess = {}
            )
        }

        composeTestRule.onNodeWithText("Login").assertIsNotEnabled()
    }

    @Test
    fun `login button is disabled when only username is filled`() {
        composeTestRule.setContent {
            LoginScreen(
                onSaveCredentials = { _, _, _ -> },
                onLoginSuccess = {}
            )
        }

        composeTestRule.onNodeWithText("Username").performTextInput("testuser")
        composeTestRule.onNodeWithText("Login").assertIsNotEnabled()
    }

    @Test
    fun `login button is disabled when only password is filled`() {
        composeTestRule.setContent {
            LoginScreen(
                onSaveCredentials = { _, _, _ -> },
                onLoginSuccess = {}
            )
        }

        composeTestRule.onNodeWithText("Password").performTextInput("testpass")
        composeTestRule.onNodeWithText("Login").assertIsNotEnabled()
    }

    @Test
    fun `login button is enabled when all fields are filled`() {
        composeTestRule.setContent {
            LoginScreen(
                onSaveCredentials = { _, _, _ -> },
                onLoginSuccess = {}
            )
        }

        composeTestRule.onNodeWithText("Username").performTextInput("testuser")
        composeTestRule.onNodeWithText("Password").performTextInput("testpass")
        composeTestRule.onNodeWithText("Login").assertIsEnabled()
    }

    @Test
    fun `login button is disabled when server URL is cleared`() {
        composeTestRule.setContent {
            LoginScreen(
                onSaveCredentials = { _, _, _ -> },
                onLoginSuccess = {}
            )
        }

        composeTestRule.onNodeWithText("Username").performTextInput("testuser")
        composeTestRule.onNodeWithText("Password").performTextInput("testpass")
        composeTestRule.onNodeWithText("https://aurboda.net").performTextClearance()
        composeTestRule.onNodeWithText("Login").assertIsNotEnabled()
    }

    @Test
    fun `successful login calls onSaveCredentials and onLoginSuccess`() = runTest {
        val mockAuthApi = authApiMock()
        var savedServerUrl: String? = null
        var savedUsername: String? = null
        var savedToken: String? = null
        var loginSuccessCalled = false

        coEvery { mockAuthApi.login(any(), any(), any()) } returns
            LoginResult.Success("test-token")

        composeTestRule.setContent {
            LoginScreen(
                authApi = mockAuthApi,
                onSaveCredentials = { serverUrl, username, token ->
                    savedServerUrl = serverUrl
                    savedUsername = username
                    savedToken = token
                },
                onLoginSuccess = { loginSuccessCalled = true }
            )
        }

        composeTestRule.onNodeWithText("Username").performScrollTo().performTextInput("testuser")
        composeTestRule.onNodeWithText("Password").performScrollTo().performTextInput("testpass")
        composeTestRule.onNodeWithText("Login").performScrollTo().performClick()

        composeTestRule.waitForIdle()

        coVerify { mockAuthApi.login("https://aurboda.net", "testuser", "testpass") }
        assertEquals("https://aurboda.net", savedServerUrl)
        assertEquals("testuser", savedUsername)
        assertEquals("test-token", savedToken)
        assertTrue(loginSuccessCalled)
    }

    @Test
    fun `login trims the username but not the password`() = runTest {
        val mockAuthApi = authApiMock()
        var savedUsername: String? = null

        coEvery { mockAuthApi.login(any(), any(), any()) } returns
            LoginResult.Success("test-token")

        composeTestRule.setContent {
            LoginScreen(
                authApi = mockAuthApi,
                onSaveCredentials = { _, username, _ -> savedUsername = username },
                onLoginSuccess = {}
            )
        }

        composeTestRule.onNodeWithText("Username").performScrollTo().performTextInput("testuser ")
        composeTestRule.onNodeWithText("Password").performScrollTo().performTextInput(" testpass ")
        composeTestRule.onNodeWithText("Login").performScrollTo().performClick()

        composeTestRule.waitForIdle()

        coVerify { mockAuthApi.login("https://aurboda.net", "testuser", " testpass ") }
        assertEquals("testuser", savedUsername)
    }

    @Test
    fun `failed login shows error message`() = runTest {
        val mockAuthApi = authApiMock()

        coEvery { mockAuthApi.login(any(), any(), any()) } returns
            LoginResult.Error("Invalid credentials")

        composeTestRule.setContent {
            LoginScreen(
                authApi = mockAuthApi,
                onSaveCredentials = { _, _, _ -> },
                onLoginSuccess = {}
            )
        }

        composeTestRule.onNodeWithText("Username").performTextInput("testuser")
        composeTestRule.onNodeWithText("Password").performTextInput("wrongpass")
        composeTestRule.onNodeWithText("Login").performClick()

        composeTestRule.waitForIdle()

        composeTestRule.onNodeWithText("Invalid credentials").assertIsDisplayed()
    }

    @Test
    fun `failed login does not call onLoginSuccess`() = runTest {
        val mockAuthApi = authApiMock()
        var loginSuccessCalled = false

        coEvery { mockAuthApi.login(any(), any(), any()) } returns
            LoginResult.Error("Network error")

        composeTestRule.setContent {
            LoginScreen(
                authApi = mockAuthApi,
                onSaveCredentials = { _, _, _ -> },
                onLoginSuccess = { loginSuccessCalled = true }
            )
        }

        composeTestRule.onNodeWithText("Username").performScrollTo().performTextInput("testuser")
        composeTestRule.onNodeWithText("Password").performScrollTo().performTextInput("testpass")
        composeTestRule.onNodeWithText("Login").performScrollTo().performClick()

        composeTestRule.waitForIdle()

        assertFalse(loginSuccessCalled)
    }

    @Test
    fun `server URL trailing slash is normalized`() = runTest {
        val mockAuthApi = authApiMock()

        coEvery { mockAuthApi.login(any(), any(), any()) } returns
            LoginResult.Success("token")

        composeTestRule.setContent {
            LoginScreen(
                initialServerUrl = "https://example.com/",
                authApi = mockAuthApi,
                onSaveCredentials = { _, _, _ -> },
                onLoginSuccess = {}
            )
        }

        composeTestRule.onNodeWithText("Username").performScrollTo().performTextInput("testuser")
        composeTestRule.onNodeWithText("Password").performScrollTo().performTextInput("testpass")
        composeTestRule.onNodeWithText("Login").performScrollTo().performClick()

        composeTestRule.waitForIdle()

        coVerify { mockAuthApi.login("https://example.com", "testuser", "testpass") }
    }

    @Test
    fun `a provider list that failed to load is tried again when the screen resumes`() {
        val mockAuthApi = authApiMock()
        var providerCalls = 0
        coEvery { mockAuthApi.oidcProviders(any()) } answers {
            providerCalls += 1
            if (providerCalls == 1) null else listOf(provider)
        }
        val owner = TestLifecycleOwner()
        composeTestRule.runOnUiThread { owner.registry.currentState = Lifecycle.State.RESUMED }

        composeTestRule.setContent {
            CompositionLocalProvider(LocalLifecycleOwner provides owner) {
                LoginScreen(
                    authApi = mockAuthApi,
                    onSaveCredentials = { _, _, _ -> },
                    onLoginSuccess = {}
                )
            }
        }

        composeTestRule.mainClock.advanceTimeBy(1_000)
        composeTestRule.waitUntil(timeoutMillis = 5_000) { providerCalls == 1 }
        composeTestRule.onAllNodesWithText("Continue with Work SSO").assertCountEquals(0)

        resume(owner)

        waitForText("Continue with Work SSO")
        assertEquals(2, providerCalls)
    }

    @Test
    fun `a resume while a provider request is in flight is not missed`() {
        val mockAuthApi = authApiMock()
        val firstRequest = CompletableDeferred<List<OidcPublicProvider>?>()
        var providerCalls = 0
        coEvery { mockAuthApi.oidcProviders(any()) } coAnswers {
            providerCalls += 1
            if (providerCalls == 1) firstRequest.await() else listOf(provider)
        }
        val owner = TestLifecycleOwner()
        composeTestRule.runOnUiThread { owner.registry.currentState = Lifecycle.State.RESUMED }

        composeTestRule.setContent {
            CompositionLocalProvider(LocalLifecycleOwner provides owner) {
                LoginScreen(
                    authApi = mockAuthApi,
                    onSaveCredentials = { _, _, _ -> },
                    onLoginSuccess = {}
                )
            }
        }

        composeTestRule.mainClock.advanceTimeBy(1_000)
        composeTestRule.waitUntil(timeoutMillis = 5_000) { providerCalls == 1 }
        resume(owner)
        composeTestRule.runOnUiThread { firstRequest.complete(null) }

        waitForText("Continue with Work SSO")
        assertEquals(2, providerCalls)
    }

    @Test
    fun `an email check that failed is tried again when the screen resumes`() {
        val mockAuthApi = authApiMock()
        var emailCalls = 0
        coEvery { mockAuthApi.loginStatus(any()) } answers {
            emailCalls += 1
            if (emailCalls == 1) null else LoginStatus(emailEnabled = true, signupMode = SignupMode.closed)
        }
        val owner = TestLifecycleOwner()
        composeTestRule.runOnUiThread { owner.registry.currentState = Lifecycle.State.RESUMED }

        composeTestRule.setContent {
            CompositionLocalProvider(LocalLifecycleOwner provides owner) {
                LoginScreen(
                    authApi = mockAuthApi,
                    onSaveCredentials = { _, _, _ -> },
                    onLoginSuccess = {}
                )
            }
        }

        composeTestRule.mainClock.advanceTimeBy(1_000)
        composeTestRule.waitUntil(timeoutMillis = 5_000) { emailCalls == 1 }
        composeTestRule.onAllNodesWithText("Forgot your password or lost your passkey?").assertCountEquals(0)

        resume(owner)

        waitForText("Forgot your password or lost your passkey?")
        assertEquals(2, emailCalls)
        coVerify(exactly = 1) { mockAuthApi.oidcProviders(any()) }
    }

    @Test
    fun `a network coming up tries a failed provider list again`() {
        val mockAuthApi = authApiMock()
        var providerCalls = 0
        coEvery { mockAuthApi.oidcProviders(any()) } answers {
            providerCalls += 1
            if (providerCalls == 1) null else listOf(provider)
        }
        val networkAvailable = MutableSharedFlow<Unit>(extraBufferCapacity = 1)

        composeTestRule.setContent {
            LoginScreen(
                authApi = mockAuthApi,
                networkAvailable = networkAvailable,
                onSaveCredentials = { _, _, _ -> },
                onLoginSuccess = {}
            )
        }

        composeTestRule.mainClock.advanceTimeBy(1_000)
        composeTestRule.waitUntil(timeoutMillis = 5_000) { providerCalls == 1 }
        composeTestRule.onAllNodesWithText("Continue with Work SSO").assertCountEquals(0)

        composeTestRule.runOnUiThread { networkAvailable.tryEmit(Unit) }

        waitForText("Continue with Work SSO")
        assertEquals(2, providerCalls)
    }

    private fun showLoginForSignup(
        signupMode: SignupMode,
        canCreateAccount: Boolean,
        initialServerUrl: String? = null,
        onCreateAccount: (String) -> Unit = {},
    ) {
        val mockAuthApi = authApiMock()
        var statusCalls = 0
        coEvery { mockAuthApi.loginStatus(any()) } answers {
            statusCalls += 1
            LoginStatus(emailEnabled = false, signupMode = signupMode)
        }
        composeTestRule.setContent {
            LoginScreen(
                initialServerUrl = initialServerUrl,
                authApi = mockAuthApi,
                onSaveCredentials = { _, _, _ -> },
                onLoginSuccess = {},
                canCreateAccount = canCreateAccount,
                onCreateAccount = onCreateAccount,
            )
        }
        composeTestRule.mainClock.advanceTimeBy(1_000)
        composeTestRule.waitUntil(timeoutMillis = 5_000) { statusCalls >= 1 }
        composeTestRule.waitForIdle()
    }

    @Test
    fun `Create an account shows on a server open to signups`() {
        showLoginForSignup(SignupMode.open, canCreateAccount = true)
        waitForText("Create an account")
    }

    @Test
    fun `Create an account shows on an invite-only server`() {
        showLoginForSignup(SignupMode.invite_only, canCreateAccount = true)
        waitForText("Create an account")
    }

    @Test
    fun `Create an account does not show on a closed server`() {
        showLoginForSignup(SignupMode.closed, canCreateAccount = true)
        composeTestRule.onAllNodesWithText("Create an account").assertCountEquals(0)
    }

    @Test
    fun `Create an account does not show when the app cannot take the token back`() {
        showLoginForSignup(SignupMode.open, canCreateAccount = false)
        composeTestRule.onAllNodesWithText("Create an account").assertCountEquals(0)
    }

    @Test
    fun `Create an account opens the signup for the server without a trailing slash`() {
        var opened: String? = null
        showLoginForSignup(
            SignupMode.open,
            canCreateAccount = true,
            initialServerUrl = "https://example.com/",
            onCreateAccount = { opened = it },
        )
        waitForText("Create an account")
        composeTestRule.onNodeWithText("Create an account").performScrollTo().performClick()
        composeTestRule.waitForIdle()
        assertEquals("https://example.com", opened)
    }

    private val signupVerifier = "v".repeat(43)

    private fun showSignupStep(
        mockAuthApi: AuthApi,
        onSaveCredentials: (String, String, String) -> Unit = { _, _, _ -> },
        onLoginSuccess: () -> Unit = {},
    ) {
        OidcLogin.consumeCallback()
        OidcLogin.pending.take()
        composeTestRule.setContent {
            LoginScreen(
                authApi = mockAuthApi,
                onSaveCredentials = onSaveCredentials,
                onLoginSuccess = onLoginSuccess,
            )
        }
        composeTestRule.runOnUiThread {
            OidcLogin.pending.start("https://aurboda.example", signupVerifier)
            OidcLogin.deliver(OidcCallback.SignupCode("signup-code"), signedIn = false)
        }
    }

    private fun signupInfo() =
        OidcSignupInfoResponse(
            success = true,
            displayName = "Ada Lovelace",
            email = "ada@example.com",
            providerDisplayName = "Google",
            suggestedUsername = "ada_lovelace",
        )

    @Test
    fun `a signup code shows the username step prefilled from the provider`() {
        val mockAuthApi = authApiMock()
        coEvery { mockAuthApi.oidcSignupInfo("https://aurboda.example", "signup-code") } returns signupInfo()
        showSignupStep(mockAuthApi)

        waitForText("Signing up with Google as ada@example.com")
        composeTestRule.onNodeWithText("ada_lovelace").assertIsDisplayed()
        composeTestRule.onNodeWithText("Ada Lovelace").assertIsDisplayed()
        composeTestRule.onNodeWithText("Create account").assertIsEnabled()
        composeTestRule.onAllNodesWithText("Login").assertCountEquals(0)
    }

    @Test
    fun `Create account signs up with the verifier and saves the credentials`() {
        val mockAuthApi = authApiMock()
        coEvery { mockAuthApi.oidcSignupInfo(any(), any()) } returns signupInfo()
        coEvery {
            mockAuthApi.oidcSignup("https://aurboda.example", "signup-code", signupVerifier, "ada_lovelace", "Ada Lovelace")
        } returns OidcExchangeResult.Success(username = "ada_lovelace", token = "tok")
        var saved: Triple<String, String, String>? = null
        var succeeded = false
        showSignupStep(
            mockAuthApi,
            onSaveCredentials = { url, user, token -> saved = Triple(url, user, token) },
            onLoginSuccess = { succeeded = true },
        )

        waitForText("Create account")
        composeTestRule.onNodeWithText("Create account").performScrollTo().performClick()
        composeTestRule.waitUntil(timeoutMillis = 5_000) { succeeded }
        assertEquals(Triple("https://aurboda.example", "ada_lovelace", "tok"), saved)
    }

    @Test
    fun `a refused username keeps the step open with the server's message`() {
        val mockAuthApi = authApiMock()
        coEvery { mockAuthApi.oidcSignupInfo(any(), any()) } returns signupInfo()
        coEvery { mockAuthApi.oidcSignup(any(), any(), any(), any(), any()) } returns
            OidcExchangeResult.Error("Username already exists")
        var succeeded = false
        showSignupStep(mockAuthApi, onLoginSuccess = { succeeded = true })

        waitForText("Create account")
        composeTestRule.onNodeWithText("Create account").performScrollTo().performClick()
        waitForText("Username already exists")
        composeTestRule.onNodeWithText("Create account").assertIsEnabled()
        assertFalse(succeeded)
    }

    @Test
    fun `Cancel goes back to the login form`() {
        val mockAuthApi = authApiMock()
        coEvery { mockAuthApi.oidcSignupInfo(any(), any()) } returns signupInfo()
        showSignupStep(mockAuthApi)

        waitForText("Cancel")
        composeTestRule.onNodeWithText("Cancel").performScrollTo().performClick()
        waitForText("Login")
        coVerify(exactly = 0) { mockAuthApi.oidcSignup(any(), any(), any(), any(), any()) }
    }

    @Test
    fun `an expired signup code says so`() {
        val mockAuthApi = authApiMock()
        coEvery { mockAuthApi.oidcSignupInfo(any(), any()) } returns null
        showSignupStep(mockAuthApi)

        waitForText("This sign-up has expired. Start again.")
        composeTestRule.onNodeWithText("Back").performScrollTo().performClick()
        waitForText("Login")
    }
}
