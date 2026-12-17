package net.aurboda.widget

import kotlinx.serialization.encodeToString
import net.aurboda.ActivityTypeDefinition
import net.aurboda.appJson
import org.junit.Assert.assertEquals
import org.junit.Assert.assertFalse
import org.junit.Assert.assertNull
import org.junit.Assert.assertTrue
import org.junit.Test
import java.time.LocalDate
import java.time.ZoneId
import java.time.ZonedDateTime

class ActivityTimerModelTest {
    private val zone = ZoneId.of("Europe/Stockholm")
    private val t0 = ZonedDateTime.of(2026, 12, 6, 8, 27, 0, 0, zone).toInstant().toEpochMilli()
    private val reading = TimerTypeDisplay("reading", "Reading", "📖", 0xFF0EA5E9.toInt())
    private val timer = TimerWidgetConfig(widget_id = 7, activity_types = listOf("reading"))
    private val single = timer.copy(single_tap = true)

    private fun started(records: List<TimerRecord> = emptyList(), at: Long = t0, id: String = "r1") =
        tapTimer(records, 7, "reading", at, id)

    @Test
    fun `an idle tap starts a timer`() {
        val tap = started()
        assertEquals(TimerTapStatus.Started, tap.status)
        val record = tap.records.single()
        assertEquals(TimerRecord(id = "r1", widget_id = 7, activity_type = "reading", start_millis = t0), record)
        assertTrue(record.isRunning)
    }

    @Test
    fun `a tap on the running timer stops it`() {
        val tap = started(started().records, at = t0 + 35 * 60_000, id = "r2")
        assertEquals(TimerTapStatus.Stopped, tap.status)
        val record = tap.records.single()
        assertEquals(t0 + 35 * 60_000, record.end_millis)
        assertFalse(record.discarded)
    }

    @Test
    fun `a stop under 30 s is a discarded mis-tap, and 30 s is saved`() {
        val underThreshold = started(started().records, at = t0 + 29_900, id = "r2")
        assertEquals(TimerTapStatus.MisTap, underThreshold.status)
        assertTrue(underThreshold.records.single().discarded)
        assertTrue(underThreshold.records.single().mis_tap)
        assertEquals(MIS_TAP_TEXT, timerTapNotice(underThreshold))

        val atThreshold = started(started().records, at = t0 + 30_000, id = "r2")
        assertEquals(TimerTapStatus.Stopped, atThreshold.status)
        assertFalse(atThreshold.records.single().discarded)
        assertNull(timerTapNotice(atThreshold))
    }

    @Test
    fun `discarding drops the running timer and leaves other widgets alone`() {
        val other = TimerRecord(id = "o", widget_id = 8, activity_type = "reading", start_millis = t0)
        val tap = discardRunning(started().records + other, 7)
        assertEquals(TimerTapStatus.Discarded, tap.status)
        assertTrue(tap.records.first { it.id == "r1" }.discarded)
        assertTrue(tap.records.first { it.id == "o" }.isRunning)
        assertEquals(TimerTapStatus.None, discardRunning(tap.records, 7).status)
    }

    @Test
    fun `a widget never has two running records`() {
        var records = emptyList<TimerRecord>()
        for (i in 0 until 5) records = tapTimer(records, 7, "reading", t0 + i * 60_000L, "r$i").records
        assertTrue(records.count { it.widget_id == 7 && it.isRunning } <= 1)
        assertEquals(1, records.count { it.isRunning })
    }

