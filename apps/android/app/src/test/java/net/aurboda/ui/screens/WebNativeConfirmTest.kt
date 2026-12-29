package net.aurboda.ui.screens

import kotlinx.coroutines.CompletableDeferred
import kotlinx.coroutines.ExperimentalCoroutinesApi
import kotlinx.coroutines.Job
import kotlinx.coroutines.cancel
import kotlinx.coroutines.plus
import kotlinx.coroutines.test.TestScope
import kotlinx.coroutines.test.runCurrent
import kotlinx.coroutines.test.runTest
import kotlinx.serialization.json.Json
import kotlinx.serialization.json.JsonObject
import kotlinx.serialization.json.JsonPrimitive
import kotlinx.serialization.json.jsonObject
import net.aurboda.NativeConfirmResult
import org.junit.Assert.assertEquals
import org.junit.Assert.assertNull
import org.junit.Test

@OptIn(ExperimentalCoroutinesApi::class)
class WebNativeConfirmTest {
    private val base = "https://aurboda.example"
    private val passkey = """{"id":"r1","method":"passkey"}"""

    private fun request(data: String?, sourceOrigin: String = base, isMainFrame: Boolean = true): NativeConfirmRequest? =
        nativeConfirmRequest(data, sourceOrigin, isMainFrame, base)

    private fun provider(id: String = "r1", providerId: String = "google", hint: String? = null): String =
        JsonObject(
            buildMap {
                put("id", JsonPrimitive(id))
                put("method", JsonPrimitive("provider"))
                put("provider_id", JsonPrimitive(providerId))
                if (hint != null) put("login_hint", JsonPrimitive(hint))
            },
        ).toString()

    @Test
    fun `reads a request for a passkey`() {
        assertEquals(NativeConfirmRequest.Passkey("r1"), request(passkey))
        val uuid = "3f2b7c1e-8a4d-4e5f-9b6a-0c1d2e3f4a5b"
        assertEquals(NativeConfirmRequest.Passkey(uuid), request("""{"id":"$uuid","method":"passkey"}"""))
    }

    @Test
    fun `reads a request for a provider, with the email when there is one`() {
        assertEquals(NativeConfirmRequest.Provider("r1", "google"), request(provider()))
        assertEquals(
            NativeConfirmRequest.Provider("r1", "work-sso", "ada@example.org"),
            request(provider(providerId = "work-sso", hint = " ada@example.org ")),
        )
        assertEquals(NativeConfirmRequest.Provider("r1", "google"), request(provider(hint = " ")))
        assertEquals(
            NativeConfirmRequest.Provider("r1", "google"),
            request("""{"id":"r1","method":"provider","provider_id":"google","login_hint":null}"""),
        )
    }

    @Test
    fun `refuses a message from a sub-frame or another origin`() {
        for (data in listOf(passkey, provider())) {
            assertNull(request(data, isMainFrame = false))
            assertNull(request(data, sourceOrigin = "https://evil.example"))
            assertNull(request(data, sourceOrigin = "http://aurboda.example"))
        }
    }

    @Test
    fun `refuses a bad request id`() {
        for (id in listOf("", "a".repeat(65), "r 1", "r/1", "r.1", "<x>")) {
            assertNull(id, request(provider(id = id)))
            assertNull(id, request("""{"id":"$id","method":"passkey"}"""))
        }
        assertNull(request("""{"id":7,"method":"passkey"}"""))
        assertNull(request("""{"method":"passkey"}"""))
    }

    @Test
    fun `refuses a bad provider id or email`() {
        for (providerId in listOf("", "g", "Google", "../x", "google/start", "a".repeat(32))) {
            assertNull(providerId, request(provider(providerId = providerId)))
        }
        assertNull(request("""{"id":"r1","method":"provider"}"""))
        assertNull(request("""{"id":"r1","method":"provider","provider_id":7}"""))
        assertNull(request(provider(hint = "a".repeat(255))))
        assertNull(request("""{"id":"r1","method":"provider","provider_id":"google","login_hint":7}"""))
    }

