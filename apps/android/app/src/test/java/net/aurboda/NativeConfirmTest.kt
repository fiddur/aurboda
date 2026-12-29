package net.aurboda

import io.mockk.coEvery
import io.mockk.coVerify
import io.mockk.mockk
import kotlinx.coroutines.CompletableDeferred
import kotlinx.coroutines.ExperimentalCoroutinesApi
import kotlinx.coroutines.Job
import kotlinx.coroutines.async
import kotlinx.coroutines.launch
import kotlinx.coroutines.test.TestScope
import kotlinx.coroutines.test.advanceTimeBy
import kotlinx.coroutines.test.runCurrent
import kotlinx.coroutines.test.runTest
import net.aurboda.ui.screens.NativeConfirmRequest
import net.aurboda.ui.screens.latestConfirm
import org.junit.Assert.assertEquals
import org.junit.Assert.assertFalse
import org.junit.Assert.assertNull
import org.junit.Assert.assertTrue
import org.junit.Before
import org.junit.Test

@OptIn(ExperimentalCoroutinesApi::class)
class NativeConfirmTest {
  private val server = "https://aurboda.example"
  private val passkey = NativeConfirmRequest.Passkey("r1")
  private val google = NativeConfirmRequest.Provider("r1", "google", "ada@example.org")

  /** The app around the request: what it holds, and what happens in order. */
  private inner class App {
    var held: CredentialsManager.Credentials? = CredentialsManager.Credentials(server, "ada", "old")
    val log = mutableListOf<String>()
    var hasBrowser = true
    var passkeyLogin: suspend () -> PasskeyLoginResult = { PasskeyLoginResult.Success("ada", "new") }
    var starts = 0

    val api =
      mockk<AuthApi>().also { api ->
        coEvery { api.oidcStart(server, "google", null, "ada@example.org", true) } answers {
          starts += 1
          OidcStartResult.Success("https://provider.example/$starts", "verifier-$starts")
        }
        coEvery { api.oidcExchange(server, any(), any()) } answers {
          log += "exchange ${secondArg<String>()} ${thirdArg<String>()}"
          OidcExchangeResult.Success("ada", "new")
        }
        coEvery { api.sessionInfo(server, "new") } returns SessionInfo("ada", isAdmin = true)
      }

    suspend fun confirm(request: NativeConfirmRequest): NativeConfirmResult =
      confirmNatively(
        request,
        api,
        credentials = { held },
        passkeyLogin = { serverUrl ->
          assertEquals(server, serverUrl)
          passkeyLogin()
        },
        openInBrowser = { url ->
          log += "open $url"
          hasBrowser
        },
        store = { previous, accepted, token ->
          log += "store $token for ${accepted.username} at ${previous.serverUrl}"
          held = CredentialsManager.Credentials(previous.serverUrl, accepted.username, token)
        },
      )
  }

  private val app = App()

  private fun failed(code: String, message: String) = NativeConfirmResult.Failed(code, message)

  private fun nothingStored() {
    assertFalse(app.log.toString(), app.log.any { it.startsWith("store") })
  }

  private fun nothingLeft() {
    assertNull(OidcLogin.pending.current.value)
    assertNull(OidcLogin.confirmCallback.value)
  }

  /** Starts [google] and lets the browser bring [callback] back, unless [meanwhile] says otherwise. */
  private suspend fun TestScope.confirmWithProvider(
    callback: OidcCallback,
    meanwhile: () -> Unit = {},
  ): NativeConfirmResult {
    val result = async { app.confirm(google) }
    runCurrent()
    meanwhile()
    OidcLogin.deliver(callback, signedIn = app.held != null)
    return result.await()
  }

  @Before
  fun clearOidcLogin() {
    OidcLogin.consumeCallback()
    OidcLogin.consumeLinkCallback()
    OidcLogin.confirmCallback.value?.let { OidcLogin.endConfirm(it.flow) }
    OidcLogin.pending.take()
  }

