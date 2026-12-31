package net.aurboda

import android.content.Context
import android.os.Looper
import androidx.test.core.app.ApplicationProvider
import org.junit.Assert.assertEquals
import org.junit.Before
import org.junit.Test
import org.junit.runner.RunWith
import org.robolectric.RobolectricTestRunner
import org.robolectric.Shadows.shadowOf
import org.robolectric.annotation.Config

@RunWith(RobolectricTestRunner::class)
@Config(sdk = [34], application = android.app.Application::class)
class PendingEntriesObserverTest {
    private lateinit var context: Context
    private val entry = PendingEntry(
        id = "e1",
        data = PendingPayload.Metric(PendingMetricPayload(metric = "weight", value = 72.5, time = "2026-11-01T08:00:00Z")),
        created_at = "2026-11-01T08:00:00Z",
        account = alice.account,
    )

    @Before
    fun setUp() {
        context = ApplicationProvider.getApplicationContext()
    }

    private fun idle() = shadowOf(Looper.getMainLooper()).idle()

    @Test
    fun `each write to the queue is reported once`() {
        var changes = 0
        val stop = observePendingEntries(context) { changes++ }

        addPendingEntry(context, entry)
        idle()
        assertEquals(1, changes)

        markPendingEntryFailed(context, entry.id, "offline")
        idle()
        assertEquals(2, changes)

        stop()
    }

    @Test
    fun `a stopped observer hears nothing more`() {
        var changes = 0
        addPendingEntry(context, entry)
        idle()
        val stop = observePendingEntries(context) { changes++ }
        stop()

        removePendingEntry(context, entry.id)
        idle()
        assertEquals(0, changes)
    }
}
