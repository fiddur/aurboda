package net.aurboda.widget

import java.time.Instant
import java.time.LocalDate
import java.time.ZoneId
import java.time.format.DateTimeFormatter
import java.util.Locale

private fun dayOf(millis: Long, zone: ZoneId): LocalDate = Instant.ofEpochMilli(millis).atZone(zone).toLocalDate()

/** Whether [fetchedAt] was today; so is one in the future, from a clock that was set back since. */
fun isFromToday(fetchedAt: Long, now: Long, zone: ZoneId): Boolean = !dayOf(fetchedAt, zone).isBefore(dayOf(now, zone))

private fun whenText(fetchedAt: Long, now: Long, zone: ZoneId, locale: Locale, yesterday: (time: String) -> String): String {
    val at = Instant.ofEpochMilli(fetchedAt).atZone(zone)
    val today = dayOf(now, zone)
    fun text(pattern: String) = DateTimeFormatter.ofPattern(pattern, locale).format(at)
    return when {
        isFromToday(fetchedAt, now, zone) -> text("HH:mm")
        at.toLocalDate() == today.minusDays(1) -> yesterday(text("HH:mm"))
        at.year == today.year -> text("d MMM")
        else -> text("d MMM yyyy")
    }
}

/** What marks values kept from an earlier load: "updated 22:10", "updated yesterday 22:10" or "updated 28 Dec". */
fun updatedText(fetchedAt: Long, now: Long, zone: ZoneId, locale: Locale = Locale.getDefault()): String =
    "updated ${whenText(fetchedAt, now, zone, locale) { "yesterday $it" }}"

/** [updatedText] where it begins a line of its own. */
fun updatedLine(fetchedAt: Long, now: Long, zone: ZoneId, locale: Locale = Locale.getDefault()): String =
    updatedText(fetchedAt, now, zone, locale).replaceFirstChar(Char::uppercaseChar)

/** [updatedText] for where there is little room: "22:10", "yesterday" or "28 Dec". */
fun updatedShortText(fetchedAt: Long, now: Long, zone: ZoneId, locale: Locale = Locale.getDefault()): String =
    whenText(fetchedAt, now, zone, locale) { "yesterday" }
