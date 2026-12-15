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
import org.junit.Assert.assertTrue
import org.junit.Test
import org.junit.runner.RunWith
import org.robolectric.RobolectricTestRunner
import org.robolectric.annotation.Config

// Robolectric only for android.util.Log.
@RunWith(RobolectricTestRunner::class)
@Config(sdk = [34], application = android.app.Application::class)
class PeopleAndCommentApiTest {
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

    @Test
    fun `fetchPeople gets the people with the token and leaves out archived ones`() = runTest {
        val result = fetchPeople(
            client(response = """{"success":true,"people":[{"id":"p1","name":"Ada"},{"id":"p2","name":"Bo","archived":true}]}"""),
            api,
            "tok",
        )
        val request = seen.single()
        assertEquals(HttpMethod.Get, request.method)
        assertEquals("$api/people", request.url)
        assertEquals("Bearer tok", request.auth)
        assertEquals(listOf("p1"), (result as DataResult.Success).data.map { it.id })
    }

    @Test
    fun `fetchPeople reads a body without people as none`() = runTest {
        val result = fetchPeople(client(response = """{"success":true}"""), api, "tok")
        assertEquals(DataResult.Success(emptyList<PersonOption>()), result)
    }

    @Test
    fun `fetchPeople reports a server error`() = runTest {
        val result = fetchPeople(client(HttpStatusCode.InternalServerError, """{"success":false}"""), api, "tok")
        assertTrue(result is DataResult.Error)
    }

    @Test
    fun `postEntityComment posts the comment as a note on the entity`() = runTest {
        val result = postEntityComment(
            client(HttpStatusCode.Created, """{"success":true}"""),
            api,
            "tok",
            "activity",
            "a1",
            "Nice walk",
        )
        val request = seen.single()
        assertEquals(HttpMethod.Post, request.method)
        assertEquals("$api/notes", request.url)
        assertEquals("Bearer tok", request.auth)
        assertEquals(json("""{"content":"Nice walk","entity_id":"a1","entity_type":"activity"}"""), json(request.body))
        assertEquals(DataResult.Success(Unit), result)
    }

    @Test
    fun `postEntityComment keeps a refusal's reason and status`() = runTest {
        val result = postEntityComment(
            client(HttpStatusCode.UnprocessableEntity, """{"success":false,"error":"Too long"}"""),
            api,
            "tok",
            "activity",
            "a1",
            "Nice walk",
        )
        assertEquals(DataResult.Error("Too long", 422), result)
    }
}
