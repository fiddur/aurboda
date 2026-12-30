package net.aurboda.ble

import android.content.Context
import android.content.SharedPreferences
import android.util.Log
import kotlinx.serialization.Serializable
import kotlinx.serialization.encodeToString
import kotlinx.serialization.json.Json
import kotlinx.serialization.json.buildJsonObject
import kotlinx.serialization.json.put
import net.aurboda.AccountName
import net.aurboda.PendingActivityPayload
import java.time.Instant
import java.time.ZoneId
import java.time.format.DateTimeFormatter
import java.util.Locale
import kotlin.math.roundToLong

const val AUTO_LOG_PAUSE_LIMIT_MS = 5 * 60_000L
const val AUTO_LOG_MIN_MOVING_MS = 60_000L
const val AUTO_LOG_MAX_STEP_MS = 10_000L
const val AUTO_LOG_OUTCOME_SHOWN_MS = 24 * 60 * 60_000L
const val AUTO_LOG_RUNNING_KMH = 6.5f
const val AUTO_LOG_RUNNING_SHARE = 0.2
const val TREADMILL_RUN_TYPE = "running_treadmill"
const val TREADMILL_WALK_TYPE = "walking"

/**
 * [last_active_millis] is the last moving reading, or the first zero right after one. The activity
 * ends there, so the pause that ends a session is never part of it. A zero that follows a dropout
 * does not count: the belt may have stopped at any time in the gap. [account] is the one signed in
 * when the belt started: null with nobody signed in, and in a session an older version stored.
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
  val account: AccountName? = null,
)

data class FinishedTreadmillSession(
  val start_millis: Long,
  val end_millis: Long,
  val moving_millis: Long,
  val fast_millis: Long,
  val distance_meters: Double,
  val account: AccountName?,
)

/**
 * What was done with a session that qualified for an activity. [logged] means queued, not yet sent. [account] is the
 * only one it is shown to and logged for: null in one an older version stored, until [TreadmillAutoLogPrefs.moveOutcomes].
 */
@Serializable
data class TreadmillSessionOutcome(
  val start_millis: Long,
  val end_millis: Long,
  val moving_millis: Long,
  val fast_millis: Long,
  val distance_meters: Double,
  val logged: Boolean,
  val account: AccountName? = null,
)

data class AutoLogStep(
  val session: TreadmillSession?,
  val finished: FinishedTreadmillSession? = null,
)

/** The open sessions by the treadmill's device address, and those the step ended. */
data class AutoLogSteps(
  val sessions: Map<String, TreadmillSession>,
  val finished: List<FinishedTreadmillSession> = emptyList(),
)

private fun TreadmillSession.finish() =
  FinishedTreadmillSession(
    start_millis = start_millis,
    end_millis = last_active_millis,
    moving_millis = moving_millis,
    fast_millis = fast_millis,
    distance_meters = distance_meters,
    account = account,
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
  account: () -> AccountName?,
): TreadmillSession? =
  if (kmh > 0f) {
    TreadmillSession(
      start_millis = timestampMillis,
      last_active_millis = timestampMillis,
      last_reading_millis = timestampMillis,
      last_speed_kmh = kmh,
      account = account(),
    )
  } else {
    null
  }