    @Test
    fun `tapping another type on the multi widget stops the running one and starts it`() {
        val running = tapTimer(emptyList(), 9, "yoga", t0, "a").records
        val tap = tapTimer(running, 9, "walk", t0 + 10 * 60_000, "b")
        assertEquals(TimerTapStatus.Switched, tap.status)
        assertEquals(t0 + 10 * 60_000, tap.records.first { it.id == "a" }.end_millis)
        assertEquals("a", tap.stopped?.id)
        assertEquals("walk", tap.records.single { it.isRunning }.activity_type)

        val quick = tapTimer(running, 9, "walk", t0 + 5_000, "b")
        assertTrue(quick.records.first { it.id == "a" }.mis_tap)
        assertEquals(MIS_TAP_TEXT, timerTapNotice(quick))

        val stop = tapTimer(tap.records, 9, "walk", t0 + 20 * 60_000, "c")
        assertEquals(TimerTapStatus.Stopped, stop.status)
        assertTrue(stop.records.none { it.isRunning })
    }

    @Test
    fun `a tap clears the widget's refused record first`() {
        val refused = TimerRecord(id = "x", widget_id = 7, activity_type = "reading", start_millis = t0, refused = true, error = "Unknown type")
        val tap = tapTimer(listOf(refused), 7, "reading", t0 + 60_000, "r2")
        assertEquals(TimerTapStatus.Started, tap.status)
        assertEquals(listOf("r2"), tap.records.map { it.id })
    }

    @Test
    fun `a single-tap widget logs a point at once`() {
        val tap = tapWidget(emptyList(), single, "reading", t0, "p1")
        assertEquals(TimerTapStatus.Logged, tap.status)
        val record = tap.records.single()
        assertTrue(record.single_tap)
        assertNull(record.end_millis)
        assertFalse(record.isRunning)
    }

    @Test
    fun `a single-tap widget stops a timer left running from before`() {
        val tap = tapWidget(started().records, single, "reading", t0 + 60_000, "p1")
        assertEquals(TimerTapStatus.Stopped, tap.status)
    }

    @Test
    fun `a timer running from before a type change keeps its type until stopped`() {
        val yoga = timer.copy(activity_types = listOf("yoga"))
        val records = started().records
        assertEquals("reading", singleTimerType(yoga, records))
        assertTrue(isTimerTapType(yoga, records, "reading"))
        assertEquals(TimerTapStatus.Stopped, tapWidget(records, yoga, "reading", t0 + 60_000, "r2").status)

        val idle = records.map { it.copy(end_millis = t0 + 60_000) }
        assertEquals("yoga", singleTimerType(yoga, idle))
        assertFalse(isTimerTapType(yoga, idle, "reading"))
        assertTrue(isTimerTapType(yoga, idle, "yoga"))
    }

    @Test
    fun `a log can be undone within 10 minutes, from the list or from the last result`() {
        val logged = tapWidget(emptyList(), single, "reading", t0, "p1").records
        val undone = undoLog(logged, null, 7, t0 + 9 * 60_000)
        assertEquals(TimerTapStatus.Undone, undone.status)
        assertTrue(undone.records.single().discarded)
        assertFalse(undone.clearLast)

        val settled = logged.single().copy(create_attempted = true, server_id = "s1", server_done = true)
        val fromLast = undoLog(emptyList(), settled, 7, t0 + 9 * 60_000)
        assertEquals(TimerTapStatus.Undone, fromLast.status)
        assertTrue(fromLast.clearLast)
        assertEquals(settled.copy(discarded = true), fromLast.records.single())

        assertEquals(TimerTapStatus.None, undoLog(logged, null, 7, t0 + TIMER_UNDO_MILLIS).status)
        assertEquals(TimerTapStatus.None, undoLog(emptyList(), settled, 7, t0 + 11 * 60_000).status)
    }

    private fun view(
        config: TimerWidgetConfig? = timer,
        records: List<TimerRecord> = emptyList(),
        last: TimerRecord? = null,
        totals: TimerDayTotals? = null,
        bucket: TimerBucket = TimerBucket.Medium,
        now: Long = t0,
    ) = timerWidgetView(config, reading, records, last, totals, bucket, now, zone)