  @Test
  fun `a passkey of the same account - the session is stored, and only then is the page answered`() = runTest {
    latestConfirm(backgroundScope) { app.confirm(it) }(passkey) { app.log += "reply $it" }
    runCurrent()
    assertEquals(
      listOf("store new for ada at $server", """reply {"id":"r1","token":"new","username":"ada"}"""),
      app.log,
    )
  }

  @Test
  fun `a passkey of another account is named and not stored`() = runTest {
    app.passkeyLogin = { PasskeyLoginResult.Success("bob", "bobs") }
    assertEquals(
      NativeConfirmResult.Failed("other_account", CONFIRM_OTHER_ACCOUNT_MESSAGE, "bob"),
      app.confirm(passkey),
    )
    nothingStored()
    coVerify(exactly = 0) { app.api.sessionInfo(any(), any()) }
  }

  @Test
  fun `a passkey that did not work keeps its code and message`() = runTest {
    for (error in listOf(
      PasskeyLoginResult.Error("User cancelled", code = "cancelled"),
      PasskeyLoginResult.Error("No provider", code = "unsupported"),
      PasskeyLoginResult.Error("Refused", helpUrl = "https://help.example"),
    )) {
      app.passkeyLogin = { error }
      assertEquals(failed(error.code, error.message), app.confirm(passkey))
    }
    nothingStored()
  }

  @Test
  fun `a provider - its page opens, the code is exchanged with its own verifier, and the session is stored`() = runTest {
    val result =
      confirmWithProvider(OidcCallback.Code("c")) {
        assertEquals(OidcIntent.Confirm, OidcLogin.pending.peekIntent())
      }
    assertEquals(NativeConfirmResult.Confirmed("ada", "new"), result)
    assertEquals(
      listOf("open https://provider.example/1", "exchange c verifier-1", "store new for ada at $server"),
      app.log,
    )
    nothingLeft()
  }

  @Test
  fun `a provider sign-in to another account is named and not stored`() = runTest {
    coEvery { app.api.oidcExchange(server, any(), any()) } returns OidcExchangeResult.Success("bob", "bobs")
    assertEquals(
      NativeConfirmResult.Failed("other_account", CONFIRM_OTHER_ACCOUNT_MESSAGE, "bob"),
      confirmWithProvider(OidcCallback.Code("c")),
    )
    nothingStored()
    nothingLeft()
  }

  @Test
  fun `a sign-in that no account is linked to is not_linked, with a signup code or without`() = runTest {
    val notLinked = failed("not_linked", oidcErrorMessage("not_linked"))
    assertEquals(notLinked, confirmWithProvider(OidcCallback.SignupCode("s")))
    assertEquals(notLinked, confirmWithProvider(OidcCallback.Failure("not_linked")))
    assertEquals(listOf("open https://provider.example/1", "open https://provider.example/2"), app.log)
    nothingLeft()
  }

  @Test
  fun `any other error of the provider, a refused code and a refused start are failed, with what is known`() = runTest {
    assertEquals(
      failed("failed", oidcErrorMessage("domain_not_allowed")),
      confirmWithProvider(OidcCallback.Failure("domain_not_allowed")),
    )

    coEvery { app.api.oidcExchange(server, any(), any()) } returns OidcExchangeResult.Error("Expired")
    assertEquals(failed("failed", "Expired"), confirmWithProvider(OidcCallback.Code("c")))

    coEvery { app.api.oidcStart(any(), any(), any(), any(), any()) } returns OidcStartResult.Error("Unknown provider")
    assertEquals(failed("failed", "Unknown provider"), app.confirm(google))
    nothingStored()
    nothingLeft()
  }

  @Test
  fun `a server that does not answer is told apart, at the start and at the exchange`() = runTest {
    coEvery { app.api.oidcExchange(server, any(), any()) } returns OidcExchangeResult.Error("offline", "no_answer")
    assertEquals(failed("no_answer", "offline"), confirmWithProvider(OidcCallback.Code("c")))
    coEvery { app.api.oidcStart(any(), any(), any(), any(), any()) } returns OidcStartResult.Error("offline", "no_answer")
    assertEquals(failed("no_answer", "offline"), app.confirm(google))
    nothingStored()
    nothingLeft()
  }

