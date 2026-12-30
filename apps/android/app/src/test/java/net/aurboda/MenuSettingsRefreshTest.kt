package net.aurboda

import android.content.Context
import androidx.test.core.app.ApplicationProvider
import io.ktor.client.HttpClient
import io.ktor.client.engine.mock.MockEngine
import io.ktor.client.engine.mock.respond
import io.ktor.client.plugins.contentnegotiation.ContentNegotiation
import io.ktor.http.HttpHeaders
import io.ktor.http.headersOf
import io.ktor.serialization.kotlinx.json.json
import java.io.IOException
import kotlinx.coroutines.CompletableDeferred
import kotlinx.coroutines.channels.Channel
import kotlinx.coroutines.launch
import kotlinx.coroutines.test.runTest
import net.aurboda.api.menu.defaultAppTabs
import org.junit.Assert.assertEquals
import org.junit.Assert.assertNull
import org.junit.Test
import org.junit.runner.RunWith
import org.robolectric.RobolectricTestRunner
import org.robolectric.annotation.Config

@RunWith(RobolectricTestRunner::class)
@Config(sdk = [34], application = android.app.Application::class)
class MenuSettingsRefreshTest {
    private val context: Context = ApplicationProvider.getApplicationContext()
    private val anna = CredentialsManager.Credentials("https://aurboda.example", "anna", "token")
    private val bo = anna.copy(username = "bo")
    private var signedIn = anna

    private val state =
        AppState(context = context, initialScreen = AppScreen.Main, storedCredentials = { signedIn })

    /** The requests that wait for an answer: the test completes each with the place its settings have on the bar. */
    private val requests = Channel<CompletableDeferred<String>>(Channel.UNLIMITED)

    private val http =
        HttpClient(
            MockEngine {
                val place = CompletableDeferred<String>()
                requests.send(place)
                respond(
                    content = """{"success":true,"app_tabs":["${place.await()}"],"hidden_pages":[],"pinned_pages":[]}""",
                    headers = headersOf(HttpHeaders.ContentType, "application/json"),
                )
            },
        ) { install(ContentNegotiation) { json(appJson) } }

    private val strength = MainTab.Place(MoreDestination.Web("/strength"))

    private fun stored(account: CredentialsManager.Credentials) = MenuSettingsStore.load(context, account)?.appTabs

    @Test
    fun `an answer is shown and kept for the account, and the first one says where the app opens`() = runTest {
        val refresh = launch { state.refreshMenuSettings(http) }
        requests.receive().complete("/strength")
        refresh.join()
        assertEquals(listOf("/strength"), state.appTabs)
        assertEquals(listOf("/strength"), stored(anna))
        assertEquals(strength, state.currentTab)
    }

    @Test
    fun `an answer that comes after a failed first read changes the bar and not the page`() = runTest {
        val opened = state.currentTab
        val failing = launch { state.refreshMenuSettings(http) }
        requests.receive().completeExceptionally(IOException("offline"))
        failing.join()
        val refresh = launch { state.refreshMenuSettings(http) }
        requests.receive().complete("/strength")
        refresh.join()
        assertEquals(listOf("/strength"), state.appTabs)
        assertEquals(opened, state.currentTab)
    }

    @Test
    fun `an answer that a later one overtook is neither shown nor kept`() = runTest {
        val early = launch { state.refreshMenuSettings(http) }
        val earlyRequest = requests.receive()
        val late = launch { state.refreshMenuSettings(http) }
        requests.receive().complete("/strength")
        late.join()
        earlyRequest.complete("/meals")
        early.join()
        assertEquals(listOf("/strength"), state.appTabs)
        assertEquals(listOf("/strength"), stored(anna))
    }

    @Test
    fun `an answer for an account that is no longer signed in is neither shown nor kept`() = runTest {
        val refresh = launch { state.refreshMenuSettings(http) }
        val request = requests.receive()
        signedIn = bo
        request.complete("/strength")
        refresh.join()
        assertEquals(defaultAppTabs, state.appTabs)
        assertNull(stored(anna))
        assertNull(stored(bo))
    }

    @Test
    fun `a failed read of an account that is no longer signed in does not count as the first of the next one`() = runTest {
        val failing = launch { state.refreshMenuSettings(http) }
        val request = requests.receive()
        signedIn = bo
        request.completeExceptionally(IOException("offline"))
        failing.join()
        val refresh = launch { state.refreshMenuSettings(http) }
        requests.receive().complete("/strength")
        refresh.join()
        assertEquals(strength, state.currentTab)
    }

    @Test
    fun `an answer still counts when the token was renewed meanwhile`() = runTest {
        val refresh = launch { state.refreshMenuSettings(http) }
        val request = requests.receive()
        signedIn = anna.copy(authToken = "renewed", tokenRenewedAt = 1)
        request.complete("/strength")
        refresh.join()
        assertEquals(listOf("/strength"), state.appTabs)
        assertEquals(listOf("/strength"), stored(anna))
    }
}
