package net.aurboda.widget

import kotlinx.coroutines.test.runTest
import net.aurboda.DataResult
import net.aurboda.HttpOutcome
import net.aurboda.TimerActivity
import org.junit.Assert.assertEquals
import org.junit.Assert.assertFalse
import org.junit.Assert.assertNull
import org.junit.Assert.assertTrue
import org.junit.Test

class ActivityTimerSyncTest {
    private val t0 = 1_780_000_000_000L
    private val startIso = timerIso(t0)
    private val endIso = timerIso(t0 + 35 * 60_000)

    private val running = TimerRecord(id = "c1", widget_id = 7, activity_type = "reading", start_millis = t0)
    private val stopped = running.copy(end_millis = t0 + 35 * 60_000)

    private fun activity(id: String, end: String? = null, type: String = "reading", start: String = startIso) =
        TimerActivity(id = id, activityType = type, startTime = start, endTime = end)

    /** Records each call as a line and answers from the given lambdas; an unexpected call fails the test. */
    private class FakeApi {
        val calls = mutableListOf<String>()
        var start: (String) -> DataResult<TimerActivity> = { error("unexpected start") }
        var create: (String, String?) -> DataResult<TimerActivity> = { _, _ -> error("unexpected create") }
        var stop: (String) -> DataResult<TimerActivity> = { error("unexpected stop") }
        var delete: (String) -> DataResult<Unit> = { error("unexpected delete") }

        val api =
            TimerApi(
                start = { id, type, startTime, timerId ->
                    calls += "start $id $type $startTime" + (timerId?.let { " timer $it" } ?: "")
                    start(id)
                },
                create = { id, type, startTime, endTime, timerId ->
                    calls += "create $id $type $startTime $endTime" + (timerId?.let { " timer $it" } ?: "")
                    create(id, endTime)
                },
                stop = { id, endTime ->
                    calls += "stop $id $endTime"
                    stop(id)
                },
                delete = { id ->
                    calls += "delete $id"
                    delete(id)
                },
                running = { error("unexpected running") },
                activitiesInRange = { _, _, _ -> error("unexpected range") },
            )
    }

    private fun httpError(status: Int?, message: String = "HTTP $status") = DataResult.Error(message, status)

    @Test
    fun `a running timer is started, then stopped`() = runTest {
        val fake = FakeApi().apply { start = { DataResult.Success(activity("c1")) } }
        val steps = mutableListOf<TimerSyncStep>()
        val first = syncTimers(listOf(running), fake.api) { steps += it }
        assertEquals(listOf("start c1 reading $startIso"), fake.calls)
        val started = first.records.single()
        assertEquals("c1", started.server_id)
        assertTrue(started.create_attempted)
        assertTrue(first.finished.isEmpty())
        // create_attempted is stored before the request goes out.
        assertEquals(TimerSyncStep.Saved(running.copy(create_attempted = true)), steps.first())

        fake.calls.clear()
        fake.stop = { DataResult.Success(activity("c1", endIso)) }
        val second = syncTimers(listOf(started.copy(end_millis = t0 + 35 * 60_000)), fake.api)
        assertEquals(listOf("stop c1 $endIso"), fake.calls)
        assertTrue(second.records.isEmpty())
        assertTrue(second.finished.single().server_done)
        assertTrue(second.finished.single().isSettled)
    }

    @Test
    fun `a timer run is held through its count-in, then started with its timer`() = runTest {
        val counting = running.copy(start_millis = t0 + 10_000, timer_id = "sit-12", count_in_from_millis = t0)
        val fake = FakeApi().apply { start = { DataResult.Success(activity("c1")) } }
        val held = syncTimers(listOf(counting), fake.api, now = t0 + 9_999)
        assertTrue(fake.calls.isEmpty())
        assertFalse(held.retry)
        assertFalse(held.records.single().create_attempted)
        assertEquals(t0 + 10_000, nextHeldStart(held.records, t0 + 9_999))

        val sent = syncTimers(listOf(counting), fake.api, now = t0 + 10_000)
        assertEquals(listOf("start c1 reading ${timerIso(t0 + 10_000)} timer sit-12"), fake.calls)
        assertEquals("c1", sent.records.single().server_id)
        assertNull(nextHeldStart(sent.records, t0 + 10_000))
    }

