package net.aurboda.ble

import android.content.Context
import android.util.Log
import kotlinx.serialization.Serializable
import kotlinx.serialization.encodeToString
import kotlinx.serialization.json.Json
import kotlinx.serialization.json.buildJsonObject
import kotlinx.serialization.json.put
import net.aurboda.PendingActivityPayload
import java.time.Instant
import java.time.ZoneId
import java.time.format.DateTimeFormatter
import kotlin.math.roundToLong

const val AUTO_LOG_PAUSE_LIMIT_MS = 5 * 60_000L
const val AUTO_LOG_MIN_MOVING_MS = 60_000L
const val AUTO_LOG_MAX_STEP_MS = 10_000L
const val AUTO_LOG_RUNNING_KMH = 6.5f
const val AUTO_LOG_RUNNING_SHARE = 0.2
const val TREADMILL_RUN_TYPE = "running_treadmill"
const val TREADMILL_WALK_TYPE = "walking"

/**
 * [last_active_millis] is the last moving reading, or the first zero right after one. The activity
 * ends there, so the pause that ends a session is never part of it. A zero that follows a dropout
 * does not count: the belt may have stopped at any time in the gap.
 */
@Serializable
data class TreadmillSession(
  val start_millis: Long,
  val last_active_millis: Long,
  val last_reading_millis: Long,
  val last_speed_kmh: Float,
  val moving_millis: Long = 0,
  val fast_millis: Long = 0,
  val distance_meters: Double = 0.0,
)

data class FinishedTreadmillSession(
  val start_millis: Long,
  val end_millis: Long,
  val moving_millis: Long,
  val fast_millis: Long,
  val distance_meters: Double,
)

data class AutoLogStep(
  val session: TreadmillSession?,
  val finished: FinishedTreadmillSession? = null,
)

private fun TreadmillSession.finish() =
  FinishedTreadmillSession(
    start_millis = start_millis,
    end_millis = last_active_millis,
    moving_millis = moving_millis,
    fast_millis = fast_millis,
    distance_meters = distance_meters,
  )

private fun TreadmillSession.next(
  timestampMillis: Long,
  kmh: Float,
): TreadmillSession {
  val elapsed = timestampMillis - last_reading_millis
  if (elapsed <= 0) return this
  val moved = elapsed <= AUTO_LOG_MAX_STEP_MS && last_speed_kmh > 0f
  val fast = moved && last_speed_kmh >= AUTO_LOG_RUNNING_KMH
  val stepMeters = (last_speed_kmh + kmh) / 2 / 3.6 * elapsed / 1000.0
  return copy(
    last_active_millis = if (kmh > 0f || moved) timestampMillis else last_active_millis,
    last_reading_millis = timestampMillis,
    last_speed_kmh = kmh,
    moving_millis = if (moved) moving_millis + elapsed else moving_millis,
    fast_millis = if (fast) fast_millis + elapsed else fast_millis,
    distance_meters = if (moved) distance_meters + stepMeters else distance_meters,
  )
}

private fun startedSession(
  timestampMillis: Long,
  kmh: Float,
): TreadmillSession? =
  if (kmh > 0f) {
    TreadmillSession(
      start_millis = timestampMillis,
      last_active_millis = timestampMillis,
      last_reading_millis = timestampMillis,
      last_speed_kmh = kmh,
    )
  } else {
    null
  }

fun onTreadmillSpeed(
  session: TreadmillSession?,
  timestampMillis: Long,
  kmh: Float,
): AutoLogStep {
  val ticked = onTreadmillTick(session, timestampMillis)
  val next = ticked.session?.next(timestampMillis, kmh) ?: startedSession(timestampMillis, kmh)
  return AutoLogStep(next, ticked.finished)
}

fun onTreadmillTick(
  session: TreadmillSession?,
  nowMillis: Long,
): AutoLogStep =
  if (session != null && nowMillis - session.last_active_millis > AUTO_LOG_PAUSE_LIMIT_MS) {
    AutoLogStep(null, session.finish())
  } else {
    AutoLogStep(session)
  }

fun onTreadmillGone(session: TreadmillSession?): AutoLogStep = AutoLogStep(null, session?.finish())

fun treadmillActivityType(finished: FinishedTreadmillSession): String =
  if (finished.moving_millis > 0 && finished.fast_millis >= finished.moving_millis * AUTO_LOG_RUNNING_SHARE) {
    TREADMILL_RUN_TYPE
  } else {
    TREADMILL_WALK_TYPE
  }

fun autoLoggedTreadmillActivity(finished: FinishedTreadmillSession): PendingActivityPayload? {
  if (finished.moving_millis < AUTO_LOG_MIN_MOVING_MS) return null
  val metres = finished.distance_meters.roundToLong()
  return PendingActivityPayload(
    activity_type = treadmillActivityType(finished),
    start_time = Instant.ofEpochMilli(finished.start_millis).toString(),
    end_time = Instant.ofEpochMilli(finished.end_millis).toString(),
    data = if (metres > 0) buildJsonObject { put("distance", metres) } else null,
  )
}

fun autoLogCaption(
  since: Instant?,
  zone: ZoneId,
): String =
  if (since != null) {
    "Activity running since ${DateTimeFormatter.ofPattern("HH:mm").withZone(zone).format(since)}"
  } else {
    "Starts when the belt moves. Ends at disconnect or after a 5 minute pause."
  }

private const val PREFS_NAME = "treadmill_auto_log"
private const val KEY_ENABLED = "enabled"
private const val KEY_OPEN_SESSION = "open_session"
private const val AUTO_LOG_TAG = "TreadmillAutoLogPrefs"

object TreadmillAutoLogPrefs {
  private val json = Json { ignoreUnknownKeys = true }

  fun isEnabled(context: Context): Boolean = prefs(context).getBoolean(KEY_ENABLED, false)

  fun setEnabled(
    context: Context,
    enabled: Boolean,
  ) {
    prefs(context).edit().putBoolean(KEY_ENABLED, enabled).apply()
  }

  fun openSession(context: Context): TreadmillSession? {
    val raw = prefs(context).getString(KEY_OPEN_SESSION, null) ?: return null
    return try {
      json.decodeFromString<TreadmillSession>(raw)
    } catch (e: Exception) {
      Log.e(AUTO_LOG_TAG, "Failed to parse the open treadmill session", e)
      null
    }
  }

  fun saveOpenSession(
    context: Context,
    session: TreadmillSession?,
  ) {
    val editor = prefs(context).edit()
    if (session == null) {
      editor.remove(KEY_OPEN_SESSION)
    } else {
      editor.putString(KEY_OPEN_SESSION, json.encodeToString(session))
    }
    editor.apply()
  }

  private fun prefs(context: Context) = context.getSharedPreferences(PREFS_NAME, Context.MODE_PRIVATE)
}
