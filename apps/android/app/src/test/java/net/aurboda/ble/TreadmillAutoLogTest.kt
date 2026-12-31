package net.aurboda.ble

import kotlinx.serialization.json.JsonPrimitive
import net.aurboda.AccountName
import net.aurboda.alice
import net.aurboda.carol
import org.junit.Assert.assertEquals
import org.junit.Assert.assertNotNull
import org.junit.Assert.assertNull
import org.junit.Assert.assertSame
import org.junit.Test
import java.time.Instant
import java.time.ZoneId

class TreadmillAutoLogTest {
  private val start = Instant.parse("2026-12-15T10:00:00Z").toEpochMilli()

  /** Feeds (seconds after start, km/h) readings that are expected not to end a session. */
  private fun sessionAfter(vararg readings: Pair<Int, Float>): TreadmillSession? =
    readings.fold(null as TreadmillSession?) { session, (seconds, kmh) ->
      val step = onTreadmillSpeed(session, start + seconds * 1_000L, kmh) { null }
      assertNull(step.finished)
      step.session
    }

  private fun finished(
    movingMillis: Long,
    fastMillis: Long = 0,
    distanceMeters: Double = 100.0,
  ) = FinishedTreadmillSession(
    start_millis = start,
    end_millis = start + 600_000,
    moving_millis = movingMillis,
    fast_millis = fastMillis,
    distance_meters = distanceMeters,
    account = null,
  )

  @Test
  fun `a standing belt starts nothing`() {
    assertNull(sessionAfter(0 to 0f, 1 to 0f, 2 to 0f))
  }

  @Test
  fun `the first moving reading starts a session at its time`() {
    val session = sessionAfter(0 to 0f, 5 to 3f)!!

    assertEquals(start + 5_000, session.start_millis)
    assertEquals(start + 5_000, session.last_active_millis)
    assertEquals(0L, session.moving_millis)
    assertEquals(0.0, session.distance_meters, 0.0)
  }

  @Test
  fun `moving time, fast time and distance add up from consecutive readings`() {
    val readings = (0..9).map { it to 10.8f }.toTypedArray()
    val session = sessionAfter(*readings)!!

    assertEquals(9_000L, session.moving_millis)
    assertEquals(9_000L, session.fast_millis)
    assertEquals(27.0, session.distance_meters, 0.001)
  }

  @Test
  fun `walking speed adds no fast time`() {
    val session = sessionAfter(0 to 5f, 1 to 5f, 2 to 6.5f, 3 to 6.5f)!!

    assertEquals(3_000L, session.moving_millis)
    assertEquals(1_000L, session.fast_millis)
  }

  @Test
  fun `distance uses the mean speed between two readings`() {
    val session = sessionAfter(0 to 3.6f, 2 to 10.8f)!!

    assertEquals(4.0, session.distance_meters, 0.001)
  }

  @Test
  fun `a gap longer than 10 seconds adds nothing and the session goes on`() {
    val session = sessionAfter(0 to 10.8f, 11 to 10.8f)!!

    assertEquals(start, session.start_millis)
    assertEquals(start + 11_000, session.last_active_millis)
    assertEquals(0L, session.moving_millis)
    assertEquals(0L, session.fast_millis)
    assertEquals(0.0, session.distance_meters, 0.0)
  }

  @Test
  fun `a gap of exactly 10 seconds counts`() {
    assertEquals(10_000L, sessionAfter(0 to 10.8f, 10 to 10.8f)!!.moving_millis)
  }

  @Test
  fun `the first zero after movement is the last active time, later zeros are not`() {
    val session = sessionAfter(0 to 5f, 1 to 5f, 2 to 0f, 3 to 0f, 4 to 0f)!!

    assertEquals(start + 2_000, session.last_active_millis)
    assertEquals(start + 4_000, session.last_reading_millis)
    assertEquals(2_000L, session.moving_millis)
  }

  @Test
  fun `a zero after a dropout does not move the last active time`() {
    val session = sessionAfter(0 to 5f, 1 to 5f, 100 to 0f)!!

    assertEquals(start + 1_000, session.last_active_millis)
    assertEquals(start + 100_000, session.last_reading_millis)
    assertEquals(1_000L, session.moving_millis)
  }

  @Test
  fun `a reading out of order changes nothing`() {
    val session = sessionAfter(0 to 5f, 2 to 5f)!!

    assertSame(session, onTreadmillSpeed(session, start + 1_000, 9f) { null }.session)
    assertSame(session, onTreadmillSpeed(session, start + 2_000, 9f) { null }.session)
  }

