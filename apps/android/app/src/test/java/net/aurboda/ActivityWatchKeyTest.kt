package net.aurboda

import io.ktor.client.HttpClient
import io.ktor.client.engine.mock.MockEngine
import io.ktor.client.engine.mock.respond
import io.ktor.http.HttpHeaders
import io.ktor.http.HttpStatusCode
import io.ktor.http.Url
import kotlinx.coroutines.test.runTest
import org.junit.Assert.assertEquals
import org.junit.Assert.assertTrue
import org.junit.Test

class ActivityWatchKeyTest {
  @Test fun localKeyIsOnlyUsedForThePhoneApiAndUnauthorizedIsReported() = runTest {
    var url: Url? = null
    var authorization: String? = null
    val engine = MockEngine { request ->
      url = request.url
      authorization = request.headers[HttpHeaders.Authorization]
      respond("", HttpStatusCode.Unauthorized)
    }
    val client = HttpClient(engine)
    try {
      val error = runCatching { AwLocalApi(client, "phone-test-key").read("buckets/") }.exceptionOrNull()
      assertTrue(error?.message?.contains("Local ActivityWatch API key") == true)
    } finally {
      client.close()
    }
    assertEquals("localhost", url?.host)
    assertEquals(5600, url?.port)
    assertEquals("Bearer phone-test-key", authorization)
  }
}