    @Test
    fun `idle shows the name and today's total, with yesterday on the wide size`() {
        val totals = TimerDayTotals(today_millis = 0, yesterday_millis = 45 * 60_000)
        val medium = view(totals = totals)
        assertEquals(TimerWidgetKind.Idle, medium.kind)
        assertEquals("Reading", medium.title)
        assertEquals("Today 0 min", medium.subtitle)
        assertEquals("Today 0 min · yesterday 45 min", view(totals = totals, bucket = TimerBucket.Wide).subtitle)
        assertEquals(TimerButton.Play, medium.button)
        assertFalse(medium.tapFinishes)
        assertEquals("Tap to start", view().subtitle)
        assertEquals(TimerWidgetKind.Unconfigured, view(config = null).kind)
    }

    @Test
    fun `running shows the chronometer, since when, and the discard`() {
        val records = started().records
        val medium = view(records = records, totals = TimerDayTotals(today_millis = 12 * 60_000), now = t0 + 60_000)
        assertEquals(TimerWidgetKind.Running, medium.kind)
        assertEquals(t0, medium.runningSince)
        assertEquals("since 08:27", medium.subtitle)
        assertTrue(medium.showDiscard)
        assertTrue(medium.tapFinishes)
        assertEquals(TimerButton.Stop, medium.button)
        val wide = view(records = records, totals = TimerDayTotals(today_millis = 12 * 60_000), bucket = TimerBucket.Wide)
        assertEquals("Reading · since 08:27 · today 12 min", wide.subtitle)
    }

    @Test
    fun `a finished run shows saved once on the server and pending before`() {
        val stopped = TimerRecord(id = "r1", widget_id = 7, activity_type = "reading", start_millis = t0, end_millis = t0 + 35 * 60_000)
        val pending = view(records = listOf(stopped))
        assertEquals(TimerWidgetKind.Pending, pending.kind)
        assertEquals("Saved · 35 min", pending.title)
        assertEquals(PENDING_TEXT, pending.subtitle)
        assertNull(pending.detailsId)

        val saved = view(last = stopped.copy(create_attempted = true, server_id = "s1", server_done = true))
        assertEquals(TimerWidgetKind.Saved, saved.kind)
        assertEquals("Saved · 35 min", saved.title)
        assertEquals("08:27–09:02", saved.subtitle)
        assertEquals("s1", saved.detailsId)
        assertFalse(saved.tapFinishes)
    }

    @Test
    fun `a mis-tap and a refusal show until the next tap, a discard shows idle`() {
        val misTap = started(started().records, at = t0 + 5_000, id = "x").records
        assertEquals(TimerWidgetKind.MisTap, view(records = misTap).kind)
        assertEquals(MIS_TAP_TEXT, view(last = misTap.single()).subtitle)

        val refused = started().records.map { it.copy(refused = true, error = "Unknown activity type") }
        val notSaved = view(records = refused)
        assertEquals(TimerWidgetKind.NotSaved, notSaved.kind)
        assertEquals("Not saved", notSaved.title)
        assertEquals("Unknown activity type", notSaved.subtitle)

        assertEquals(TimerWidgetKind.Idle, view(records = discardRunning(started().records, 7).records).kind)
    }

    @Test
    fun `a single-tap log shows logged with undo for 10 minutes, then last`() {
        val logged = tapWidget(emptyList(), single, "reading", t0, "p1").records
        val fresh = view(config = single, records = logged, now = t0 + 60_000)
        assertEquals(TimerWidgetKind.Logged, fresh.kind)
        assertEquals("Logged 08:27", fresh.title)
        assertEquals(PENDING_TEXT, fresh.subtitle)
        assertTrue(fresh.showUndo)
        assertNull(fresh.detailsId)
        assertEquals(TimerButton.Plus, fresh.button)

        val onServer = logged.single().copy(create_attempted = true, server_id = "s1", server_done = true)
        assertEquals("s1", view(config = single, last = onServer, now = t0 + 60_000).detailsId)

        val later = view(config = single, last = onServer, now = t0 + TIMER_UNDO_MILLIS)
        assertEquals(TimerWidgetKind.Idle, later.kind)
        assertEquals("Last 08:27", later.subtitle)
        assertFalse(later.showUndo)
        assertTrue(later.tapFinishes)
        assertEquals("Last yesterday 08:27", view(config = single, last = onServer, now = t0 + 24 * 3_600_000L).subtitle)
        assertEquals("Tap to log", view(config = single).subtitle)
    }