  @Test
  fun `a pause of 5 minutes goes on, a longer one ends the session where the belt stopped`() {
    val session = sessionAfter(0 to 5f, 1 to 5f, 2 to 0f, 3 to 0f)!!
    val stop = start + 2_000

    val atLimit = onTreadmillTick(session, stop + AUTO_LOG_PAUSE_LIMIT_MS)
    assertSame(session, atLimit.session)
    assertNull(atLimit.finished)

    val pastLimit = onTreadmillTick(session, stop + AUTO_LOG_PAUSE_LIMIT_MS + 1)
    val ended = pastLimit.finished!!
    assertNull(pastLimit.session)
    assertEquals(start, ended.start_millis)
    assertEquals(stop, ended.end_millis)
    assertEquals(2_000L, ended.moving_millis)
  }

  @Test
  fun `a tick without a session gives nothing`() {
    assertEquals(AutoLogStep(null), onTreadmillTick(null, start))
  }

  @Test
  fun `movement within 5 minutes keeps the session`() {
    val session = sessionAfter(0 to 5f, 1 to 0f, 200 to 5f)!!

    assertEquals(start, session.start_millis)
    assertEquals(start + 200_000, session.last_active_millis)
  }

  @Test
  fun `movement after more than 5 minutes ends the old session and starts a new one`() {
    val session = sessionAfter(0 to 5f, 1 to 0f)
    val restart = start + 1_000 + AUTO_LOG_PAUSE_LIMIT_MS + 1

    val step = onTreadmillSpeed(session, restart, 8f) { null }
    val ended = step.finished!!
    val restarted = step.session!!

    assertEquals(start, ended.start_millis)
    assertEquals(start + 1_000, ended.end_millis)
    assertEquals(restart, restarted.start_millis)
    assertEquals(0L, restarted.moving_millis)
  }

  @Test
  fun `a session is the account's that was signed in when it started, to its end`() {
    val started = onTreadmillSpeed(null, start, 5f) { alice.account }.session
    val later = onTreadmillSpeed(started, start + 1_000, 5f) { error("Asked for in the middle of a session") }.session
    val step = onTreadmillSpeed(later, start + 1_000 + AUTO_LOG_PAUSE_LIMIT_MS + 1, 5f) { carol.account }

    assertEquals(alice.account, step.finished!!.account)
    assertEquals(carol.account, step.session!!.account)
  }

  @Test
  fun `a treadmill that is gone ends the session at the last active time`() {
    val session = sessionAfter(0 to 5f, 1 to 0f, 60 to 0f)

    val step = onTreadmillGone(session)

    assertNull(step.session)
    assertEquals(start + 1_000, step.finished!!.end_millis)
    assertEquals(AutoLogStep(null), onTreadmillGone(null))
  }

  /** Feeds (address, seconds after start, km/h) readings that are expected not to end a session. */
  private fun sessionsAfter(vararg readings: Triple<String, Int, Float>): Map<String, TreadmillSession> =
    readings.fold(emptyMap()) { sessions, (address, seconds, kmh) ->
      val steps = onTreadmillSpeed(sessions, address, start + seconds * 1_000L, kmh) { null }
      assertEquals(emptyList<FinishedTreadmillSession>(), steps.finished)
      steps.sessions
    }

  @Test
  fun `readings from two treadmills build two sessions`() {
    val sessions =
      sessionsAfter(
        Triple("a", 0, 10.8f),
        Triple("b", 1, 3.6f),
        Triple("a", 2, 10.8f),
        Triple("b", 5, 3.6f),
      )

    assertEquals(setOf("a", "b"), sessions.keys)
    assertEquals(sessionAfter(0 to 10.8f, 2 to 10.8f), sessions["a"])
    assertEquals(sessionAfter(1 to 3.6f, 5 to 3.6f), sessions["b"])
    assertEquals(start, earliestStart(sessions))
    assertNull(earliestStart(emptyMap()))
  }

  @Test
  fun `a standing belt opens no session next to a moving one`() {
    assertEquals(setOf("a"), sessionsAfter(Triple("a", 0, 5f), Triple("b", 1, 0f)).keys)
  }

  @Test
  fun `a reading ends a paused session of its own treadmill only`() {
    val sessions = sessionsAfter(Triple("a", 0, 5f), Triple("b", 1, 5f))
    val late = start + 1_000 + AUTO_LOG_PAUSE_LIMIT_MS + 1

    val steps = onTreadmillSpeed(sessions, "b", late, 5f) { null }

    assertEquals(listOf(start + 1_000), steps.finished.map { it.start_millis })
    assertSame(sessions["a"], steps.sessions["a"])
    assertEquals(late, steps.sessions["b"]!!.start_millis)
  }

