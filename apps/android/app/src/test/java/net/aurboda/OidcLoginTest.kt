package net.aurboda

import android.net.Uri
import kotlinx.coroutines.ExperimentalCoroutinesApi
import kotlinx.coroutines.async
import kotlinx.coroutines.test.runTest
import org.junit.Assert.assertEquals
import org.junit.Assert.assertFalse
import org.junit.Assert.assertNull
import org.junit.Assert.assertTrue
import org.junit.Before
import org.junit.Test
import org.junit.runner.RunWith
import org.robolectric.RobolectricTestRunner
import org.robolectric.annotation.Config

@RunWith(RobolectricTestRunner::class)
@Config(sdk = [34], application = android.app.Application::class)
@OptIn(ExperimentalCoroutinesApi::class)
class OidcLoginTest {
    @Before
    fun clearOidcLogin() {
        OidcLogin.consumeCallback()
        OidcLogin.consumeLinkCallback()
        OidcLogin.confirmCallback.value?.let { OidcLogin.endConfirm(it.flow) }
        OidcLogin.pending.take()
    }

    @Test
    fun `a link code while signed in goes to the link handler, not the login screen`() {
        OidcLogin.pending.start("https://aurboda.example", "verifier", OidcIntent.Link)
        OidcLogin.deliver(OidcCallback.LinkCode("l"), signedIn = true)
        assertEquals(OidcCallback.LinkCode("l"), OidcLogin.linkCallback.value)
        assertNull(OidcLogin.callback.value)
        assertEquals(OidcIntent.Link, OidcLogin.pending.take()?.intent)
    }

    @Test
    fun `a link code while signed out is dropped with the pending flow`() {
        OidcLogin.pending.start("https://aurboda.example", "verifier", OidcIntent.Link)
        OidcLogin.deliver(OidcCallback.LinkCode("l"), signedIn = false)
        assertNull(OidcLogin.linkCallback.value)
        assertNull(OidcLogin.callback.value)
        assertNull(OidcLogin.pending.take())
    }

    @Test
    fun `routing while signed in sends only a link's answer to the link handler`() {
        val callbacks =
            listOf(
                OidcCallback.Code("c"),
                OidcCallback.SignupCode("s"),
                OidcCallback.LinkCode("l"),
                OidcCallback.Failure("failed"),
            )
        for (pending in listOf(OidcIntent.Login, OidcIntent.Link, null)) {
            for (callback in callbacks) {
                val expected =
                    when {
                        callback is OidcCallback.LinkCode -> OidcCallbackRoute.Link
                        callback is OidcCallback.Failure && pending == OidcIntent.Link -> OidcCallbackRoute.Link
                        else -> OidcCallbackRoute.Drop
                    }
                assertEquals("$callback, pending $pending", expected, routeOidcCallback(callback, true, pending))
            }
        }
    }

    @Test
    fun `routing while signed out sends all but a link code to the login screen`() {
        for (pending in listOf(OidcIntent.Login, OidcIntent.Link, null)) {
            assertEquals(OidcCallbackRoute.LoginScreen, routeOidcCallback(OidcCallback.Code("c"), false, pending))
            assertEquals(OidcCallbackRoute.LoginScreen, routeOidcCallback(OidcCallback.SignupCode("s"), false, pending))
            assertEquals(OidcCallbackRoute.LoginScreen, routeOidcCallback(OidcCallback.Failure("x"), false, pending))
            assertEquals(OidcCallbackRoute.Drop, routeOidcCallback(OidcCallback.LinkCode("l"), false, pending))
        }
    }

    @Test
    fun `where a callback goes while a confirmation is pending`() {
        val table =
            listOf(
                Triple(OidcCallback.Code("c"), OidcCallbackRoute.Confirm, OidcCallbackRoute.Drop),
                Triple(OidcCallback.SignupCode("s"), OidcCallbackRoute.Confirm, OidcCallbackRoute.Drop),
                Triple(OidcCallback.Failure("not_linked"), OidcCallbackRoute.Confirm, OidcCallbackRoute.Drop),
                Triple(OidcCallback.LinkCode("l"), OidcCallbackRoute.Link, OidcCallbackRoute.Drop),
            )
        for ((callback, signedIn, signedOut) in table) {
            assertEquals("$callback", signedIn, routeOidcCallback(callback, true, OidcIntent.Confirm))
            assertEquals("$callback, signed out", signedOut, routeOidcCallback(callback, false, OidcIntent.Confirm))
        }
    }