    @Test
    fun `a run cancelled in its count-in is dropped without a request`() = runTest {
        val cancelled = running.copy(start_millis = t0 + 10_000, timer_id = "sit-12", discarded = true)
        val fake = FakeApi()
        val result = syncTimers(listOf(cancelled), fake.api, now = t0 + 5_000)
        assertTrue(fake.calls.isEmpty())
        assertTrue(result.records.isEmpty())
        assertTrue(result.finished.single().discarded)
    }

    @Test
    fun `a timer stopped before it was ever sent goes as one create with its end`() = runTest {
        val fake = FakeApi().apply { create = { _, _ -> DataResult.Success(activity("c1", endIso)) } }
        val result = syncTimers(listOf(stopped), fake.api)
        assertEquals(listOf("create c1 reading $startIso $endIso"), fake.calls)
        assertTrue(result.finished.single().server_done)
        assertEquals("c1", result.finished.single().server_id)
    }

    @Test
    fun `a timer with sounds stopped before it was ever sent goes as one create with its timer`() = runTest {
        val fake = FakeApi().apply { create = { _, _ -> DataResult.Success(activity("c1", endIso)) } }
        syncTimers(listOf(stopped.copy(timer_id = "sit-12")), fake.api)
        assertEquals(listOf("create c1 reading $startIso $endIso timer sit-12"), fake.calls)
    }

    @Test
    fun `a single-tap log goes as a point`() = runTest {
        val log = running.copy(single_tap = true)
        val fake = FakeApi().apply { create = { _, _ -> DataResult.Success(activity("c1")) } }
        val result = syncTimers(listOf(log), fake.api)
        assertEquals(listOf("create c1 reading $startIso null"), fake.calls)
        assertTrue(result.finished.single().server_done)
    }

    @Test
    fun `a discard never sent makes no request`() = runTest {
        val fake = FakeApi()
        val result = syncTimers(listOf(running.copy(discarded = true)), fake.api)
        assertTrue(fake.calls.isEmpty())
        assertTrue(result.records.isEmpty())
        assertTrue(result.finished.single().discarded)
    }

    @Test
    fun `a discard after a create is deleted, and a 404 counts as done`() = runTest {
        val sent = running.copy(discarded = true, create_attempted = true, server_id = "s9")
        val fake = FakeApi().apply { delete = { DataResult.Success(Unit) } }
        assertTrue(syncTimers(listOf(sent), fake.api).records.isEmpty())
        assertEquals(listOf("delete s9"), fake.calls)

        fake.calls.clear()
        fake.delete = { httpError(404) }
        val gone = syncTimers(listOf(sent.copy(server_id = null)), fake.api)
        assertEquals(listOf("delete c1"), fake.calls)
        assertTrue(gone.records.isEmpty())
        assertFalse(gone.retry)
    }

    @Test
    fun `a 409 on start means it was discarded elsewhere and drops the record`() = runTest {
        val fake = FakeApi().apply { start = { httpError(409) } }
        val result = syncTimers(listOf(running), fake.api)
        assertTrue(result.records.isEmpty())
        assertTrue(result.finished.single().discarded)
        assertFalse(result.retry)
    }

    @Test
    fun `a 404 on stop means it was deleted elsewhere and drops the record`() = runTest {
        val fake = FakeApi().apply { stop = { httpError(404) } }
        val result = syncTimers(listOf(stopped.copy(create_attempted = true, server_id = "s1")), fake.api)
        assertEquals(listOf("stop s1 $endIso"), fake.calls)
        assertTrue(result.records.isEmpty())
        assertTrue(result.finished.single().discarded)
    }

    @Test
    fun `a transient failure ends the pass and keeps the state`() = runTest {
        val second = running.copy(id = "c2", widget_id = 8)
        val fake = FakeApi().apply { start = { httpError(null, "Unable to resolve host") } }
        val result = syncTimers(listOf(running, second), fake.api)
        assertEquals(listOf("start c1 reading $startIso"), fake.calls)
        assertTrue(result.retry)
        assertEquals(listOf("c1", "c2"), result.records.map { it.id })
        val failed = result.records.first()
        assertEquals(1, failed.fail_count)
        assertEquals("Unable to resolve host", failed.error)
        assertTrue(failed.create_attempted)
        assertNull(failed.server_id)

        fake.calls.clear()
        fake.start = { httpError(503) }
        assertTrue(syncTimers(listOf(running), fake.api).retry)
    }