  @Test
  fun `one treadmill gone ends its own session and leaves the other open`() {
    val sessions = sessionsAfter(Triple("a", 0, 5f), Triple("b", 1, 5f))

    val steps = onTreadmillGone(sessions, "b")

    assertEquals(mapOf("a" to sessions["a"]), steps.sessions)
    assertEquals(listOf(start + 1_000), steps.finished.map { it.start_millis })
    assertEquals(AutoLogSteps(sessions), onTreadmillGone(sessions, "c"))
  }

  @Test
  fun `the tick ends each session on its own pause`() {
    val sessions = sessionsAfter(Triple("a", 0, 5f), Triple("b", 0, 5f), Triple("b", 60, 5f))

    val first = onTreadmillsTick(sessions, start + AUTO_LOG_PAUSE_LIMIT_MS + 1)
    assertEquals(setOf("b"), first.sessions.keys)
    assertEquals(listOf(start), first.finished.map { it.end_millis })

    val second = onTreadmillsTick(first.sessions, start + 60_000 + AUTO_LOG_PAUSE_LIMIT_MS + 1)
    assertEquals(emptyMap<String, TreadmillSession>(), second.sessions)
    assertEquals(listOf(start + 60_000), second.finished.map { it.end_millis })
  }

  @Test
  fun `all treadmills gone ends every session`() {
    val steps = onTreadmillsGone(sessionsAfter(Triple("a", 0, 5f), Triple("b", 1, 5f)))

    assertEquals(emptyMap<String, TreadmillSession>(), steps.sessions)
    assertEquals(listOf(start, start + 1_000), steps.finished.map { it.start_millis })
    assertEquals(AutoLogSteps(emptyMap()), onTreadmillsGone(emptyMap()))
  }

  @Test
  fun `a fifth of the moving time at running speed makes it a run`() {
    assertEquals("walking", treadmillActivityType(finished(movingMillis = 100_000, fastMillis = 0)))
    assertEquals("walking", treadmillActivityType(finished(movingMillis = 100_000, fastMillis = 19_999)))
    assertEquals("running_treadmill", treadmillActivityType(finished(movingMillis = 100_000, fastMillis = 20_000)))
    assertEquals("walking", treadmillActivityType(finished(movingMillis = 0, fastMillis = 0)))
  }

  @Test
  fun `under a minute of movement logs nothing`() {
    assertNull(autoLoggedTreadmillActivity(finished(movingMillis = 59_999)))
    assertNotNull(autoLoggedTreadmillActivity(finished(movingMillis = 60_000)))
  }

  @Test
  fun `the logged activity has its type, times and distance in whole metres`() {
    val payload =
      autoLoggedTreadmillActivity(finished(movingMillis = 600_000, fastMillis = 600_000, distanceMeters = 1_799.6))!!

    assertEquals("running_treadmill", payload.activity_type)
    assertEquals("2026-12-15T10:00:00Z", payload.start_time)
    assertEquals("2026-12-15T10:10:00Z", payload.end_time)
    assertEquals(mapOf("distance" to JsonPrimitive(1_800L)), payload.data!!.toMap())
  }

  @Test
  fun `a distance that rounds to 0 is left out`() {
    assertNull(autoLoggedTreadmillActivity(finished(movingMillis = 60_000, distanceMeters = 0.4))!!.data)
  }

  @Test
  fun `the caption tells when the running activity started, or when one starts and ends`() {
    val zone = ZoneId.of("Europe/Stockholm")

    assertEquals("Activity running since 11:00", autoLogCaption(Instant.ofEpochMilli(start), zone))
    assertEquals(
      "Starts when the belt moves. Ends at disconnect or after a 5 minute pause.",
      autoLogCaption(null, zone),
    )
  }

  private val utc = ZoneId.of("UTC")

  private fun outcome(
    logged: Boolean,
    fastMillis: Long = 0,
    distanceMeters: Double = 1_204.0,
    account: AccountName? = null,
  ) = TreadmillSessionOutcome(
    start_millis = start,
    end_millis = start + 600_000,
    moving_millis = 600_000,
    fast_millis = fastMillis,
    distance_meters = distanceMeters,
    logged = logged,
    account = account,
  )

  @Test
  fun `a session under a minute of movement has no outcome`() {
    assertNull(treadmillSessionOutcome(finished(movingMillis = 59_999), logged = true))
    assertNull(treadmillSessionOutcome(finished(movingMillis = 59_999), logged = false))
  }

  @Test
  fun `the outcome carries the session and whether it was logged`() {
    val session = finished(movingMillis = 600_000, fastMillis = 300_000, distanceMeters = 1_204.0).copy(account = alice.account)
    val missed = outcome(logged = false, fastMillis = 300_000, account = alice.account)

    assertEquals(missed.copy(logged = true), treadmillSessionOutcome(session, logged = true))
    assertEquals(missed, treadmillSessionOutcome(session, logged = false))
    assertEquals(session, missed.finished())
  }