    @Test
    fun `the answer to a confirmation is kept with its flow, for that request alone`() {
        val flow = OidcLogin.pending.start("https://aurboda.example", "verifier", OidcIntent.Confirm)
        OidcLogin.deliver(OidcCallback.Code("c"), signedIn = true)
        assertEquals(OidcConfirmAnswer(flow, OidcCallback.Code("c")), OidcLogin.confirmCallback.value)
        assertNull(OidcLogin.callback.value)
        assertNull(OidcLogin.linkCallback.value)

        OidcLogin.deliver(OidcCallback.Code("a second one"), signedIn = true)
        assertEquals(OidcConfirmAnswer(flow, OidcCallback.Code("c")), OidcLogin.confirmCallback.value)

        OidcLogin.endConfirm(flow)
        assertNull(OidcLogin.confirmCallback.value)
    }

    @Test
    fun `a confirmation takes what another sign-in brings back as its answer, and not a link code`() {
        for (callback in listOf(OidcCallback.Code("other"), OidcCallback.SignupCode("s"), OidcCallback.Failure("failed"))) {
            OidcLogin.pending.start("https://aurboda.example", "an earlier one", OidcIntent.Confirm)
            val flow = OidcLogin.pending.start("https://aurboda.example", "verifier", OidcIntent.Confirm)
            OidcLogin.deliver(OidcCallback.LinkCode("l"), signedIn = true)
            assertEquals("$callback", flow, OidcLogin.pending.peek())
            OidcLogin.deliver(callback, signedIn = true)
            assertEquals(OidcConfirmAnswer(flow, callback), OidcLogin.confirmCallback.value)
            assertNull("$callback", OidcLogin.pending.peek())
        }
    }

    @Test
    fun `ending a confirmation leaves the flow and the answer of a newer one`() {
        val first = OidcLogin.pending.start("https://aurboda.example", "first", OidcIntent.Confirm)
        val second = OidcLogin.pending.start("https://aurboda.example", "second", OidcIntent.Confirm)
        OidcLogin.endConfirm(first)
        assertEquals(second, OidcLogin.pending.peek())
        OidcLogin.deliver(OidcCallback.Code("c"), signedIn = true)
        OidcLogin.endConfirm(first)
        assertEquals(OidcConfirmAnswer(second, OidcCallback.Code("c")), OidcLogin.confirmCallback.value)
    }

    @Test
    fun `whoever waits for a confirmation gets only the answer to its own flow`() = runTest {
        val first = OidcLogin.pending.start("https://aurboda.example", "first", OidcIntent.Confirm)
        val older = async { OidcLogin.awaitConfirm(first) }
        testScheduler.runCurrent()
        val second = OidcLogin.pending.start("https://aurboda.example", "second", OidcIntent.Confirm)
        OidcLogin.deliver(OidcCallback.Code("c"), signedIn = true)
        assertNull(older.await())
        assertEquals(OidcCallback.Code("c"), OidcLogin.awaitConfirm(second))
        assertEquals(0L, testScheduler.currentTime)
    }

    @Test
    fun `an answer after the confirmation has ended is dropped`() {
        val flow = OidcLogin.pending.start("https://aurboda.example", "verifier", OidcIntent.Confirm)
        OidcLogin.endConfirm(flow)
        for (callback in listOf(OidcCallback.Code("c"), OidcCallback.SignupCode("s"), OidcCallback.Failure("failed"))) {
            OidcLogin.deliver(callback, signedIn = true)
            assertNull("$callback", OidcLogin.confirmCallback.value)
            assertNull("$callback", OidcLogin.callback.value)
        }
    }

    @Test
    fun `a code while a login or a link is pending does not go to a confirmation`() {
        for (intent in listOf(OidcIntent.Login, OidcIntent.Link)) {
            OidcLogin.pending.start("https://aurboda.example", "verifier", intent)
            OidcLogin.deliver(OidcCallback.Code("c"), signedIn = true)
            assertNull("$intent", OidcLogin.confirmCallback.value)
        }
    }

