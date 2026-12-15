package net.aurboda.phonesensors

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
import net.aurboda.appJson
import org.junit.Assert.assertEquals
import org.junit.Assert.assertTrue
import org.junit.Test
import org.junit.runner.RunWith
import org.robolectric.RobolectricTestRunner
import org.robolectric.annotation.Config
import java.io.IOException

// Robolectric only for android.util.Log.
@RunWith(RobolectricTestRunner::class)
@Config(sdk = [34], application = android.app.Application::class)
class PhoneSensorUploadTest {
  private data class Seen(
    val method: HttpMethod,
    val url: String,
    val auth: String?,
    val body: String?,
  )

  private val seen = mutableListOf<Seen>()

  private fun client(
    status: HttpStatusCode = HttpStatusCode.OK,
    response: String = """{"success":true,"inserted":1}""",
  ): HttpClient =
    HttpClient(
      MockEngine { request ->
        val body = (request.body as? OutgoingContent.ByteArrayContent)?.bytes()?.decodeToString()
        seen += Seen(request.method, request.url.toString(), request.headers[HttpHeaders.Authorization], body)
        respond(content = response, status = status, headers = headersOf(HttpHeaders.ContentType, "application/json"))
      },
    ) { install(ContentNegotiation) { json(appJson) } }

  private fun json(text: String?): JsonElement = Json.parseToJsonElement(text ?: "null")

  private val api = "https://aurboda.net/api"

  private fun reading(
    metric: String,
    value: Double = 1.0,
  ) = PhoneSensorReading(metric = metric, value = value, time = "2026-12-09T10:15:30Z")

  @Test
  fun `posts the readings to metrics bulk with the bearer token`() =
    runTest {
      val outcome = postPhoneSensorReadings(client(), api, "tok", listOf(reading("ambient_light", 12.5)))
      val request = seen.single()
      assertEquals(HttpMethod.Post, request.method)
      assertEquals("$api/metrics/bulk", request.url)
      assertEquals("Bearer tok", request.auth)
      assertEquals(
        json("""{"source":"phone_sensors","data":[{"metric":"ambient_light","time":"2026-12-09T10:15:30Z","value":12.5}]}"""),
        json(request.body),
      )
      assertEquals(PhoneSensorUploadOutcome.Sent(emptySet()), outcome)
    }

  @Test
  fun `posts under the given source`() =
    runTest {
      postPhoneSensorReadings(client(), api, "tok", listOf(reading("speed", 2.5)), source = "ftms")
      assertEquals(
        json("""{"source":"ftms","data":[{"metric":"speed","time":"2026-12-09T10:15:30Z","value":2.5}]}"""),
        json(seen.single().body),
      )
    }

  @Test
  fun `a 200 with errors is sent, with the refused indexes`() =
    runTest {
      val outcome =
        postPhoneSensorReadings(
          client(response = """{"success":true,"inserted":1,"errors":[{"index":1,"error":"Invalid metric"}]}"""),
          api,
          "tok",
          listOf(reading("ambient_light"), reading("ambient_pressure")),
        )
      assertEquals(PhoneSensorUploadOutcome.Sent(setOf(1)), outcome)
    }

  @Test
  fun `a refusal is failed with its status`() =
    runTest {
      for (status in listOf(HttpStatusCode.InternalServerError, HttpStatusCode.Unauthorized, HttpStatusCode.PaymentRequired)) {
        val outcome = postPhoneSensorReadings(client(status = status, response = """{"error":"no"}"""), api, "tok", listOf(reading("ambient_light")))
        assertTrue("$status", outcome is PhoneSensorUploadOutcome.Failed)
        assertEquals(status.value, (outcome as PhoneSensorUploadOutcome.Failed).status)
      }
    }

  @Test
  fun `an engine exception is failed without a status`() =
    runTest {
      val http = HttpClient(MockEngine { throw IOException("offline") }) { install(ContentNegotiation) { json(appJson) } }
      val outcome = postPhoneSensorReadings(http, api, "tok", listOf(reading("ambient_light")))
      assertTrue(outcome is PhoneSensorUploadOutcome.Failed)
      assertEquals(null, (outcome as PhoneSensorUploadOutcome.Failed).status)
    }

  @Test
  fun `all chunks sent leaves nothing`() =
    runTest {
      val queue = (1..5).map { reading("m$it") }
      val sent = mutableListOf<List<String>>()
      val remaining =
        uploadPhoneSensorQueue(queue, post = { chunk ->
          sent += chunk.map { it.metric }
          PhoneSensorUploadOutcome.Sent(emptySet())
        }, chunkSize = 2)
      assertEquals(emptyList<PhoneSensorReading>(), remaining)
      assertEquals(listOf(listOf("m1", "m2"), listOf("m3", "m4"), listOf("m5")), sent)
    }

  @Test
  fun `a failed second chunk keeps it and the rest in order`() =
    runTest {
      val queue = (1..5).map { reading("m$it") }
      var calls = 0
      val remaining =
        uploadPhoneSensorQueue(queue, post = {
          calls++
          if (calls == 2) PhoneSensorUploadOutcome.Failed(500, "down") else PhoneSensorUploadOutcome.Sent(emptySet())
        }, chunkSize = 2)
      assertEquals(listOf("m3", "m4", "m5"), remaining.map { it.metric })
      assertEquals(2, calls)
    }

  @Test
  fun `a chunk the server refuses as invalid is dropped and the run goes on`() =
    runTest {
      val queue = (1..5).map { reading("m$it") }
      var calls = 0
      val remaining =
        uploadPhoneSensorQueue(queue, post = {
          calls++
          if (calls == 1) PhoneSensorUploadOutcome.Failed(400, "invalid") else PhoneSensorUploadOutcome.Sent(emptySet())
        }, chunkSize = 2)
      assertTrue(remaining.isEmpty())
      assertEquals(3, calls)
    }

  @Test
  fun `a 404 keeps the chunk and the rest`() =
    runTest {
      val queue = (1..3).map { reading("m$it") }
      var calls = 0
      val remaining =
        uploadPhoneSensorQueue(queue, post = {
          calls++
          PhoneSensorUploadOutcome.Failed(404, "not found")
        }, chunkSize = 2)
      assertEquals(listOf("m1", "m2", "m3"), remaining.map { it.metric })
      assertEquals(1, calls)
    }

  @Test
  fun `refused items of a sent chunk are gone`() =
    runTest {
      val queue = (1..3).map { reading("m$it") }
      val remaining = uploadPhoneSensorQueue(queue, post = { PhoneSensorUploadOutcome.Sent(setOf(0, 2)) })
      assertTrue(remaining.isEmpty())
    }
}