  @Test
  fun `the app changed account or server while the sign-in was started - no browser opens, and a login since goes on`() =
    runTest {
      for ((name, change) in changes) {
        app.held = CredentialsManager.Credentials(server, "ada", "old")
        coEvery { app.api.oidcStart(any(), any(), any(), any(), any()) } answers {
          app.held = change
          OidcLogin.pending.start(server, "login", OidcIntent.Login)
          OidcStartResult.Success("https://provider.example/", "verifier")
        }
        assertEquals(name, failed("failed", CONFIRM_ACCOUNT_CHANGED_MESSAGE), app.confirm(google))
        assertEquals(name, emptyList<String>(), app.log)
        assertEquals(name, "login", OidcLogin.pending.take()?.verifier)
      }
    }

  @Test
  fun `without a browser it says so, and nothing is left waiting`() = runTest {
    app.hasBrowser = false
    assertEquals(failed("failed", OIDC_NO_BROWSER_MESSAGE), app.confirm(google))
    nothingLeft()
  }

  @Test
  fun `a session the server does not accept is not stored`() = runTest {
    coEvery { app.api.sessionInfo(server, "new") } returns null
    assertEquals(failed("failed", CONFIRM_NOT_KEPT_MESSAGE), app.confirm(passkey))
    nothingStored()
  }

  @Test
  fun `a token renewed meanwhile gives way to the new session`() = runTest {
    coEvery { app.api.sessionInfo(server, "new") } answers {
      if (app.held?.authToken == "old") app.held = app.held?.copy(authToken = "renewed", tokenRenewedAt = 1)
      SessionInfo("ada", isAdmin = true)
    }
    assertEquals(NativeConfirmResult.Confirmed("ada", "new"), app.confirm(passkey))
    assertEquals("new", app.held?.authToken)
  }

  private val changes =
    mapOf(
      "signed out" to null,
      "another account" to CredentialsManager.Credentials(server, "bob", "bobs"),
      "another server" to CredentialsManager.Credentials("https://other.example", "ada", "old"),
    )

  @Test
  fun `nothing is asked for while signed out`() = runTest {
    app.held = null
    assertEquals(failed("failed", CONFIRM_ACCOUNT_CHANGED_MESSAGE), app.confirm(passkey))
    assertEquals(failed("failed", CONFIRM_ACCOUNT_CHANGED_MESSAGE), app.confirm(google))
    assertEquals(emptyList<String>(), app.log)
  }

  @Test
  fun `the app changed account or server while the passkey was out - nothing is stored or sent there`() = runTest {
    for ((name, change) in changes) {
      app.held = CredentialsManager.Credentials(server, "ada", "old")
      app.passkeyLogin = {
        app.held = change
        PasskeyLoginResult.Success("ada", "new")
      }
      assertEquals(name, failed("failed", CONFIRM_ACCOUNT_CHANGED_MESSAGE), app.confirm(passkey))
      assertEquals(name, change, app.held)
    }
    nothingStored()
    coVerify(exactly = 0) { app.api.sessionInfo(any(), any()) }
  }

  @Test
  fun `the app changed account or server while the server checked the session - nothing is stored`() = runTest {
    for ((name, change) in changes) {
      app.held = CredentialsManager.Credentials(server, "ada", "old")
      coEvery { app.api.sessionInfo(server, "new") } answers {
        app.held = change
        SessionInfo("ada", isAdmin = false)
      }
      assertEquals(name, failed("failed", CONFIRM_ACCOUNT_CHANGED_MESSAGE), app.confirm(passkey))
      assertEquals(name, change, app.held)
    }
    nothingStored()
    coVerify(exactly = 0) { app.api.sessionInfo("https://other.example", any()) }
  }

  @Test
  fun `the app changed account or server while the browser was open - the code is not used`() = runTest {
    for ((name, change) in changes - "signed out") {
      app.held = CredentialsManager.Credentials(server, "ada", "old")
      val result = confirmWithProvider(OidcCallback.Code("c")) { app.held = change }
      assertEquals(name, failed("failed", CONFIRM_ACCOUNT_CHANGED_MESSAGE), result)
    }
    nothingStored()
    coVerify(exactly = 0) { app.api.oidcExchange(any(), any(), any()) }
  }