  @Test
  fun `logging a missed session marks it logged and gives its activity`() {
    val missed = outcome(logged = false)

    assertEquals(outcome(logged = true) to autoLoggedTreadmillActivity(missed.finished()), loggedNow(missed))
  }

  @Test
  fun `a logged session is not logged again`() {
    assertNull(loggedNow(outcome(logged = true)))
  }

  private fun TreadmillSessionOutcome.later(millis: Long) = copy(start_millis = start_millis + millis, end_millis = end_millis + millis)

  @Test
  fun `outcomes are shown for 24 hours after the session's end, oldest first`() {
    val first = outcome(logged = false)
    val second = first.later(1_000)
    val end = first.end_millis

    assertEquals(listOf(first, second), shownOutcomes(listOf(second, first), end + 2_000))
    assertEquals(listOf(first, second), shownOutcomes(listOf(second, first), end + AUTO_LOG_OUTCOME_SHOWN_MS))
    assertEquals(listOf(second), shownOutcomes(listOf(second, first), end + AUTO_LOG_OUTCOME_SHOWN_MS + 1))
    assertEquals(emptyList<TreadmillSessionOutcome>(), shownOutcomes(emptyList(), end))
  }

  @Test
  fun `a session still to log survives a later session, a logged one is replaced by it`() {
    val missed = outcome(logged = false)
    val logged = outcome(logged = true).later(1_000_000)
    val latest = outcome(logged = true).later(2_000_000)

    assertEquals(listOf(missed, latest), outcomesAfterSession(listOf(missed, logged), latest, latest.end_millis))

    val others = logged.copy(account = alice.account)
    assertEquals(listOf(others, latest), outcomesAfterSession(listOf(others, logged), latest, latest.end_millis))
  }

  @Test
  fun `a session older than a day is dropped when another ends`() {
    val old = outcome(logged = false)
    val ended = old.later(AUTO_LOG_OUTCOME_SHOWN_MS + 1)

    assertEquals(listOf(ended), outcomesAfterSession(listOf(old), ended, ended.end_millis))
  }

  @Test
  fun `two missed sessions that end at the same time are both kept`() {
    val one = outcome(logged = false)
    val other = outcome(logged = false, distanceMeters = 900.0)

    val outcomes = outcomesAfterSession(outcomesAfterSession(emptyList(), one, one.end_millis), other, one.end_millis)

    assertEquals(listOf(one, other), outcomes)
    assertEquals(listOf(one, other), shownOutcomes(outcomes, one.end_millis))
  }

  @Test
  fun `logging one missed session leaves the others`() {
    val one = outcome(logged = false)
    val other = one.later(1_000_000)

    assertEquals(
      listOf(one, other.copy(logged = true)) to autoLoggedTreadmillActivity(other.finished()),
      outcomesAfterLogging(listOf(one, other), other),
    )
  }

  @Test
  fun `a session that is logged already or gone is not logged`() {
    val missed = outcome(logged = false)
    val logged = outcome(logged = true)

    assertNull(outcomesAfterLogging(listOf(logged), logged))
    assertNull(outcomesAfterLogging(listOf(logged), missed))
    assertNull(outcomesAfterLogging(emptyList(), missed))
  }

  @Test
  fun `the text of a logged session names its kind`() {
    assertEquals(
      "Logged a treadmill run, 11:00 to 11:10, 1.96 km.",
      autoLogOutcomeText(
        outcome(logged = true, fastMillis = 600_000, distanceMeters = 1_960.0),
        ZoneId.of("Europe/Stockholm"),
      ),
    )
    assertEquals("Logged a walk, 10:00 to 10:10, 1.20 km.", autoLogOutcomeText(outcome(logged = true), utc))
  }

  @Test
  fun `the text of a missed session tells why`() {
    assertEquals(
      "A treadmill session from 10:00 to 10:10 (1.20 km) was not logged, because Log activity automatically was off.",
      autoLogOutcomeText(outcome(logged = false), utc),
    )
  }

  @Test
  fun `the distance is in metres below a kilometre and left out at 0`() {
    fun logged(distanceMeters: Double) = autoLogOutcomeText(outcome(logged = true, distanceMeters = distanceMeters), utc)

    assertEquals("Logged a walk, 10:00 to 10:10, 640 m.", logged(640.2))
    assertEquals("Logged a walk, 10:00 to 10:10, 1.00 km.", logged(999.6))
    assertEquals("Logged a walk, 10:00 to 10:10.", logged(0.4))
    assertEquals(
      "A treadmill session from 10:00 to 10:10 was not logged, because Log activity automatically was off.",
      autoLogOutcomeText(outcome(logged = false, distanceMeters = 0.0), utc),
    )
  }
}
