package net.aurboda.ble

import android.content.Context
import androidx.test.core.app.ApplicationProvider
import io.ktor.client.HttpClient
import io.ktor.client.engine.mock.MockEngine
import io.ktor.client.engine.mock.respond
import io.ktor.http.HttpStatusCode
import kotlinx.coroutines.CompletableDeferred
import kotlinx.coroutines.awaitCancellation
import kotlinx.coroutines.cancelAndJoin
import kotlinx.coroutines.launch
import kotlinx.coroutines.test.runTest
import net.aurboda.CredentialsManager
import net.aurboda.PendingActivityPayload
import net.aurboda.PendingEntry
import net.aurboda.claimPendingEntry
import net.aurboda.getPendingEntries
import net.aurboda.releasePendingEntry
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
class TreadmillAutoLogSendTest {
  private lateinit var context: Context

  private val payload =
    PendingActivityPayload(
      activity_type = "running_treadmill",
      start_time = "2026-12-15T10:00:00Z",
      end_time = "2026-12-15T10:10:00Z",
    )

  private val credentials = CredentialsManager.Credentials("https://example.com", "tester", "token")

  @Before
  fun setUp() {
    context = ApplicationProvider.getApplicationContext()
  }

  private fun answering(
    status: HttpStatusCode,
    body: String,
  ) = HttpClient(MockEngine { respond(body, status) })

  private fun assertClaimReleased(entry: PendingEntry) {
    assertTrue(claimPendingEntry(entry.id))
    releasePendingEntry(entry.id)
  }

  @Test
  fun `without credentials the entry stays queued and its claim is released`() =
    runTest {
      val entry = queueTreadmillActivity(context, payload)
      assertFalse(claimPendingEntry(entry.id))

      sendQueuedTreadmillActivity(context, HttpClient(MockEngine { error("No request expected") }), entry) { null }

      assertEquals(listOf(entry), getPendingEntries(context))
      assertClaimReleased(entry)
    }

  @Test
  fun `a sent entry leaves the queue`() =
    runTest {
      val entry = queueTreadmillActivity(context, payload)

      sendQueuedTreadmillActivity(context, answering(HttpStatusCode.OK, """{"success":true}"""), entry) { credentials }

      assertEquals(emptyList<PendingEntry>(), getPendingEntries(context))
      assertClaimReleased(entry)
    }

  @Test
  fun `an entry the server fails stays queued as failed`() =
    runTest {
      val entry = queueTreadmillActivity(context, payload)

      sendQueuedTreadmillActivity(context, answering(HttpStatusCode.InternalServerError, ""), entry) { credentials }

      assertEquals(listOf(entry.id to 1), getPendingEntries(context).map { it.id to it.fail_count })
      assertClaimReleased(entry)
    }

  @Test
  fun `a cancelled send leaves the entry queued as it was`() =
    runTest {
      val entry = queueTreadmillActivity(context, payload)
      val requested = CompletableDeferred<Unit>()
      val httpClient =
        HttpClient(
          MockEngine {
            requested.complete(Unit)
            awaitCancellation()
          },
        )

      val sending = launch { sendQueuedTreadmillActivity(context, httpClient, entry) { credentials } }
      requested.await()
      sending.cancelAndJoin()

      assertEquals(listOf(entry), getPendingEntries(context))
      assertClaimReleased(entry)
    }
}