  @Test
  fun `signed out while the browser was open - the code goes nowhere, and the request ends`() = runTest {
    val result = confirmWithProvider(OidcCallback.Code("c")) { app.held = null }
    assertEquals(failed("failed", OIDC_NOT_STARTED_MESSAGE), result)
    assertNull(OidcLogin.callback.value)
    nothingStored()
    nothingLeft()
  }

  @Test
  fun `a login or a link started meanwhile ends the confirmation, and gets its own answer`() = runTest {
    for (intent in listOf(OidcIntent.Login, OidcIntent.Link)) {
      val result = async { app.confirm(google) }
      runCurrent()
      val newer = OidcLogin.pending.start(server, "newer", intent)
      runCurrent()
      assertTrue("$intent", result.isCompleted)
      assertEquals("$intent", failed("failed", OIDC_NOT_STARTED_MESSAGE), result.await())
      assertEquals("$intent", newer, OidcLogin.pending.peek())
    }
    OidcLogin.deliver(OidcCallback.LinkCode("l"), signedIn = true)
    assertEquals(OidcCallback.LinkCode("l"), OidcLogin.linkCallback.value)
    assertEquals("newer", OidcLogin.takeForLink()?.verifier)
    coVerify(exactly = 0) { app.api.oidcExchange(any(), any(), any()) }
  }

  @Test
  fun `a browser that never comes back ends the request with the flow`() = runTest {
    val result = async { app.confirm(google) }
    advanceTimeBy(OIDC_PENDING_TTL_MS - 1)
    assertTrue(result.isActive)
    advanceTimeBy(2)
    assertEquals(failed("failed", OIDC_NOT_STARTED_MESSAGE), result.await())
    nothingLeft()
  }

  @Test
  fun `a second request replaces the first, and only the second reads the code that comes`() = runTest {
    val ask = latestConfirm(backgroundScope) { app.confirm(it) }
    ask(google) { app.log += "reply $it" }
    runCurrent()
    ask(google.copy(id = "r2")) { app.log += "reply $it" }
    runCurrent()
    OidcLogin.deliver(OidcCallback.Code("c"), signedIn = true)
    runCurrent()
    assertEquals(
      listOf(
        "open https://provider.example/1",
        """reply {"id":"r1","error":{"code":"replaced","message":"Another sign-in was started."}}""",
        "open https://provider.example/2",
        "exchange c verifier-2",
        "store new for ada at $server",
        """reply {"id":"r2","token":"new","username":"ada"}""",
      ),
      app.log,
    )
    nothingLeft()
  }

  @Test
  fun `a code for a request that has ended is never read by the next`() = runTest {
    val early = launch { app.confirm(google) }
    runCurrent()
    early.cancel()
    runCurrent()
    OidcLogin.deliver(OidcCallback.Code("stale"), signedIn = true)
    nothingLeft()

    val late = launch { app.confirm(google) }
    runCurrent()
    OidcLogin.deliver(OidcCallback.Code("stale"), signedIn = true)
    late.cancel()
    runCurrent()
    nothingLeft()

    assertEquals(NativeConfirmResult.Confirmed("ada", "new"), confirmWithProvider(OidcCallback.Code("own")))
    assertEquals(listOf("exchange own verifier-3"), app.log.filter { it.startsWith("exchange") })
  }

  @Test
  fun `a request that ended while the server checked the session stores nothing`() = runTest {
    val checked = CompletableDeferred<Job>()
    coEvery { app.api.sessionInfo(server, "new") } coAnswers {
      checked.await().cancel()
      SessionInfo("ada", isAdmin = false)
    }
    val job = launch { app.log += "answer ${app.confirm(passkey)}" }
    checked.complete(job)
    job.join()
    assertTrue(job.isCancelled)
    assertEquals(emptyList<String>(), app.log)
  }
}