    @Test
    fun `a refusal marks the record refused and the pass goes on`() = runTest {
        val second = stopped.copy(id = "c2", widget_id = 8)
        val fake =
            FakeApi().apply {
                start = { httpError(400, "Unknown activity type") }
                create = { _, _ -> DataResult.Success(activity("c2", endIso)) }
            }
        val result = syncTimers(listOf(running, second), fake.api)
        assertEquals(2, fake.calls.size)
        val refused = result.records.single()
        assertTrue(refused.refused)
        assertEquals("Unknown activity type", refused.error)
        assertFalse(result.retry)
        assertEquals("c2", result.finished.single().id)

        fake.calls.clear()
        assertTrue(syncTimers(listOf(refused), fake.api).records.single().refused)
        assertTrue(fake.calls.isEmpty())
    }

    @Test
    fun `a discarded refused record is dropped, or deleted when the server has it`() = runTest {
        val refusedStart = running.copy(create_attempted = true, refused = true, error = "Unknown activity type", discarded = true)
        val fake = FakeApi()
        val dropped = syncTimers(listOf(refusedStart), fake.api)
        assertTrue(fake.calls.isEmpty())
        assertTrue(dropped.records.isEmpty())
        assertTrue(dropped.finished.single().discarded)

        val refusedStop = stopped.copy(create_attempted = true, server_id = "s1", refused = true, discarded = true)
        fake.delete = { DataResult.Success(Unit) }
        assertTrue(syncTimers(listOf(refusedStop), fake.api).records.isEmpty())
        assertEquals(listOf("delete s1"), fake.calls)
    }

    @Test
    fun `a delete the server refuses for good is not retried`() = runTest {
        val fake = FakeApi().apply { delete = { httpError(400) } }
        val result = syncTimers(listOf(running.copy(discarded = true, create_attempted = true, server_id = "s1")), fake.api)
        assertEquals(listOf("delete s1"), fake.calls)
        assertTrue(result.records.isEmpty())
        assertFalse(result.retry)

        fake.delete = { httpError(500) }
        assertTrue(syncTimers(listOf(running.copy(discarded = true, create_attempted = true, server_id = "s1")), fake.api).retry)
    }

    @Test
    fun `a refused token or a read-only account stops the run without a retry`() = runTest {
        val fake = FakeApi().apply { start = { httpError(401) } }
        val result = syncTimers(listOf(running), fake.api)
        assertEquals(HttpOutcome.Unauthorized, result.stop?.outcome)
        assertFalse(result.retry)
        assertEquals(listOf(running.copy(create_attempted = true)), result.records)

        fake.start = { httpError(402, "Renew the plan") }
        assertEquals(HttpOutcome.ReadOnly, syncTimers(listOf(running), fake.api).stop?.outcome)
    }

    @Test
    fun `the server's id is used for stop and delete`() = runTest {
        val fake =
            FakeApi().apply {
                start = { DataResult.Success(activity("server-1")) }
                stop = { DataResult.Success(activity("server-1", endIso)) }
                delete = { DataResult.Success(Unit) }
            }
        val started = syncTimers(listOf(running), fake.api).records.single()
        assertEquals("server-1", started.server_id)
        syncTimers(listOf(started.copy(end_millis = t0 + 35 * 60_000)), fake.api)
        syncTimers(listOf(started.copy(discarded = true)), fake.api)
        assertEquals(listOf("start c1 reading $startIso", "stop server-1 $endIso", "delete server-1"), fake.calls)
    }

    @Test
    fun `a retried create after a lost answer uses the same id, and a start that landed is stopped`() = runTest {
        val attempted = stopped.copy(create_attempted = true, fail_count = 1, error = "timeout")
        val fake =
            FakeApi().apply {
                // The lost start reached the server: the create with the same id answers with that running activity.
                create = { _, _ -> DataResult.Success(activity("c1")) }
                stop = { DataResult.Success(activity("c1", endIso)) }
            }
        val result = syncTimers(listOf(attempted), fake.api)
        assertEquals(listOf("create c1 reading $startIso $endIso", "stop c1 $endIso"), fake.calls)
        val done = result.finished.single()
        assertTrue(done.server_done)
        assertEquals(0, done.fail_count)
        assertNull(done.error)
    }

    @Test
    fun `merging keeps what the user changed meanwhile`() {
        val synced = running.copy(create_attempted = true, server_id = "s1")
        val stored = running.copy(end_millis = t0 + 60_000)
        assertEquals(stored.copy(create_attempted = true, server_id = "s1"), mergeSyncedFields(stored, synced))
        val undone = running.copy(single_tap = true, discarded = true)
        val merged = mergeSyncedFields(undone, undone.copy(discarded = false, server_id = "s1", server_done = true))
        assertTrue(merged.discarded)
        assertFalse(merged.isSettled)
    }