    @Test
    fun `a callback while signed out ends a pending confirmation and does not reach the login screen`() {
        for (callback in listOf(OidcCallback.Code("c"), OidcCallback.LinkCode("l"), OidcCallback.Failure("failed"))) {
            OidcLogin.pending.start("https://aurboda.example", "verifier", OidcIntent.Confirm)
            OidcLogin.deliver(callback, signedIn = false)
            assertNull("$callback", OidcLogin.callback.value)
            assertNull("$callback", OidcLogin.confirmCallback.value)
            assertNull("$callback", OidcLogin.pending.take())
        }
    }

    @Test
    fun `a stray link code takes a link or a login with it, and leaves a confirmation in progress`() {
        OidcLogin.pending.start("https://aurboda.example", "link", OidcIntent.Link)
        assertEquals("link", OidcLogin.takeForLink()?.verifier)
        OidcLogin.pending.start("https://aurboda.example", "login", OidcIntent.Login)
        assertEquals("login", OidcLogin.takeForLink()?.verifier)
        assertNull(OidcLogin.takeForLink())

        val flow = OidcLogin.pending.start("https://aurboda.example", "confirm", OidcIntent.Confirm)
        OidcLogin.deliver(OidcCallback.LinkCode("l"), signedIn = true)
        assertEquals(OidcCallback.LinkCode("l"), OidcLogin.linkCallback.value)
        assertNull(OidcLogin.takeForLink())
        assertEquals(flow, OidcLogin.pending.peek())
    }

    @Test
    fun `peekIntent does not clear the pending flow and expires with it`() {
        var clock = 0L
        val holder = PendingOidcLoginHolder(now = { clock })
        assertNull(holder.peekIntent())
        holder.start("https://aurboda.example", "verifier", OidcIntent.Link)
        assertEquals(OidcIntent.Link, holder.peekIntent())
        assertEquals(OidcIntent.Link, holder.peekIntent())
        clock = OIDC_PENDING_TTL_MS + 1
        assertNull(holder.peekIntent())
    }

    @Test
    fun `the settings page path says how a link ended`() {
        assertEquals("/settings?oidc=linked#sign-in-providers", linkSettingsPath(null))
        assertEquals("/settings?oidc_error=expired#sign-in-providers", linkSettingsPath("expired"))
        assertEquals("/settings?oidc_error=failed#sign-in-providers", linkSettingsPath("x&next=/evil#y"))
        assertEquals("/settings?oidc_error=failed#sign-in-providers", linkSettingsPath(""))
    }

    @Test
    fun `a callback with a signup or link code is a SignupCode or LinkCode`() {
        assertEquals(
            OidcCallback.SignupCode("s-1"),
            parseOidcCallback(Uri.parse("net.aurboda.oidc://callback?signup_code=s-1")),
        )
        assertEquals(
            OidcCallback.LinkCode("l-1"),
            parseOidcCallback(Uri.parse("net.aurboda.oidc://callback?link_code=l-1")),
        )
        assertNull(parseOidcCallback(Uri.parse("net.aurboda.oidc://callback?link_code=")))
    }

    @Test
    fun `a callback while signed in is dropped with the pending sign-in`() {
        OidcLogin.pending.start("https://aurboda.example", "verifier")
        OidcLogin.deliver(OidcCallback.Code("c"), signedIn = true)
        assertNull(OidcLogin.callback.value)
        assertNull(OidcLogin.pending.take())
    }

    @Test
    fun `a stray login callback while signed in leaves a link in progress alone`() {
        for (callback in listOf(OidcCallback.Code("c"), OidcCallback.SignupCode("s"))) {
            OidcLogin.pending.start("https://aurboda.example", "link-verifier", OidcIntent.Link)
            OidcLogin.deliver(callback, signedIn = true)
            assertNull(OidcLogin.callback.value)
            assertNull(OidcLogin.linkCallback.value)
            assertEquals("$callback", "link-verifier", OidcLogin.pending.take()?.verifier)
        }
    }

    @Test
    fun `dropsPendingFlow drops a pending login or none, and a link only with a link code`() {
        val strays = listOf(OidcCallback.Code("c"), OidcCallback.SignupCode("s"), OidcCallback.Failure("failed"))
        for (callback in strays) {
            assertTrue("$callback", dropsPendingFlow(callback, OidcIntent.Login))
            assertTrue("$callback", dropsPendingFlow(callback, null))
            assertFalse("$callback", dropsPendingFlow(callback, OidcIntent.Link))
        }
        assertTrue(dropsPendingFlow(OidcCallback.LinkCode("l"), OidcIntent.Link))
        for (callback in strays + OidcCallback.LinkCode("l")) {
            assertFalse("$callback", dropsPendingFlow(callback, OidcIntent.Confirm))
        }
    }