    @Test
    fun `the multi widget shows the running slot's chronometer`() {
        val types = listOf("yoga", "walk").map { TimerTypeDisplay(it, it, "•", TIMER_NEUTRAL_COLOR) }
        val config = TimerWidgetConfig(widget_id = 9, activity_types = listOf("yoga", "walk"))
        val records = tapTimer(emptyList(), 9, "walk", t0, "a").records
        val slots = timerSlotViews(config, types, records, t0 + 1_000)
        assertEquals(listOf(null, t0), slots.map { it.runningSince })
        assertEquals(listOf(false, false), slots.map { it.countDown })
    }

    // --- Timers with sounds -----------------------------------------------------------------------------

    private val sit =
        TimerSpec(
            id = "sit-12",
            at_length = TIMER_AT_LENGTH_STOP,
            bells = listOf(TimerBellSpec(TimerSoundSpec("gong", 1), every_s = 120)),
            count_in_s = 10,
            end_sound = TimerSoundSpec("bell", 3),
            length_s = 720,
            start_sound = TimerSoundSpec("gong", 1),
        )

    private fun startedWithTimer(at: Long = t0) = tapTimer(emptyList(), 7, "reading", at, "r1", sit)

    @Test
    fun `a tap with a timer starts at the start sound, after the count-in`() {
        val tap = startedWithTimer()
        assertEquals(TimerTapStatus.Started, tap.status)
        val record = tap.records.single()
        assertEquals(t0 + 10_000, record.start_millis)
        assertEquals(t0, record.count_in_from_millis)
        assertEquals("sit-12", record.timer_id)
        assertTrue(record.isCountingIn(t0 + 9_999))
        assertFalse(record.isCountingIn(t0 + 10_000))
    }

    @Test
    fun `a tap in the count-in cancels, and nothing is ever sent`() {
        val tap = tapTimer(startedWithTimer().records, 7, "reading", t0 + 5_000, "r2", sit)
        assertEquals(TimerTapStatus.Cancelled, tap.status)
        val record = tap.records.single()
        assertTrue(record.discarded)
        assertFalse(record.mis_tap)
        assertFalse(record.create_attempted)
        assertNull(timerTapNotice(tap))
    }

    @Test
    fun `a tap while running stops, the mis-tap rule counting from the start sound`() {
        val misTap = tapTimer(startedWithTimer().records, 7, "reading", t0 + 10_000 + 29_000, "r2", sit)
        assertEquals(TimerTapStatus.MisTap, misTap.status)
        val stop = tapTimer(startedWithTimer().records, 7, "reading", t0 + 10_000 + 30_000, "r2", sit)
        assertEquals(TimerTapStatus.Stopped, stop.status)
        assertEquals(t0 + 40_000, stop.records.single().end_millis)
    }

    @Test
    fun `the notification's stop in the count-in cancels`() {
        val tap = stopRecord(startedWithTimer().records, "r1", t0 + 2_000)
        assertEquals(TimerTapStatus.Cancelled, tap.status)
        assertTrue(tap.records.single().discarded)
    }

    @Test
    fun `the player stops a timer at exactly its length`() {
        val tap = stopRecordAt(startedWithTimer().records, "r1", t0 + 10_000 + 720_000)
        assertEquals(TimerTapStatus.Stopped, tap.status)
        assertEquals(t0 + 730_000, tap.records.single().end_millis)
        assertFalse(tap.records.single().discarded)
        assertEquals(TimerTapStatus.None, stopRecordAt(tap.records, "r1", t0 + 999_000).status)
    }

