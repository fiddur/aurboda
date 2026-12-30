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
import net.aurboda.alice
import net.aurboda.carol
import net.aurboda.claimPendingEntry
import net.aurboda.getPendingEntries
import net.aurboda.installFakeAndroidKeyStore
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

  @Before
  fun setUp() {
    context = ApplicationProvider.getApplicationContext()
    installFakeAndroidKeyStore()
    CredentialsManager.saveCredentials(context, alice.serverUrl, alice.username, alice.authToken)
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
      val entry = queueTreadmillActivity(context, payload, account = null)
      assertFalse(claimPendingEntry(entry.id))

      sendQueuedTreadmillActivity(context, HttpClient(MockEngine { error("No request expected") }), entry) { null }

      assertEquals(listOf(entry), getPendingEntries(context))
      assertClaimReleased(entry)
    }

  @Test
  fun `an activity logged while signed out is the last account's, and is not sent for another`() =
    runTest {
      CredentialsManager.clearCredentials(context)
      val entry = queueTreadmillActivity(context, payload, account = null)
      assertEquals(alice.account, entry.account)

      sendQueuedTreadmillActivity(context, HttpClient(MockEngine { error("No request expected") }), entry) { carol }

      assertEquals(listOf(entry), getPendingEntries(context))
      assertClaimReleased(entry)
    }

  @Test
  fun `an activity of a session that began under another account stays that account's`() =
    runTest {
      CredentialsManager.saveCredentials(context, carol.serverUrl, carol.username, carol.authToken)
      val entry = queueTreadmillActivity(context, payload, alice.account)
      assertEquals(alice.account, entry.account)

      sendQueuedTreadmillActivity(context, HttpClient(MockEngine { error("No request expected") }), entry)

      assertEquals(listOf(entry), getPendingEntries(context))
      assertClaimReleased(entry)
    }

  @Test
  fun `a sent entry leaves the queue`() =
    runTest {
      val entry = queueTreadmillActivity(context, payload, account = null)

      sendQueuedTreadmillActivity(context, answering(HttpStatusCode.OK, """{"success":true}"""), entry) { alice }

      assertEquals(emptyList<PendingEntry>(), getPendingEntries(context))
      assertClaimReleased(entry)
    }

  @Test
  fun `an entry the server fails stays queued as failed`() =
    runTest {
      val entry = queueTreadmillActivity(context, payload, account = null)

      sendQueuedTreadmillActivity(context, answering(HttpStatusCode.InternalServerError, ""), entry) { alice }

      assertEquals(listOf(entry.id to 1), getPendingEntries(context).map { it.id to it.fail_count })
      assertClaimReleased(entry)
    }

  @Test
  fun `a cancelled send leaves the entry queued as it was`() =
    runTest {
      val entry = queueTreadmillActivity(context, payload, account = null)
      val requested = CompletableDeferred<Unit>()
      val httpClient =
        HttpClient(
          MockEngine {
            requested.complete(Unit)
            awaitCancellation()
          },
        )

      val sending = launch { sendQueuedTreadmillActivity(context, httpClient, entry) { alice } }
      requested.await()
      sending.cancelAndJoin()

      assertEquals(listOf(entry), getPendingEntries(context))
      assertClaimReleased(entry)
    }
}