    @Test
    fun `a callback while signed out waits for the login screen`() {
        OidcLogin.deliver(OidcCallback.Failure("failed"), signedIn = false)
        assertEquals(OidcCallback.Failure("failed"), OidcLogin.callback.value)
    }

    @Test
    fun `a callback with a code is a Code`() {
        assertEquals(
            OidcCallback.Code("abc-123_x"),
            parseOidcCallback(Uri.parse("net.aurboda.oidc://callback?code=abc-123_x")),
        )
    }

    @Test
    fun `a callback with an error is a Failure`() {
        assertEquals(
            OidcCallback.Failure("not_linked"),
            parseOidcCallback(Uri.parse("net.aurboda.oidc://callback?error=not_linked")),
        )
    }

    @Test
    fun `a callback with neither parameter is null`() {
        assertNull(parseOidcCallback(Uri.parse("net.aurboda.oidc://callback")))
        assertNull(parseOidcCallback(Uri.parse("net.aurboda.oidc://callback?code=")))
        assertTrue(isOidcCallbackUri(Uri.parse("net.aurboda.oidc://callback")))
    }

    @Test
    fun `another scheme or host is not a callback`() {
        for (uri in listOf(
            "https://callback?code=abc",
            "https://aurboda.net/login/oidc?code=abc",
            "net.aurboda.oidc://other?code=abc",
            "net.aurboda.other://callback?code=abc",
            "mailto:someone@example.com",
        )) {
            assertNull(uri, parseOidcCallback(Uri.parse(uri)))
            assertFalse(uri, isOidcCallbackUri(Uri.parse(uri)))
        }
    }

    @Test
    fun `every error code has the web login page's sentence, and not_linked and signup_closed the app's`() {
        assertEquals(
            "That sign-in is already linked to another account here.",
            oidcErrorMessage("already_linked"),
        )
        assertEquals(
            "That account is not allowed here: its email is not verified, or not in a domain this server accepts.",
            oidcErrorMessage("domain_not_allowed"),
        )
        assertEquals(
            "The sign-in took too long or was already used. Please try again.",
            oidcErrorMessage("expired"),
        )
        assertEquals("The sign-in did not succeed. Please try again.", oidcErrorMessage("failed"))
        assertEquals(
            "An account here already has that email address. Log in to it, then link this sign-in under " +
                "Settings → Linked sign-in providers.",
            oidcErrorMessage("email_in_use"),
        )
        assertEquals(
            "No Aurboda account is linked to this sign-in, and this provider does not create new accounts " +
                "here. Sign in another way and link it under Settings.",
            oidcErrorMessage("not_linked"),
        )
        assertEquals(
            "No account is linked to that sign-in, and new accounts cannot be created here right now. " +
                "With an invitation link, use Create an account.",
            oidcErrorMessage("signup_closed"),
        )
    }

    @Test
    fun `an unknown error code falls back to the failed sentence`() {
        assertEquals("The sign-in did not succeed. Please try again.", oidcErrorMessage("something_new"))
    }

    @Test
    fun `the pending login is taken once`() {
        val holder = PendingOidcLoginHolder(now = { 1_000L })
        assertNull(holder.take())
        holder.start("https://aurboda.example", "verifier")
        assertEquals(
            PendingOidcLogin("https://aurboda.example", "verifier", 1_000L, OidcIntent.Login),
            holder.take(),
        )
        assertNull(holder.take())
    }

    @Test
    fun `the pending login expires after ten minutes`() {
        var clock = 0L
        val holder = PendingOidcLoginHolder(now = { clock })

        holder.start("https://aurboda.example", "verifier")
        clock = OIDC_PENDING_TTL_MS
        assertEquals("verifier", holder.take()?.verifier)

        holder.start("https://aurboda.example", "verifier")
        clock += OIDC_PENDING_TTL_MS + 1
        assertNull(holder.take())
    }

    @Test
    fun `a newer start replaces the pending login`() {
        val holder = PendingOidcLoginHolder(now = { 0L })
        holder.start("https://one.example", "first")
        holder.start("https://two.example", "second")
        assertEquals(PendingOidcLogin("https://two.example", "second", 0L, OidcIntent.Login), holder.take())
    }
}
