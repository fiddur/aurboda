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
    private val api = alice.apiUrl
    private val seen = mutableListOf<String>()
    private lateinit var context: Context

    @Before
    fun setUp() {
        context = ApplicationProvider.getApplicationContext()
        installFakeAndroidKeyStore()
        signIn(alice)
    }

    private fun signIn(who: CredentialsManager.Credentials) =
        CredentialsManager.saveCredentials(context, who.serverUrl, who.username, who.authToken)

    private fun client(responses: Map<String, Pair<HttpStatusCode, String>>, during: () -> Unit = {}): HttpClient =
        HttpClient(
            MockEngine { request ->
                val url = request.url.toString()
                seen += url
                during()
                val (status, body) = responses[url] ?: (HttpStatusCode.NotFound to """{"success":false}""")
                respond(content = body, status = status, headers = headersOf(HttpHeaders.ContentType, "application/json"))
            },
        ) { install(ContentNegotiation) { json(appJson) } }

    private fun seedMetricCatalog(inUse: Boolean) {
        cacheMetricCatalog(
            context,
            alice,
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

        assertTrue(refreshInUseLists(context, http, alice, sentLdl, defaultActivityTypes))

        assertEquals(listOf("$api/metrics/custom", "$api/metric-catalog"), seen)
        assertTrue(getCachedMetricCatalog(context).single { it.name == "ldl" }.inUse)
        assertEquals(listOf("ldl"), getCachedCustomMetrics(context).map { it.name })
    }

    @Test
    fun `a sent metric already in use fetches nothing`() = runTest {
        seedMetricCatalog(inUse = true)

        assertFalse(refreshInUseLists(context, client(emptyMap()), alice, sentLdl, defaultActivityTypes))

        assertEquals(emptyList<String>(), seen)
    }

    @Test
    fun `refreshCachedPeople caches the people it fetched`() = runTest {
        val http = client(
            mapOf("$api/people" to (HttpStatusCode.OK to """{"success":true,"people":[{"id":"p1","name":"Ada"}]}""")),
        )

        refreshCachedPeople(context, http, alice)

        assertEquals(listOf(PersonOption(id = "p1", name = "Ada")), getCachedPeople(context))
    }

    @Test
    fun `refreshCachedPeople keeps the cache when the fetch fails`() = runTest {
        val cached = listOf(PersonOption(id = "p0", name = "Cy"))
        cachePeople(context, alice, cached)
        val http = client(mapOf("$api/people" to (HttpStatusCode.InternalServerError to """{"success":false}""")))

        refreshCachedPeople(context, http, alice)

        assertEquals(listOf("$api/people"), seen)
        assertEquals(cached, getCachedPeople(context))
    }

    @Test
    fun `cachePeople moves the cached people version on`() {
        val before = cachedPeopleVersion.value

        cachePeople(context, alice, listOf(PersonOption(id = "p1", name = "Ada")))

        assertEquals(before + 1, cachedPeopleVersion.value)
    }

    private val ada = PersonOption(id = "p1", name = "Ada")

    private fun cacheOneOfEach(credentials: CredentialsManager.Credentials) {
        cacheActivityTypes(context, credentials, listOf(ActivityTypeDefinition(name = "sauna", displayName = "Sauna")))
        cacheCustomMetrics(context, credentials, appJson.decodeFromString("""[{"name":"ldl","unit":"mmol/L"}]"""))
        cacheActivityTypeCatalog(context, credentials, appJson.decodeFromString("""[{"name":"yoga","display_name":"Yoga"}]"""))
        cacheMetricCatalog(context, credentials, appJson.decodeFromString("""[{"name":"hdl","display_name":"HDL","unit":"mmol/L"}]"""))
        cachePeople(context, credentials, listOf(ada))
    }

    private fun cachedNames(): List<String> =
        (getCachedActivityTypes(context) - defaultActivityTypes.toSet()).map { it.name } +
            getCachedCustomMetrics(context).map { it.name } +
            getCachedActivityTypeCatalog(context).map { it.name } +
            getCachedMetricCatalog(context).map { it.name } +
            getCachedPeople(context).map { it.name }

    private val oneOfEach = listOf("sauna", "ldl", "yoga", "hdl", "Ada")

    @Test
    fun `the lists stay for their account through a sign-out and go when another signs in`() {
        cacheOneOfEach(alice)
        CredentialsManager.clearCredentials(context)
        signIn(alice.copy(serverUrl = "https://aurboda.example/", authToken = "another"))
        assertEquals(oneOfEach, cachedNames())

        val before = cachedPeopleVersion.value
        CredentialsManager.clearCredentials(context)
        signIn(carol)
        assertEquals(emptyList<String>(), cachedNames())
        assertEquals(defaultActivityTypes, getCachedActivityTypes(context))
        assertEquals(before + 1, cachedPeopleVersion.value)
    }

    @Test
    fun `lists of nobody known go when someone signs in`() {
        cacheOneOfEach(alice)
        context.getSharedPreferences("AurbodaSecurePrefs", Context.MODE_PRIVATE).edit().clear().commit()
        signIn(alice)
        assertEquals(emptyList<String>(), cachedNames())
    }

    @Test
    fun `lists that come after the account changed are not kept`() = runTest {
        val people = mapOf("$api/people" to (HttpStatusCode.OK to """{"success":true,"people":[{"id":"p1","name":"Ada"}]}"""))
        refreshCachedPeople(context, client(people) { signIn(carol) }, alice)
        cacheOneOfEach(alice)
        assertEquals(emptyList<String>(), cachedNames())

        cacheOneOfEach(carol)
        assertEquals(oneOfEach, cachedNames())
    }

    @Test
    fun `lists are not kept, and nothing fails, while the account cannot be read`() {
        loseMasterKey()
        cacheOneOfEach(alice)
        assertEquals(emptyList<String>(), cachedNames())
    }

    @Test
    fun `the activity types are fetched when none are kept, and only then`() = runTest {
        val http = client(
            mapOf(
                "$api/activity-types" to (HttpStatusCode.OK to """{"success":true,"data":[{"name":"sauna","display_name":"Sauna"}]}"""),
                "$api/activity-type-catalog" to (HttpStatusCode.OK to """{"success":true,"data":{"entries":[{"name":"yoga","display_name":"Yoga"}]}}"""),
            ),
        )

        repeat(2) { refillActivityTypes(context, http, alice) }

        assertEquals(listOf("sauna", "yoga"), cachedNames())
        assertEquals(listOf("$api/activity-types", "$api/activity-type-catalog"), seen)
    }
}
