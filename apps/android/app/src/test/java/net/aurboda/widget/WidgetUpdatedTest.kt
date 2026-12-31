package net.aurboda.widget

import org.junit.Assert.assertEquals
import org.junit.Assert.assertFalse
import org.junit.Assert.assertTrue
import org.junit.Test
import java.time.LocalDateTime
import java.time.ZoneId
import java.util.Locale

class WidgetUpdatedTest {
    private val zone = ZoneId.of("Europe/Stockholm")
    private val now = "2026-12-31T08:00"

    private fun at(local: String) = LocalDateTime.parse(local).atZone(zone).toInstant().toEpochMilli()

    private fun texts(fetchedAt: String, now: String = this.now) =
        updatedText(at(fetchedAt), at(now), zone, Locale.ENGLISH) to updatedShortText(at(fetchedAt), at(now), zone, Locale.ENGLISH)

    @Test
    fun `the same day has the time`() {
        assertEquals("updated 00:00" to "00:00", texts("2026-12-31T00:00"))
        assertEquals("updated 07:59" to "07:59", texts("2026-12-31T07:59"))
    }

    @Test
    fun `yesterday begins at midnight in the phone's zone`() {
        assertEquals("updated yesterday 23:59" to "yesterday", texts("2026-12-30T23:59", now = "2026-12-31T00:01"))
        assertEquals("updated yesterday 00:00" to "yesterday", texts("2026-12-30T00:00"))
        assertEquals("updated yesterday 22:10" to "yesterday", texts("2026-12-31T22:10", now = "2027-01-01T08:00"))
    }

    @Test
    fun `an earlier day has its date, with the year when that is another`() {
        assertEquals("updated 28 Dec" to "28 Dec", texts("2026-12-28T22:10"))
        assertEquals("updated 28 Dec 2026" to "28 Dec 2026", texts("2026-12-28T22:10", now = "2027-01-02T08:00"))
    }

    @Test
    fun `a time in the future, from a clock set back, reads as the same day`() {
        assertEquals("updated 22:10" to "22:10", texts("2027-01-03T22:10"))
        assertTrue(isFromToday(at("2027-01-03T22:10"), at(now), zone))
        assertFalse(isFromToday(at("2026-12-30T23:59"), at(now), zone))
    }

    @Test
    fun `it can begin a line`() {
        assertEquals("Updated yesterday 22:10", updatedLine(at("2026-12-30T22:10"), at(now), zone, Locale.ENGLISH))
    }
}
