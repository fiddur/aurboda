package net.aurboda

import kotlinx.serialization.json.Json
import kotlinx.serialization.json.JsonElement
import kotlinx.serialization.json.JsonObject
import kotlinx.serialization.json.JsonPrimitive

enum class AddWhen { Now, Earlier, Moment }

/** The mode for a picked type: the one chosen by hand, else the one last used for it, else Starting now. */
fun whenModeFor(
    type: String,
    stored: Map<String, AddWhen>,
    pickedByHand: Boolean,
    current: AddWhen,
): AddWhen = if (pickedByHand) current else stored[type] ?: AddWhen.Now

fun encodeWhenModes(modes: Map<String, AddWhen>): String =
    JsonObject(modes.mapValues { (_, mode) -> JsonPrimitive(mode.name) }).toString()

/** The modes [encodeWhenModes] wrote, without those this version does not know; empty for anything else. */
fun decodeWhenModes(stored: String?): Map<String, AddWhen> {
    val element = stored?.let { runCatching { Json.parseToJsonElement(it) }.getOrNull() }
    val names = element as? JsonObject ?: return emptyMap()
    return names.entries.mapNotNull { (type, name) ->
        AddWhen.entries.firstOrNull { JsonPrimitive(it.name) == name }?.let { type to it }
    }.toMap()
}

const val ADD_EARLIER_DEFAULT_MILLIS = 60 * 60_000L

fun addSubmitLabel(whenMode: AddWhen, submitting: Boolean): String =
    when (whenMode) {
        AddWhen.Now -> if (submitting) "Starting..." else "Start timer"
        AddWhen.Earlier, AddWhen.Moment -> if (submitting) "Adding..." else "Add activity"
    }

fun addLengthLabel(startMillis: Long, endMillis: Long): String? {
    if (endMillis < startMillis) return null
    val totalMinutes = (endMillis - startMillis) / 60_000L
    val hours = totalMinutes / 60
    val minutes = totalMinutes % 60
    return when {
        hours == 0L -> "$minutes min"
        minutes == 0L -> "$hours h"
        else -> "$hours h $minutes min"
    }
}

fun addActivityTimes(
    whenMode: AddWhen,
    nowMillis: Long,
    startMillis: Long,
    endMillis: Long,
    momentMillis: Long,
): Pair<Long, Long?> =
    when (whenMode) {
        AddWhen.Now -> nowMillis to null
        AddWhen.Earlier -> startMillis to endMillis
        AddWhen.Moment -> momentMillis to null
    }

fun withInProgress(data: JsonObject?): JsonObject =
    JsonObject((data ?: emptyMap<String, JsonElement>()) + ("in_progress" to JsonPrimitive(true)))
