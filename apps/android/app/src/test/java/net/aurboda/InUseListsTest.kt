package net.aurboda

import android.content.Context
import androidx.test.core.app.ApplicationProvider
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
import org.junit.Assert.assertFalse
import org.junit.Assert.assertTrue
import org.junit.Before
import org.junit.Test
import org.junit.runner.RunWith
import org.robolectric.RobolectricTestRunner
import org.robolectric.annotation.Config

@RunWith(RobolectricTestRunner::class)
@Config(sdk = [34], application = android.app.Application::class)
class InUseListsTest {
    private val api = "https://aurboda.net/api"
    private val seen = mutableListOf<String>()
    private lateinit var context: Context

    @Before
    fun setUp() {
        context = ApplicationProvider.getApplicationContext()
    }

    private fun client(responses: Map<String, Pair<HttpStatusCode, String>>): HttpClient =
        HttpClient(
            MockEngine { request ->
                val url = request.url.toString()
                seen += url
                val (status, body) = responses[url] ?: (HttpStatusCode.NotFound to """{"success":false}""")
                respond(content = body, status = status, headers = headersOf(HttpHeaders.ContentType, "application/json"))
            },
        ) { install(ContentNegotiation) { json(appJson) } }

    private fun seedMetricCatalog(inUse: Boolean) {
        cacheMetricCatalog(
            context,
            appJson.decodeFromString<List<CatalogMetric>>(
                """[{"name":"ldl","display_name":"LDL","group":"lipids","aliases":[],"unit":"mmol/L",
                    "units":[{"unit":"mg/dL","factor":0.02586}],"in_use":$inUse}]""",
            ),
        )
    }

    private val sentLdl = listOf(
        PendingPayload.Metric(PendingMetricPayload(metric = "ldl", value = 2.4, time = "2026-11-01T08:00:00Z")),
    )

    @Test
    fun `a sent catalogue metric not in use yet refetches the metric lists`() = runTest {
        seedMetricCatalog(inUse = false)
        val customMetrics = """{"success":true,"data":[{"name":"ldl","unit":"mmol/L"}]}"""
        val metricCatalog =
            """{"success":true,"data":{"entries":[{"name":"ldl","display_name":"LDL","unit":"mmol/L","in_use":true}]}}"""
        val http = client(
            mapOf(
                "$api/metrics/custom" to (HttpStatusCode.OK to customMetrics),
                "$api/metric-catalog" to (HttpStatusCode.OK to metricCatalog),
            ),
        )

        assertTrue(refreshInUseLists(context, http, api, "tok", sentLdl, defaultActivityTypes))

        assertEquals(listOf("$api/metrics/custom", "$api/metric-catalog"), seen)
        assertTrue(getCachedMetricCatalog(context).single { it.name == "ldl" }.inUse)
        assertEquals(listOf("ldl"), getCachedCustomMetrics(context).map { it.name })
    }

    @Test
    fun `a sent metric already in use fetches nothing`() = runTest {
        seedMetricCatalog(inUse = true)

        assertFalse(refreshInUseLists(context, client(emptyMap()), api, "tok", sentLdl, defaultActivityTypes))

        assertEquals(emptyList<String>(), seen)
    }

    @Test
    fun `refreshCachedPeople caches the people it fetched`() = runTest {
        val http = client(
            mapOf("$api/people" to (HttpStatusCode.OK to """{"success":true,"people":[{"id":"p1","name":"Ada"}]}""")),
        )

        refreshCachedPeople(context, http, api, "tok")

        assertEquals(listOf(PersonOption(id = "p1", name = "Ada")), getCachedPeople(context))
    }

    @Test
    fun `refreshCachedPeople keeps the cache when the fetch fails`() = runTest {
        val cached = listOf(PersonOption(id = "p0", name = "Cy"))
        cachePeople(context, cached)
        val http = client(mapOf("$api/people" to (HttpStatusCode.InternalServerError to """{"success":false}""")))

        refreshCachedPeople(context, http, api, "tok")

        assertEquals(listOf("$api/people"), seen)
        assertEquals(cached, getCachedPeople(context))
    }

    @Test
    fun `cachePeople moves the cached people version on`() {
        val before = cachedPeopleVersion.value

        cachePeople(context, listOf(PersonOption(id = "p1", name = "Ada")))

        assertEquals(before + 1, cachedPeopleVersion.value)
    }
}
