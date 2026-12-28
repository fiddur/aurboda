package net.aurboda.update

import io.ktor.client.HttpClient
import io.ktor.client.engine.mock.MockEngine
import io.ktor.client.engine.mock.respond
import io.ktor.http.HttpHeaders
import io.ktor.http.HttpStatusCode
import io.ktor.http.headersOf
import kotlinx.coroutines.CancellationException
import kotlinx.coroutines.test.runTest
import net.aurboda.api.models.AndroidApp
import org.junit.Assert.assertEquals
import org.junit.Assert.assertTrue
import org.junit.Assert.fail
import org.junit.Test

private const val API_URL = "https://aurboda.example/api"

class UpdateCheckerTest {

    private val sha256 = "a".repeat(64)

    private fun appJsonOf(versionCode: Int, hash: String = sha256) =
        """{"version_code": $versionCode, "version_name": "1.0.$versionCode", "size_bytes": 31000000, "sha256": "$hash"}"""

    /** A `/status` answer with [extra] members, as another server version may add some the app does not know. */
    private fun status(extra: String = "") =
        """{"success": true, "signup_allowed": false, "signup_mode": "closed", "something_new": 1$extra}"""

    private fun statusCarrying(app: String) = status(""", "android_app": $app""")

    private fun createMockClient(
        responseBody: String,
        statusCode: HttpStatusCode = HttpStatusCode.OK,
        onRequest: (String) -> Unit = {},
    ): HttpClient = HttpClient(MockEngine { request ->
        onRequest(request.url.toString())
        respond(
            content = responseBody,
            status = statusCode,
            headers = headersOf(HttpHeaders.ContentType, "application/json")
        )
    })

    private suspend fun check(responseBody: String, currentVersionCode: Int = 50) =
        checkForUpdate(createMockClient(responseBody), API_URL, currentVersionCode)

    @Test
    fun `a newer app on the server is an update`() = runTest {
        assertEquals(
            UpdateCheckResult.UpdateAvailable(
                AndroidApp(sha256 = sha256, sizeBytes = 31_000_000, versionCode = 100, versionName = "1.0.100")
            ),
            check(statusCarrying(appJsonOf(100))),
        )
    }

    @Test
    fun `the same or an older app on the server is no update`() = runTest {
        assertEquals(UpdateCheckResult.NoUpdate, check(statusCarrying(appJsonOf(50))))
        assertEquals(UpdateCheckResult.NoUpdate, check(statusCarrying(appJsonOf(49))))
    }

    @Test
    fun `a server that carries no app has no update`() = runTest {
        assertEquals(UpdateCheckResult.NoUpdate, check(statusCarrying("null")))
    }

    @Test
    fun `an older server that does not tell of an app has no update`() = runTest {
        assertEquals(UpdateCheckResult.NoUpdate, check(status()))
    }

    @Test
    fun `a newer server whose other members changed can still update the app`() = runTest {
        val result = check("""{"signup_mode": "a_new_mode", "android_app": ${appJsonOf(100)}}""")

        assertTrue(result is UpdateCheckResult.UpdateAvailable)
    }

    @Test
    fun `an app without a real hash is refused`() = runTest {
        assertTrue(check(statusCarrying(appJsonOf(100, hash = "../../evil"))) is UpdateCheckResult.Error)
    }

    @Test
    fun `an HTTP error is an error that names the status`() = runTest {
        val result = checkForUpdate(createMockClient("Not Found", HttpStatusCode.NotFound), API_URL, 50)

        assertTrue((result as UpdateCheckResult.Error).message.contains("404"))
    }

    @Test
    fun `an answer that is not JSON is an error`() = runTest {
        assertTrue(check("not valid json") is UpdateCheckResult.Error)
    }

    @Test
    fun `the given server is asked`() = runTest {
        val asked = mutableListOf<String>()
        checkForUpdate(createMockClient(status(), onRequest = { asked += it }), "http://10.0.2.2:8080/api", 50)

        assertEquals(listOf("http://10.0.2.2:8080/api/status"), asked)
    }

    @Test
    fun `a cancelled check is not reported as an error`() = runTest {
        val client = HttpClient(MockEngine { throw CancellationException("the server changed") })
        try {
            checkForUpdate(client, API_URL, 50)
            fail("the cancellation was swallowed")
        } catch (_: CancellationException) {
        }
    }

    @Test
    fun `the app is downloaded from the same server`() {
        assertEquals("https://aurboda.example/api/android/aurboda.apk", apkUrl(API_URL))
    }
}