    @Test
    fun `refuses an unknown method and anything that is not such an object`() {
        assertNull(request("""{"id":"r1","method":"password"}"""))
        assertNull(request("""{"id":"r1"}"""))
        assertNull(request("""{"id":"r1","method":["passkey"]}"""))
        assertNull(request(null))
        assertNull(request("not json"))
        assertNull(request("""["r1","passkey"]"""))
    }

    @Test
    fun `answers with the token and its account, or with the code and message of what went wrong`() {
        assertEquals(
            Json.parseToJsonElement("""{"id":"r1","token":"t","username":"ada"}"""),
            Json.parseToJsonElement(nativeConfirmReply("r1", NativeConfirmResult.Confirmed("ada", "t"))),
        )
        assertEquals(
            Json.parseToJsonElement("""{"id":"r1","error":{"code":"failed","message":"No \"luck\"\nhere"}}"""),
            Json.parseToJsonElement(nativeConfirmReply("r1", NativeConfirmResult.Failed("failed", "No \"luck\"\nhere"))),
        )
        assertEquals(
            Json.parseToJsonElement("""{"id":"r1","error":{"code":"other_account","message":"m","username":"bob"}}"""),
            Json.parseToJsonElement(nativeConfirmReply("r1", NativeConfirmResult.Failed("other_account", "m", "bob"))),
        )
    }

    /** The replies in the order they came, as the request's id with its token or error code. */
    private class Page {
        val replies = mutableListOf<Pair<String, String>>()

        fun reply(json: String) {
            val message = Json.parseToJsonElement(json).jsonObject
            val outcome = message["token"] ?: message["error"]!!.jsonObject["code"]!!
            replies += (message["id"] as JsonPrimitive).content to (outcome as JsonPrimitive).content
        }
    }

    private fun TestScope.asker(answers: Map<String, CompletableDeferred<NativeConfirmResult>>, page: Page) =
        latestConfirm(backgroundScope) { request -> answers.getValue(request.id).await() }.let { ask ->
            { id: String ->
                ask(NativeConfirmRequest.Passkey(id), page::reply)
                runCurrent()
            }
        }

    @Test
    fun `a new request ends the one before, and each is answered once`() = runTest {
        val answers = listOf("r1", "r2").associateWith { CompletableDeferred<NativeConfirmResult>() }
        val page = Page()
        val ask = asker(answers, page)
        ask("r1")
        assertEquals(emptyList<Any>(), page.replies)
        ask("r2")
        assertEquals(listOf("r1" to "replaced"), page.replies)
        answers.getValue("r1").complete(NativeConfirmResult.Confirmed("ada", "t1"))
        runCurrent()
        answers.getValue("r2").complete(NativeConfirmResult.Confirmed("ada", "t2"))
        runCurrent()
        assertEquals(listOf("r1" to "replaced", "r2" to "t2"), page.replies)
    }

    @Test
    fun `a request that was answered is not answered again by the next`() = runTest {
        val answers = listOf("r1", "r2").associateWith { CompletableDeferred<NativeConfirmResult>() }
        val page = Page()
        val ask = asker(answers, page)
        ask("r1")
        answers.getValue("r1").complete(NativeConfirmResult.Failed("cancelled", "m"))
        runCurrent()
        ask("r2")
        assertEquals(listOf("r1" to "cancelled"), page.replies)
    }

    @Test
    fun `a page that is gone gets no answer`() = runTest {
        val screen = backgroundScope + Job()
        val answer = CompletableDeferred<NativeConfirmResult>()
        val page = Page()
        latestConfirm(screen) { answer.await() }(NativeConfirmRequest.Passkey("r1"), page::reply)
        runCurrent()
        screen.cancel()
        answer.complete(NativeConfirmResult.Confirmed("ada", "t"))
        runCurrent()
        assertEquals(emptyList<Any>(), page.replies)
    }

    @Test
    fun `the object name matches the one the web app posts to`() {
        assertEquals("AurbodaConfirm", NATIVE_CONFIRM_BRIDGE)
    }
}