/** [account] is asked for only when the reading starts a session. */
fun onTreadmillSpeed(
  session: TreadmillSession?,
  timestampMillis: Long,
  kmh: Float,
  account: () -> AccountName?,
): AutoLogStep {
  val ticked = onTreadmillTick(session, timestampMillis)
  val next = ticked.session?.next(timestampMillis, kmh) ?: startedSession(timestampMillis, kmh, account)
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

private fun Map<String, TreadmillSession>.after(
  address: String,
  step: AutoLogStep,
) = AutoLogSteps(
  sessions = if (step.session == null) this - address else this + (address to step.session),
  finished = listOfNotNull(step.finished),
)

private fun Map<String, TreadmillSession>.eachAfter(step: (TreadmillSession) -> AutoLogStep): AutoLogSteps =
  entries.fold(AutoLogSteps(this)) { steps, (address, session) ->
    val next = steps.sessions.after(address, step(session))
    next.copy(finished = steps.finished + next.finished)
  }

fun onTreadmillSpeed(
  sessions: Map<String, TreadmillSession>,
  address: String,
  timestampMillis: Long,
  kmh: Float,
  account: () -> AccountName?,
): AutoLogSteps = sessions.after(address, onTreadmillSpeed(sessions[address], timestampMillis, kmh, account))

fun onTreadmillsTick(
  sessions: Map<String, TreadmillSession>,
  nowMillis: Long,
): AutoLogSteps = sessions.eachAfter { onTreadmillTick(it, nowMillis) }

fun onTreadmillGone(
  sessions: Map<String, TreadmillSession>,
  address: String,
): AutoLogSteps = sessions.after(address, onTreadmillGone(sessions[address]))

fun onTreadmillsGone(sessions: Map<String, TreadmillSession>): AutoLogSteps = sessions.eachAfter { onTreadmillGone(it) }

/** Ends the stored sessions of others than [account], whose belt would carry them on. */
fun onTreadmillsRestored(
  sessions: Map<String, TreadmillSession>,
  account: AccountName?,
): AutoLogSteps = sessions.eachAfter { if (it.account == null || it.account == account) AutoLogStep(it) else onTreadmillGone(it) }

fun earliestStart(sessions: Map<String, TreadmillSession>): Long? = sessions.values.minOfOrNull { it.start_millis }

fun treadmillActivityType(finished: FinishedTreadmillSession): String =
  if (finished.moving_millis > 0 && finished.fast_millis >= finished.moving_millis * AUTO_LOG_RUNNING_SHARE) {
    TREADMILL_RUN_TYPE
  } else {
    TREADMILL_WALK_TYPE
  }

private fun FinishedTreadmillSession.movedLongEnough(): Boolean = moving_millis >= AUTO_LOG_MIN_MOVING_MS

fun autoLoggedTreadmillActivity(finished: FinishedTreadmillSession): PendingActivityPayload? {
  if (!finished.movedLongEnough()) return null
  val metres = finished.distance_meters.roundToLong()
  return PendingActivityPayload(
    activity_type = treadmillActivityType(finished),
    start_time = Instant.ofEpochMilli(finished.start_millis).toString(),
    end_time = Instant.ofEpochMilli(finished.end_millis).toString(),
    data = if (metres > 0) buildJsonObject { put("distance", metres) } else null,
  )
}

fun treadmillSessionOutcome(
  finished: FinishedTreadmillSession,
  logged: Boolean,
): TreadmillSessionOutcome? =
  if (!finished.movedLongEnough()) {
    null
  } else {
    TreadmillSessionOutcome(
      start_millis = finished.start_millis,
      end_millis = finished.end_millis,
      moving_millis = finished.moving_millis,
      fast_millis = finished.fast_millis,
      distance_meters = finished.distance_meters,
      logged = logged,
      account = finished.account,
    )
  }

fun TreadmillSessionOutcome.finished() =
  FinishedTreadmillSession(
    start_millis = start_millis,
    end_millis = end_millis,
    moving_millis = moving_millis,
    fast_millis = fast_millis,
    distance_meters = distance_meters,
    account = account,
  )

/** The outcome once the user logs it, with the activity to queue. Null when it is logged already. */
fun loggedNow(outcome: TreadmillSessionOutcome): Pair<TreadmillSessionOutcome, PendingActivityPayload>? =
  if (outcome.logged) {
    null
  } else {
    autoLoggedTreadmillActivity(outcome.finished())?.let { outcome.copy(logged = true) to it }
  }

fun shownOutcomes(
  outcomes: List<TreadmillSessionOutcome>,
  nowMillis: Long,
): List<TreadmillSessionOutcome> =
  outcomes
    .filter { nowMillis - it.end_millis <= AUTO_LOG_OUTCOME_SHOWN_MS }
    .sortedBy { it.end_millis }

/** Sessions still to log are kept, while of each account's logged ones only the latest is confirmed. */
fun outcomesAfterSession(
  outcomes: List<TreadmillSessionOutcome>,
  ended: TreadmillSessionOutcome,
  nowMillis: Long,
): List<TreadmillSessionOutcome> = shownOutcomes(outcomes, nowMillis).filterNot { it.logged && it.account == ended.account } + ended

/** Null when [missed] is logged already or no longer in [outcomes], so a second tap logs nothing. */
fun outcomesAfterLogging(
  outcomes: List<TreadmillSessionOutcome>,
  missed: TreadmillSessionOutcome,
): Pair<List<TreadmillSessionOutcome>, PendingActivityPayload>? {
  val index = outcomes.indexOf(missed)
  if (index < 0) return null
  val (logged, payload) = loggedNow(missed) ?: return null
  return outcomes.mapIndexed { i, outcome -> if (i == index) logged else outcome } to payload
}

private fun clockTime(
  time: Instant,
  zone: ZoneId,
): String = DateTimeFormatter.ofPattern("HH:mm").withZone(zone).format(time)

private fun distanceText(distanceMeters: Double): String? {
  val metres = distanceMeters.roundToLong()
  return when {
    metres <= 0 -> null
    metres < 1_000 -> "$metres m"
    else -> String.format(Locale.ROOT, "%.2f km", metres / 1_000.0)
  }
}

fun autoLogOutcomeText(
  outcome: TreadmillSessionOutcome,
  zone: ZoneId,
): String {
  val start = clockTime(Instant.ofEpochMilli(outcome.start_millis), zone)
  val end = clockTime(Instant.ofEpochMilli(outcome.end_millis), zone)
  val distance = distanceText(outcome.distance_meters)
  if (!outcome.logged) {
    val covered = distance?.let { " ($it)" }.orEmpty()
    return "A treadmill session from $start to $end$covered was not logged, because Log activity automatically was off."
  }
  val activity = if (treadmillActivityType(outcome.finished()) == TREADMILL_RUN_TYPE) "treadmill run" else "walk"
  return "Logged a $activity, $start to $end${distance?.let { ", $it" }.orEmpty()}."
}

fun autoLogCaption(
  since: Instant?,
  zone: ZoneId,
): String =
  if (since != null) {
    "Activity running since ${clockTime(since, zone)}"
  } else {
    "Starts when the belt moves. Ends at disconnect or after a 5 minute pause."
  }

private const val PREFS_NAME = "treadmill_auto_log"
private const val KEY_ENABLED = "enabled"
private const val KEY_OPEN_SESSIONS = "open_sessions"
private const val KEY_OUTCOMES = "outcomes"

/** Where versions with one session for all treadmills kept it, without an address. */
private const val KEY_LEGACY_OPEN_SESSION = "open_session"
private const val AUTO_LOG_TAG = "TreadmillAutoLogPrefs"

object TreadmillAutoLogPrefs {
  private val json = Json { ignoreUnknownKeys = true }

  fun isEnabled(context: Context): Boolean = prefs(context).getBoolean(KEY_ENABLED, true)

  fun setEnabled(
    context: Context,
    enabled: Boolean,
  ) {
    prefs(context).edit().putBoolean(KEY_ENABLED, enabled).apply()
  }

  /** A session stored by an older version comes back under the address "", which no treadmill feeds, so the tick ends it. */
  fun openSessions(context: Context): Map<String, TreadmillSession> {
    val prefs = prefs(context)
    val raw = prefs.getString(KEY_OPEN_SESSIONS, null)
    val legacy = prefs.getString(KEY_LEGACY_OPEN_SESSION, null)
    return try {
      when {
        raw != null -> json.decodeFromString<Map<String, TreadmillSession>>(raw)
        legacy != null -> mapOf("" to json.decodeFromString<TreadmillSession>(legacy))
        else -> emptyMap()
      }
    } catch (e: Exception) {
      Log.e(AUTO_LOG_TAG, "Failed to parse the open treadmill sessions", e)
      emptyMap()
    }
  }

  fun saveOpenSessions(
    context: Context,
    sessions: Map<String, TreadmillSession>,
  ) {
    val editor = prefs(context).edit().remove(KEY_LEGACY_OPEN_SESSION)
    if (sessions.isEmpty()) {
      editor.remove(KEY_OPEN_SESSIONS)
    } else {
      editor.putString(KEY_OPEN_SESSIONS, json.encodeToString(sessions))
    }
    editor.apply()
  }

  fun outcomes(context: Context): List<TreadmillSessionOutcome> {
    val raw = prefs(context).getString(KEY_OUTCOMES, null) ?: return emptyList()
    return try {
      json.decodeFromString<List<TreadmillSessionOutcome>>(raw)
    } catch (e: Exception) {
      Log.e(AUTO_LOG_TAG, "Failed to parse the treadmill sessions' outcomes", e)
      emptyList()
    }
  }

  fun saveOutcomes(
    context: Context,
    outcomes: List<TreadmillSessionOutcome>,
  ) {
    val editor = prefs(context).edit()
    if (outcomes.isEmpty()) {
      editor.remove(KEY_OUTCOMES)
    } else {
      editor.putString(KEY_OUTCOMES, json.encodeToString(outcomes))
    }
    editor.apply()
  }

  fun pruneOutcomes(
    context: Context,
    nowMillis: Long,
  ): List<TreadmillSessionOutcome> {
    val stored = outcomes(context)
    val shown = shownOutcomes(stored, nowMillis)
    if (shown.size != stored.size) saveOutcomes(context, shown)
    return shown
  }

  /** Gives [to] the outcomes of [from] or, with null, those that name no account. */
  fun moveOutcomes(
    context: Context,
    from: AccountName?,
    to: AccountName,
  ) {
    val stored = outcomes(context)
    if (stored.any { it.account == from }) saveOutcomes(context, stored.map { if (it.account == from) it.copy(account = to) else it })
  }

  /** Returns the call that stops it, which holds the listener: SharedPreferences keeps listeners only weakly. */
  fun observeOutcomes(
    context: Context,
    onChange: () -> Unit,
  ): () -> Unit {
    val prefs = prefs(context)
    val listener =
      SharedPreferences.OnSharedPreferenceChangeListener { _, key -> if (key == KEY_OUTCOMES) onChange() }
    prefs.registerOnSharedPreferenceChangeListener(listener)
    return { prefs.unregisterOnSharedPreferenceChangeListener(listener) }
  }

  private fun prefs(context: Context) = context.getSharedPreferences(PREFS_NAME, Context.MODE_PRIVATE)
}