    private val config = TimerWidgetConfig(widget_id = 7, activity_types = listOf("reading", "yoga"))

    @Test
    fun `a running record the server no longer lists is cleared`() {
        val started = running.copy(create_attempted = true, server_id = "s1")
        val notYetSent = running.copy(id = "c2", widget_id = 8)
        val result = reconcileTimers(listOf(started, notYetSent, stopped.copy(id = "c3", server_id = "s3")), emptyList(), emptyList(), emptyList())
        assertEquals(listOf("c2", "c3"), result.records.map { it.id })
        assertEquals(listOf(started.copy(discarded = true)), result.cleared)

        val kept = reconcileTimers(listOf(started), emptyList(), emptyList(), listOf(activity("s1")))
        assertEquals(listOf(started), kept.records)
        assertTrue(kept.cleared.isEmpty())
    }

    @Test
    fun `a start that landed after the running list was fetched is not cleared`() {
        val started = running.copy(create_attempted = true, server_id = "s1")
        val result = reconcileTimers(listOf(started), emptyList(), emptyList(), emptyList(), startedBefore = startedTimerIds(listOf(running)))
        assertEquals(listOf(started), result.records)
        assertTrue(result.cleared.isEmpty())
        assertEquals(setOf("c1"), startedTimerIds(listOf(started, running.copy(id = "c2"))))
    }

    @Test
    fun `an idle widget adopts the newest running activity of its types`() {
        val older = activity("s1", type = "yoga", start = timerIso(t0))
        val newer = activity("s2", type = "reading", start = timerIso(t0 + 60_000))
        val other = activity("s3", type = "walk", start = timerIso(t0 + 120_000))
        val result = reconcileTimers(emptyList(), emptyList(), listOf(config), listOf(older, newer, other))
        val adopted = result.adopted.single()
        assertEquals(
            TimerRecord(id = "s2", widget_id = 7, activity_type = "reading", start_millis = t0 + 60_000, create_attempted = true, server_id = "s2"),
            adopted,
        )
        assertEquals(listOf(adopted), result.records)
        assertTrue(reconcileTimers(emptyList(), emptyList(), listOf(config.copy(single_tap = true)), listOf(newer)).adopted.isEmpty())
    }

    @Test
    fun `no adopt when the activity is already tracked or the widget runs`() {
        val tracked = running.copy(id = "c9", widget_id = 8, discarded = true, create_attempted = true, server_id = "s2")
        val running2 = activity("s2", type = "reading")
        assertTrue(reconcileTimers(listOf(tracked), emptyList(), listOf(config), listOf(running2)).adopted.isEmpty())
        assertTrue(reconcileTimers(emptyList(), listOf(tracked), listOf(config), listOf(running2)).adopted.isEmpty())

        val busy = running.copy(activity_type = "yoga")
        assertTrue(reconcileTimers(listOf(busy), emptyList(), listOf(config), listOf(activity("s5"))).adopted.isEmpty())

        val twoWidgets = listOf(config, config.copy(widget_id = 8))
        assertEquals(listOf(7), reconcileTimers(emptyList(), emptyList(), twoWidgets, listOf(activity("s5"))).adopted.map { it.widget_id })
    }

    @Test
    fun `a run whose widget is gone goes to an idle widget of its type, and waits as it is without one`() {
        val stranded = running.copy(widget_id = 3, create_attempted = true, server_id = "s1", timer_id = "t1")
        val moved = reconcileTimers(listOf(stranded), emptyList(), listOf(config), listOf(activity("s1", type = "reading")))
        assertEquals(listOf(stranded.copy(widget_id = 7)), moved.records)
        assertTrue(moved.cleared.isEmpty())

        val other = listOf(config.copy(activity_types = listOf("walk")))
        assertEquals(listOf(stranded), reconcileTimers(listOf(stranded), emptyList(), other, listOf(activity("s1", type = "reading"))).records)
        assertTrue(reconcileTimers(listOf(stranded), emptyList(), listOf(config), emptyList()).records.isEmpty())
    }

    @Test
    fun `spans keep only finished activities`() {
        val spans = timerSpans(listOf(activity("a", endIso), activity("b"), activity("c", "2026-12-06T09:02:00+01:00", start = "2026-12-06T08:27:00+01:00")))
        assertEquals(2, spans.size)
        assertEquals(35 * 60_000L, spans[1].endMillis - spans[1].startMillis)
    }
}
