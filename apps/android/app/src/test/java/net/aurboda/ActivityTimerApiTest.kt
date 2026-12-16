package net.aurboda

import io.ktor.client.HttpClient
import io.ktor.client.engine.mock.MockEngine
import io.ktor.client.engine.mock.respond
import io.ktor.client.plugins.contentnegotiation.ContentNegotiation
import io.ktor.http.HttpHeaders
import io.ktor.http.HttpMethod
import io.ktor.http.HttpStatusCode
import io.ktor.http.content.OutgoingContent
import io.ktor.http.headersOf
import io.ktor.serialization.kotlinx.json.json
import kotlinx.coroutines.test.runTest
import kotlinx.serialization.json.Json
import kotlinx.serialization.json.JsonElement
import org.junit.Assert.assertEquals
import org.junit.Assert.assertNull
import org.junit.Assert.assertTrue
import org.junit.Test
import org.junit.runner.RunWith
import org.robolectric.RobolectricTestRunner
import org.robolectric.annotation.Config

// Robolectric only for android.util.Log.
@RunWith(RobolectricTestRunner::class)
@Config(sdk = [34], application = android.app.Application::class)
class ActivityTimerApiTest {
    private data class Seen(val method: HttpMethod, val url: String, val auth: String?, val body: String?)

    private val seen = mutableListOf<Seen>()

    private fun client(status: HttpStatusCode = HttpStatusCode.OK, response: String): HttpClient =
        HttpClient(
            MockEngine { request ->
                val body = (request.body as? OutgoingContent.ByteArrayContent)?.bytes()?.decodeToString()
                seen += Seen(request.method, request.url.toString(), request.headers[HttpHeaders.Authorization], body)
                respond(content = response, status = status, headers = headersOf(HttpHeaders.ContentType, "application/json"))
            },
        ) { install(ContentNegotiation) { json(appJson) } }

    private fun json(text: String?): JsonElement = Json.parseToJsonElement(text ?: "null")

    private val api = "https://aurboda.net/api"
    private val activity =
        """{"success":true,"data":{"id":"a1","activity_type":"reading","start_time":"2026-12-06T07:27:00.000Z"}}"""

    @Test
    fun `start posts the client id, type and start`() = runTest {
        val result =
            startTimerActivity(client(response = activity), api, "tok", TimerStartBody("a1", "reading", "2026-12-06T07:27:00Z"))
        val request = seen.single()
        assertEquals(HttpMethod.Post, request.method)
        assertEquals("$api/activities/start", request.url)
        assertEquals("Bearer tok", request.auth)
        assertEquals(json("""{"id":"a1","activity_type":"reading","start_time":"2026-12-06T07:27:00Z"}"""), json(request.body))
        assertEquals("a1", (result as DataResult.Success).data.id)
        assertNull(result.data.endTime)
    }

    @Test
    fun `start sends the timer it runs`() = runTest {
        startTimerActivity(client(response = activity), api, "tok", TimerStartBody("a1", "reading", "2026-12-06T07:27:00Z", "sit-12"))
        assertEquals(
            json("""{"id":"a1","activity_type":"reading","start_time":"2026-12-06T07:27:00Z","timer_id":"sit-12"}"""),
            json(seen.single().body),
        )
    }

    @Test
    fun `stop posts the end to the activity's stop`() = runTest {
        stopTimerActivity(client(response = activity), api, "tok", "a1", TimerStopBody("2026-12-06T08:02:00Z"))
        val request = seen.single()
        assertEquals(HttpMethod.Post, request.method)
        assertEquals("$api/activities/a1/stop", request.url)
        assertEquals("Bearer tok", request.auth)
        assertEquals(json("""{"end_time":"2026-12-06T08:02:00Z"}"""), json(request.body))
    }

    @Test
    fun `a refused stop keeps its status`() = runTest {
        val result =
            stopTimerActivity(
                client(HttpStatusCode.NotFound, """{"success":false,"error":"Activity not found"}"""),
                api,
                "tok",
                "a1",
                TimerStopBody("2026-12-06T08:02:00Z"),
            )
        assertEquals(DataResult.Error("Activity not found", 404), result)
    }

    @Test
    fun `delete sends a DELETE by id`() = runTest {
        val result = deleteActivityById(client(response = """{"success":true}"""), api, "tok", "a1")
        val request = seen.single()
        assertEquals(HttpMethod.Delete, request.method)
        assertEquals("$api/activities/a1", request.url)
        assertEquals("Bearer tok", request.auth)
        assertTrue(result is DataResult.Success)
    }

    @Test
    fun `running lists the running activities`() = runTest {
        val result =
            fetchRunningActivities(
                client(
                    response =
                        """{"success":true,"data":[{"id":"a1","activity_type":"reading","start_time":"2026-12-06T07:27:00.000Z",
                           "data":{"in_progress":true},"source":"aurboda"}]}""",
                ),
                api,
                "tok",
            )
        val request = seen.single()
        assertEquals(HttpMethod.Get, request.method)
        assertEquals("$api/activities/running", request.url)
        assertEquals("Bearer tok", request.auth)
        assertEquals(listOf(TimerActivity("a1", "reading", "2026-12-06T07:27:00.000Z")), (result as DataResult.Success).data)
    }

    @Test
    fun `the totals query sends the range and the types`() = runTest {
        fetchActivitiesInRange(
            client(response = """{"success":true,"data":[]}"""),
            api,
            "tok",
            "2026-12-04T23:00:00Z",
            "2026-12-06T11:00:00Z",
            listOf("reading", "yoga"),
        )
        val request = seen.single()
        assertEquals(
            "$api/activities?start=2026-12-04T23%3A00%3A00Z&end=2026-12-06T11%3A00%3A00Z&types=reading%2Cyoga",
            request.url,
        )
        assertEquals("Bearer tok", request.auth)
    }

    @Test
    fun `a create with an id sends it, and without one leaves it out`() = runTest {
        postActivity(
            client(HttpStatusCode.Created, activity),
            api,
            "tok",
            AddActivityBody(activityType = "reading", startTime = "2026-12-06T07:27:00Z", id = "a1"),
        )
        postActivity(client(HttpStatusCode.Created, activity), api, "tok", AddActivityBody(activityType = "reading", startTime = "2026-12-06T07:27:00Z"))
        assertEquals(json("""{"activity_type":"reading","start_time":"2026-12-06T07:27:00Z","id":"a1"}"""), json(seen[0].body))
        assertEquals(json("""{"activity_type":"reading","start_time":"2026-12-06T07:27:00Z"}"""), json(seen[1].body))
    }
}