    @Test
    fun `single tap ignores the timer`() {
        val config = single.copy(timer_ids = mapOf("reading" to "sit-12"))
        val tap = tapWidget(emptyList(), config, "reading", t0, "r1", sit)
        assertEquals(TimerTapStatus.Logged, tap.status)
        assertNull(tap.records.single().timer_id)
        assertNull(configTimerId(config, "reading"))
        assertFalse(tapStartsTimerSound(config, "reading"))
        assertTrue(tapStartsTimerSound(timer.copy(timer_ids = mapOf("reading" to "sit-12")), "reading"))
    }

    @Test
    fun `the widget shows get ready and counts down in the count-in, then the length`() {
        val records = startedWithTimer().records
        val counting = timerWidgetView(timer, reading, records, null, null, TimerBucket.Medium, t0 + 3_000, zone) { sit }
        assertEquals(TimerWidgetKind.Running, counting.kind)
        assertEquals(GET_READY_TEXT, counting.subtitle)
        assertTrue(counting.countDown)
        assertEquals(t0 + 10_000, counting.runningSince)

        val running = timerWidgetView(timer, reading, records, null, null, TimerBucket.Medium, t0 + 60_000, zone) { sit }
        assertFalse(running.countDown)
        assertEquals("of 12:00 · since 08:27", running.subtitle)
        val wide = timerWidgetView(timer, reading, records, null, null, TimerBucket.Wide, t0 + 60_000, zone) { sit }
        assertEquals("Reading of 12:00 · since 08:27", wide.subtitle)
    }

    @Test
    fun `the multi widget counts down the slot in its count-in`() {
        val types = listOf("yoga", "walk").map { TimerTypeDisplay(it, it, "•", TIMER_NEUTRAL_COLOR) }
        val config = TimerWidgetConfig(widget_id = 9, activity_types = listOf("yoga", "walk"))
        val records = tapTimer(emptyList(), 9, "walk", t0, "a", sit).records
        assertEquals(listOf(false, true), timerSlotViews(config, types, records, t0 + 1_000).map { it.countDown })
    }

    @Test
    fun `finds a type's timer among the cached types`() {
        val types = listOf(ActivityTypeDefinition(name = "reading", displayName = "Reading", timers = listOf(sit)))
        assertEquals(sit, typeTimer(types, "reading", "sit-12"))
        assertNull(typeTimer(types, "reading", "gone"))
        assertNull(typeTimer(types, "yoga", "sit-12"))
        assertNull(typeTimer(types, "reading", null))
    }

    @Test
    fun `a timer sent as one finished activity carries the facts a start would have`() {
        assertEquals(
            """{"timer_id":"sit-12","planned_length_s":720,"stops_at_length":true}""",
            timerCreateData("sit-12", sit).toString(),
        )
        assertEquals(
            """{"timer_id":"gone","stops_at_length":false}""",
            timerCreateData("gone", null).toString(),
        )
        assertNull(timerCreateData(null, sit))
    }

    @Test
    fun `the picker keeps the timers of the picked types that still have them`() {
        val timers = mapOf("reading" to listOf(sit))
        assertEquals(mapOf("reading" to "sit-12"), pickedTimerIds(mapOf("reading" to "sit-12", "yoga" to "y1"), listOf("reading", "yoga"), timers))
        assertEquals(emptyMap<String, String>(), pickedTimerIds(mapOf("reading" to "gone"), listOf("reading"), timers))
        assertEquals(emptyMap<String, String>(), pickedTimerIds(mapOf("reading" to "sit-12"), listOf("yoga"), timers))
    }

