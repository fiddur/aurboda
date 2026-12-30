package net.aurboda

import android.content.Context
import androidx.test.core.app.ApplicationProvider
import kotlinx.coroutines.CompletableDeferred
import kotlinx.coroutines.launch
import kotlinx.coroutines.test.runCurrent
import kotlinx.coroutines.test.runTest
import org.junit.Assert.assertEquals
import org.junit.Assert.assertFalse
import org.junit.Assert.assertNotEquals
import org.junit.Assert.assertNotNull
import org.junit.Assert.assertNull
import org.junit.Assert.assertTrue
import org.junit.Before
import org.junit.Test
import org.junit.runner.RunWith
import org.robolectric.RobolectricTestRunner
import org.robolectric.annotation.Config
import java.util.concurrent.CountDownLatch
import kotlin.concurrent.thread

@OptIn(kotlinx.coroutines.ExperimentalCoroutinesApi::class)
@RunWith(RobolectricTestRunner::class)
@Config(sdk = [34], application = android.app.Application::class)
class PendingQueueTest {
    private lateinit var context: Context

    @Before
    fun setUp() {
        context = ApplicationProvider.getApplicationContext()
    }

    private fun entry(id: String) = PendingEntry(
        id = id,
        data = PendingPayload.Activity(
            PendingActivityPayload(activity_type = "walk", start_time = "2026-11-01T08:00:00Z", comment = "Nice walk"),
        ),
        created_at = "2026-11-01T08:00:00Z",
        account = alice.account,
    )

    private fun inParallel(threads: Int, work: (Int) -> Unit) {
        val start = CountDownLatch(1)
        val running = (0 until threads).map { index ->
            thread {
                start.await()
                work(index)
            }
        }
        start.countDown()
        running.forEach { it.join() }
    }

    @Test
    fun `entries added from many threads at once are all kept`() {
        inParallel(8) { worker -> repeat(25) { addPendingEntry(context, entry("many-$worker-$it")) } }
        assertEquals(200, getPendingEntries(context).map { it.id }.toSet().size)
    }

    @Test
    fun `adds, removals and failures at once lose nothing`() {
        repeat(25) { addPendingEntry(context, entry("sent-$it")) }
        addPendingEntry(context, entry("failing"))
        inParallel(3) { worker ->
            repeat(25) {
                when (worker) {
                    0 -> addPendingEntry(context, entry("new-$it"))
                    1 -> removePendingEntry(context, "sent-$it")
                    else -> markPendingEntryFailed(context, "failing", "offline")
                }
            }
        }
        val left = getPendingEntries(context)
        assertEquals((0 until 25).map { "new-$it" }.toSet() + "failing", left.map { it.id }.toSet())
        assertEquals(25, left.single { it.id == "failing" }.fail_count)
    }

    @Test
    fun `the created activity is recorded on its entry, and brings no removed entry back`() {
        addPendingEntry(context, entry("kept"))
        addPendingEntry(context, entry("removed"))
        removePendingEntry(context, "removed")

        recordCreatedActivity(context, "kept", "a1")
        recordCreatedActivity(context, "removed", "a2")

        assertEquals(listOf(entry("kept").withCreatedActivityId("a1")), getPendingEntries(context))
    }

    @Test
    fun `an edited entry gets a new id, so its create is a new one`() {
        addPendingEntry(context, entry("e1"))
        assertTrue(editPendingEntry(context, "e1") { it.copy(created_at = "2026-11-02T08:00:00Z") })

        val edited = getPendingEntries(context).single()
        assertEquals("2026-11-02T08:00:00Z", edited.created_at)
        assertNotEquals("e1", edited.id)
        assertNotNull(clientActivityId(edited.id))
    }

    @Test
    fun `an entry being sent, one whose activity exists, or one that is gone is not edited`() {
        addPendingEntry(context, entry("e2"), claim = true)
        addPendingEntry(context, entry("e3"))
        recordCreatedActivity(context, "e3", "a1")

        assertFalse(editPendingEntry(context, "e2") { it.copy(created_at = "changed") })
        assertFalse(editPendingEntry(context, "e3") { it.copy(created_at = "changed") })
        assertFalse(editPendingEntry(context, "e4") { it.copy(created_at = "changed") })

        assertEquals(listOf(entry("e2"), entry("e3").withCreatedActivityId("a1")), getPendingEntries(context))
        releasePendingEntry("e2")
    }

    @Test
    fun `an entry is claimed by one sender until it is released`() {
        assertTrue(claimPendingEntry("c1"))
        assertFalse(claimPendingEntry("c1"))
        assertTrue(claimPendingEntry("c2"))

        releasePendingEntry("c1")
        assertTrue(claimPendingEntry("c1"))

        releasePendingEntry("c1")
        releasePendingEntry("c2")
    }

    @Test
    fun `an entry added with a claim is left alone by other senders, and can be removed`() = runTest {
        addPendingEntry(context, entry("c3"), claim = true)
        assertNull(sendingPendingEntry(context, "c3") { "sent" })

        removePendingEntry(context, "c3")
        assertEquals(emptyList<PendingEntry>(), getPendingEntries(context))
        releasePendingEntry("c3")
    }

    @Test
    fun `an entry added without a claim can be sent at once`() = runTest {
        addPendingEntry(context, entry("c4"))
        assertEquals("sent", sendingPendingEntry(context, "c4") { "sent" })
    }

    @Test
    fun `sending gets the entry as it is queued now, and nothing for one that is gone`() = runTest {
        addPendingEntry(context, entry("c5"))
        recordCreatedActivity(context, "c5", "a1")
        assertEquals(entry("c5").withCreatedActivityId("a1"), sendingPendingEntry(context, "c5") { it })

        removePendingEntry(context, "c5")
        assertNull(sendingPendingEntry(context, "c5") { it })
        assertTrue(claimPendingEntry("c5"))
        releasePendingEntry("c5")
    }

    @Test
    fun `the claim is released when the send throws`() = runTest {
        addPendingEntry(context, entry("c6"))
        val failure = runCatching { sendingPendingEntry(context, "c6") { error("no network") } }
        assertEquals("no network", failure.exceptionOrNull()?.message)
        assertEquals("sent", sendingPendingEntry(context, "c6") { "sent" })
    }

    @Test
    fun `the claim is held while the send runs and released when it is cancelled`() = runTest {
        addPendingEntry(context, entry("c7"))
        val answer = CompletableDeferred<Unit>()
        val sending = launch { sendingPendingEntry(context, "c7") { answer.await() } }
        runCurrent()
        assertNull(sendingPendingEntry(context, "c7") { "sent" })

        sending.cancel()
        sending.join()
        assertEquals("sent", sendingPendingEntry(context, "c7") { "sent" })
    }
}
