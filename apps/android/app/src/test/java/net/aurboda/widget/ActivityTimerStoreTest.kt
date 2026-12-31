package net.aurboda.widget

import android.content.Context
import android.view.LayoutInflater
import android.widget.FrameLayout
import androidx.test.core.app.ApplicationProvider
import net.aurboda.R
import net.aurboda.alice
import org.junit.Assert.assertEquals
import org.junit.Assert.assertFalse
import org.junit.Assert.assertNotNull
import org.junit.Assert.assertNull
import org.junit.Assert.assertTrue
import org.junit.Before
import org.junit.Test
import org.junit.runner.RunWith
import org.robolectric.RobolectricTestRunner
import org.robolectric.annotation.Config

@RunWith(RobolectricTestRunner::class)
@Config(sdk = [34], application = android.app.Application::class)
class ActivityTimerStoreTest {
    private lateinit var context: Context
    private val config = TimerWidgetConfig(widget_id = 7, activity_types = listOf("reading"), notify = true)
    private val t0 = 1_780_000_000_000L

    @Before
    fun setUp() {
        context = ApplicationProvider.getApplicationContext()
        ActivityTimerStore.saveConfig(context, config)
    }

    @Test
    fun `config, records, last results and totals round-trip`() {
        assertEquals(config, ActivityTimerStore.config(context, 7))
        assertNull(ActivityTimerStore.config(context, 8))

        val tap = ActivityTimerStore.tap(context) { records, _ -> tapTimer(records, 7, "reading", t0, "r1") }
        assertEquals(TimerTapStatus.Started, tap.status)
        assertEquals(tap.records, ActivityTimerStore.records(context))

        ActivityTimerStore.applySyncStep(context, alice.account, TimerSyncStep.Saved(tap.records.single().copy(create_attempted = true, server_id = "s1")))
        assertEquals("s1", ActivityTimerStore.records(context).single().server_id)

        val settled = ActivityTimerStore.records(context).single().copy(end_millis = t0 + 60_000, server_done = true)
        ActivityTimerStore.applySyncStep(context, alice.account, TimerSyncStep.Finished(settled))
        val state = ActivityTimerStore.read(context)
        assertTrue(state.records.isEmpty())
        assertEquals(settled, state.lasts[7])
        assertEquals(settled, ActivityTimerStore.find(context, "r1"))
        assertEquals(mapOf(7 to config), state.configs)

        val totals = TimerTotals("2026-12-06", mapOf("reading" to TimerDayTotals(today_millis = 60_000)))
        ActivityTimerStore.saveTotals(context, alice.account, totals)
        assertEquals(totals, ActivityTimerStore.read(context).totals)
    }

    @Test
    fun `a sync step keeps a stop made while its request was out`() {
        ActivityTimerStore.tap(context) { records, _ -> tapTimer(records, 7, "reading", t0, "r1") }
        ActivityTimerStore.tap(context) { records, _ -> tapTimer(records, 7, "reading", t0 + 60_000, "r2") }
        ActivityTimerStore.applySyncStep(
            context,
            alice.account,
            TimerSyncStep.Saved(TimerRecord(id = "r1", widget_id = 7, activity_type = "reading", start_millis = t0, create_attempted = true, server_id = "s1")),
        )
        val stored = ActivityTimerStore.records(context).single()
        assertEquals(t0 + 60_000, stored.end_millis)
        assertEquals("s1", stored.server_id)
    }

    @Test
    fun `an undone log from the last result goes back into the list`() {
        val log = TimerRecord(id = "p1", widget_id = 7, activity_type = "reading", start_millis = t0, single_tap = true)
        ActivityTimerStore.applySyncStep(context, alice.account, TimerSyncStep.Finished(log.copy(server_id = "s1", server_done = true)))
        val tap = ActivityTimerStore.tap(context) { records, lasts -> undoLog(records, lasts[7], 7, t0 + 60_000) }
        assertEquals(TimerTapStatus.Undone, tap.status)
        val state = ActivityTimerStore.read(context)
        assertTrue(state.records.single().discarded)
        assertNull(state.lasts[7])
    }

    @Test
    fun `removing a widget clears its config and last result and discards its running timer`() {
        ActivityTimerStore.tap(context) { records, _ -> tapTimer(records, 7, "reading", t0, "r1") }
        val earlier = TimerRecord(id = "r0", widget_id = 7, activity_type = "reading", start_millis = t0 - 3_600_000, end_millis = t0 - 60_000)
        ActivityTimerStore.applySyncStep(context, alice.account, TimerSyncStep.Finished(earlier.copy(server_done = true)))
        assertNotNull(ActivityTimerStore.read(context).lasts[7])

        ActivityTimerStore.clearWidget(context, 7)
        val state = ActivityTimerStore.read(context)
        assertNull(state.configs[7])
        assertNull(state.lasts[7])
        assertTrue(state.records.single().discarded)

        // Once the widget is gone its finished runs leave no last result behind.
        ActivityTimerStore.applySyncStep(context, alice.account, TimerSyncStep.Finished(state.records.single()))
        val after = ActivityTimerStore.read(context)
        assertTrue(after.records.isEmpty())
        assertNull(after.lasts[7])
    }

    @Test
    fun `cleared records from a reconcile become last results`() {
        val started = TimerRecord(id = "r1", widget_id = 7, activity_type = "reading", start_millis = t0, create_attempted = true, server_id = "s1")
        ActivityTimerStore.tap(context) { _, _ -> TimerTap(listOf(started), TimerTapStatus.Started, started) }
        val result =
            ActivityTimerStore.applyReconcile(context, alice.account) { records, lasts -> reconcileTimers(records, lasts.values, listOf(config), emptyList()) }
        assertEquals(1, result.cleared.size)
        val state = ActivityTimerStore.read(context)
        assertTrue(state.records.isEmpty())
        assertTrue(state.lasts.getValue(7).discarded)
        assertFalse(state.lasts.getValue(7).isRunning)
    }

    @Test
    fun `the widget layouts inflate`() {
        val parent = FrameLayout(context)
        val inflater = LayoutInflater.from(context)
        for (layout in
            listOf(
                R.layout.widget_activity_timer,
                R.layout.widget_activity_timer_small,
                R.layout.widget_activity_timer_preview,
                R.layout.widget_activity_timers,
                R.layout.widget_activity_timers_preview,
            )) {
            assertNotNull(inflater.inflate(layout, parent, false))
        }
        val slots = inflater.inflate(R.layout.widget_activity_timers, parent, false).findViewById<android.widget.LinearLayout>(R.id.timer_slots)
        assertNotNull(inflater.inflate(R.layout.widget_activity_timers_slot, slots, false).findViewById<android.view.View>(R.id.slot_chrono))
        val single = inflater.inflate(R.layout.widget_activity_timer, parent, false)
        for (id in listOf(R.id.timer_chrono, R.id.timer_discard, R.id.timer_details, R.id.timer_undo, R.id.timer_button_glyph)) {
            assertNotNull(single.findViewById<android.view.View>(id))
        }
    }
}