    @Test
    fun `a config with timers and a record with a timer round-trip through JSON`() {
        val config = timer.copy(timer_ids = mapOf("reading" to "sit-12"))
        assertEquals(config, appJson.decodeFromString<TimerWidgetConfig>(appJson.encodeToString(config)))
        val record = startedWithTimer().records.single()
        assertEquals(record, appJson.decodeFromString<TimerRecord>(appJson.encodeToString(record)))
    }

    @Test
    fun `buckets by width`() {
        assertEquals(TimerBucket.Small, timerBucket(100f))
        assertEquals(TimerBucket.Medium, timerBucket(180f))
        assertEquals(TimerBucket.Wide, timerBucket(320f))
    }

    @Test
    fun `totals are clipped to the local days`() {
        val now = ZonedDateTime.of(2026, 12, 6, 12, 0, 0, 0, zone).toInstant().toEpochMilli()
        fun at(day: Int, hour: Int, minute: Int = 0) = ZonedDateTime.of(2026, 12, day, hour, minute, 0, 0, zone).toInstant().toEpochMilli()
        val spans =
            listOf(
                TimerSpan("yoga", at(5, 23, 30), at(6, 0, 30)),
                TimerSpan("yoga", at(6, 8), at(6, 8, 12)),
                TimerSpan("yoga", at(4, 23), at(5, 1)),
                TimerSpan("walk", at(5, 10), at(5, 10, 20)),
            )
        val totals = sumTimerTotals(spans, zone, now)
        assertEquals("2026-12-06", totals.date)
        assertEquals(TimerDayTotals(today_millis = 42 * 60_000, yesterday_millis = 90 * 60_000), totals.by_type["yoga"])
        assertEquals(TimerDayTotals(today_millis = 0, yesterday_millis = 20 * 60_000), totals.by_type["walk"])
        assertEquals(ZonedDateTime.of(2026, 12, 5, 0, 0, 0, 0, zone).toInstant().toEpochMilli(), timerTotalsWindowStart(zone, now))
    }

    @Test
    fun `cached totals roll over a day and expire after two`() {
        val totals = TimerTotals("2026-12-05", mapOf("yoga" to TimerDayTotals(today_millis = 600_000, yesterday_millis = 60_000)))
        assertEquals(TimerDayTotals(600_000, 60_000), timerTotalsFor(totals, "yoga", LocalDate.of(2026, 12, 5)))
        assertEquals(TimerDayTotals(0, 600_000), timerTotalsFor(totals, "yoga", LocalDate.of(2026, 12, 6)))
        assertEquals(TimerDayTotals(), timerTotalsFor(totals, "walk", LocalDate.of(2026, 12, 5)))
        assertNull(timerTotalsFor(totals, "yoga", LocalDate.of(2026, 12, 7)))
        assertNull(timerTotalsFor(null, "yoga", LocalDate.of(2026, 12, 5)))
    }

    @Test
    fun `records and configs round-trip through JSON and tolerate unknown and missing fields`() {
        val record = TimerRecord(id = "r1", widget_id = 7, activity_type = "reading", start_millis = t0, end_millis = t0 + 1, server_id = "s1")
        assertEquals(record, appJson.decodeFromString<TimerRecord>(appJson.encodeToString(record)))
        assertEquals(timer, appJson.decodeFromString<TimerWidgetConfig>(appJson.encodeToString(timer)))
        val old = """{"id":"r1","widget_id":7,"activity_type":"reading","start_millis":5,"later_field":true}"""
        assertEquals(TimerRecord(id = "r1", widget_id = 7, activity_type = "reading", start_millis = 5), appJson.decodeFromString<TimerRecord>(old))
        val config = """{"widget_id":3,"activity_types":["yoga","walk"],"colour":"red"}"""
        assertEquals(TimerWidgetConfig(widget_id = 3, activity_types = listOf("yoga", "walk")), appJson.decodeFromString<TimerWidgetConfig>(config))
    }

