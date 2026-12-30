package net.aurboda

import io.ktor.client.HttpClient
import io.ktor.client.engine.mock.MockEngine
import io.ktor.client.engine.mock.respond
import io.ktor.client.plugins.contentnegotiation.ContentNegotiation
import io.ktor.http.HttpHeaders
import io.ktor.http.HttpStatusCode
import io.ktor.http.headersOf
import io.ktor.serialization.kotlinx.json.json
import kotlinx.coroutines.test.runTest
import org.junit.Assert.assertEquals
import org.junit.Assert.assertNull
import org.junit.Test
import org.junit.runner.RunWith
import org.robolectric.RobolectricTestRunner
import org.robolectric.annotation.Config

// Robolectric only for android.util.Log.
@RunWith(RobolectricTestRunner::class)
@Config(sdk = [34], application = android.app.Application::class)
class MenuSettingsApiTest {
    private val api = "https://aurboda.net/api"

    private fun client(
        seen: MutableList<Pair<String, String?>>,
        handler: (url: String) -> Pair<HttpStatusCode, String>,
    ): HttpClient =
        HttpClient(
            MockEngine { request ->
                val url = request.url.toString()
                seen += url to request.headers[HttpHeaders.Authorization]
                val (status, body) = handler(url)
                respond(content = body, status = status, headers = headersOf(HttpHeaders.ContentType, "application/json"))
            },
        ) { install(ContentNegotiation) { json(appJson) } }

    private val fullSettings =
        """{"success":true,"birth_date":"1980-01-01","calendars":[],"dashboard":null,
           "goals":[{"goal_type":"metric","id":"a0000001-0000-4000-8000-000000000001","metric":"hr_zone_2_sec","min":9000,"window":"7d"}],
           "hr_zone_start":{"1":100,"2":120,"3":140,"4":160,"5":180},"hr_zone_start_source":"default",
           "app_tabs":["/meals","app:sync"],"hidden_pages":["/meals"],"is_admin":true,"item_icons":{},"pinned_pages":["/feed","/goals"],"rescue_time_key":"secret",
           "garmin_connected":false,"oura_connected":false,"strava_connected":false}"""

    @Test
    fun `reads the menu settings with the token`() = runTest {
        val seen = mutableListOf<Pair<String, String?>>()
        val http = client(seen) {
            HttpStatusCode.OK to
                """{"success":true,"app_tabs":["/meals","app:sync"],"hidden_pages":["/meals"],"is_admin":true,"pinned_pages":["/feed","/goals"]}"""
        }
        assertEquals(
            MenuSettings(
                hiddenPages = listOf("/meals"),
                isAdmin = true,
                pinnedPages = listOf("/feed", "/goals"),
                appTabs = listOf("/meals", "app:sync"),
            ),
            fetchMenuSettings(http, api, "tok"),
        )
        assertEquals(listOf("$api/user/settings/menu" to "Bearer tok"), seen)
    }

    @Test
    fun `a server from before pinning has no pinned pages`() = runTest {
        val seen = mutableListOf<Pair<String, String?>>()
        val http = client(seen) { HttpStatusCode.OK to """{"success":true,"hidden_pages":["/meals"],"is_admin":true}""" }
        assertEquals(
            MenuSettings(hiddenPages = listOf("/meals"), isAdmin = true, pinnedPages = emptyList()),
            fetchMenuSettings(http, api, "tok"),
        )
    }

    @Test
    fun `a server from before the tabs could be chosen has the usual ones`() = runTest {
        val seen = mutableListOf<Pair<String, String?>>()
        val http = client(seen) {
            HttpStatusCode.OK to """{"success":true,"hidden_pages":[],"is_admin":false,"pinned_pages":[]}"""
        }
        assertEquals(listOf("/", "/add", "/feed", "app:sync"), fetchMenuSettings(http, api, "tok")?.appTabs)
    }

    @Test
    fun `an empty choice of tabs stays empty`() = runTest {
        val seen = mutableListOf<Pair<String, String?>>()
        val http = client(seen) { HttpStatusCode.OK to """{"success":true,"app_tabs":[]}""" }
        assertEquals(emptyList<String>(), fetchMenuSettings(http, api, "tok")?.appTabs)
    }

    @Test
    fun `a server without the menu route answers through the full settings`() = runTest {
        val seen = mutableListOf<Pair<String, String?>>()
        val http = client(seen) { url ->
            if (url.endsWith("/menu")) HttpStatusCode.NotFound to """{"error":"Not found"}""" else HttpStatusCode.OK to fullSettings
        }
        assertEquals(
            MenuSettings(
                hiddenPages = listOf("/meals"),
                isAdmin = true,
                pinnedPages = listOf("/feed", "/goals"),
                appTabs = listOf("/meals", "app:sync"),
            ),
            fetchMenuSettings(http, api, "tok"),
        )
        assertEquals(listOf("$api/user/settings/menu" to "Bearer tok", "$api/user/settings" to "Bearer tok"), seen)
    }

    @Test
    fun `an old full settings body without the menu fields shows every page`() = runTest {
        val seen = mutableListOf<Pair<String, String?>>()
        val http = client(seen) { url ->
            if (url.endsWith("/menu")) {
                HttpStatusCode.NotFound to """{"error":"Not found"}"""
            } else {
                HttpStatusCode.OK to """{"success":true,"birth_date":null,"goals":[],"hr_zone_start":{"1":100,"2":120,"3":140,"4":160,"5":180}}"""
            }
        }
        assertEquals(MenuSettings(emptyList(), null), fetchMenuSettings(http, api, "tok"))
    }

    @Test
    fun `a server error reads nothing and asks no second time`() = runTest {
        val seen = mutableListOf<Pair<String, String?>>()
        val http = client(seen) { HttpStatusCode.InternalServerError to """{"error":"boom"}""" }
        assertNull(fetchMenuSettings(http, api, "tok"))
        assertEquals(listOf("$api/user/settings/menu"), seen.map { it.first })
    }
}