    @Test
    fun `type display falls back to the name and a neutral colour`() {
        assertEquals(TimerTypeDisplay("cold_plunge", "cold_plunge", "C", TIMER_NEUTRAL_COLOR), timerTypeDisplay("cold_plunge", null))
        val yoga = ActivityTypeDefinition(name = "yoga", displayName = "Yoga", color = "#10b981", icon = "🧎")
        assertEquals(TimerTypeDisplay("yoga", "Yoga", "🧎", 0xFF10B981.toInt()), timerTypeDisplay("yoga", yoga))
        assertEquals(0xFFAABBCC.toInt(), parseHexColor("#abc"))
        assertEquals(0x80102030.toInt(), parseHexColor("#80102030"))
        assertNull(parseHexColor("teal"))
    }

    @Test
    fun `a picture icon shows as the first letter`() {
        val nicotine = ActivityTypeDefinition(name = "nicotine", displayName = "Nicotine", icon = "https://example.org/snus.png")
        assertEquals("N", timerTypeDisplay("nicotine", nicotine).icon)
        assertTrue(isImageIcon("/api/uploads/icon.png"))
        assertFalse(isImageIcon("🧘"))
    }

    @Test
    fun `timer rows list every timer and pick its type with it`() {
        val sit = TimerSpec(id = "s12", length_s = 720)
        val yoga = TimerTypeDisplay("yoga", "Yoga", "🧎", 0)
        val rows = timerPickerRows(listOf(reading, yoga), mapOf("yoga" to listOf(sit)))
        assertEquals(listOf(TimerPickerRow(yoga, sit)), rows)

        assertEquals(TimerPick(listOf("yoga"), mapOf("yoga" to "s12")), pickTimerRow(listOf("reading"), emptyMap(), "yoga", "s12", multi = false))
        assertEquals(TimerPick(listOf("reading", "yoga"), mapOf("yoga" to "s12")), pickTimerRow(listOf("reading"), emptyMap(), "yoga", "s12", multi = true))
        assertEquals(TimerPick(listOf("reading"), emptyMap()), pickTimerRow(listOf("reading", "yoga"), mapOf("yoga" to "s12"), "yoga", "s12", multi = true))
        assertEquals(TimerPick(listOf("yoga"), mapOf("yoga" to "s20")), pickTimerRow(listOf("yoga"), mapOf("yoga" to "s12"), "yoga", "s20", multi = true))
        val full = listOf("a", "b", "c", "d")
        assertEquals(TimerPick(full, emptyMap()), pickTimerRow(full, emptyMap(), "yoga", "s12", multi = true))
    }

    @Test
    fun `durations and the notification text`() {
        assertEquals("45 s", timerDuration(45_000))
        assertEquals("35 min", timerDuration(35 * 60_000 + 12_000))
        assertEquals("1 h 20 min", timerDuration(80 * 60_000))
        assertEquals("2 h", timerDuration(120 * 60_000))
        assertEquals("Started 08:27", timerNotificationText(started().records.single(), zone))
        assertEquals("📖 Reading", timerNotificationTitle(reading))
    }

    @Test
    fun `the picker takes one type, or 2 to 4 in tap order`() {
        assertEquals(listOf("walk"), toggleTimerPick(listOf("yoga"), "walk", multi = false))
        assertEquals(listOf("yoga", "walk"), toggleTimerPick(listOf("yoga"), "walk", multi = true))
        assertEquals(listOf("walk"), toggleTimerPick(listOf("yoga", "walk"), "yoga", multi = true))
        assertEquals(listOf("a", "b", "c", "d"), toggleTimerPick(listOf("a", "b", "c", "d"), "e", multi = true))
        assertTrue(isValidTimerSelection(listOf("a"), multi = false))
        assertFalse(isValidTimerSelection(listOf("a"), multi = true))
        assertTrue(isValidTimerSelection(listOf("a", "b"), multi = true))
        assertFalse(isValidTimerSelection(emptyList(), multi = false))
    }
}
