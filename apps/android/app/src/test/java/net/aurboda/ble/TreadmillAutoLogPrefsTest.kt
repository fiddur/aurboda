package net.aurboda.ble

import android.content.Context
import android.os.Looper
import androidx.test.core.app.ApplicationProvider
import kotlinx.serialization.encodeToString
import kotlinx.serialization.json.Json
import net.aurboda.alice
import net.aurboda.carol
import org.junit.Assert.assertEquals
import org.junit.Assert.assertFalse
import org.junit.Assert.assertTrue
import org.junit.Before
import org.junit.Test
import org.junit.runner.RunWith
import org.robolectric.RobolectricTestRunner
import org.robolectric.Shadows.shadowOf
import org.robolectric.annotation.Config

@RunWith(RobolectricTestRunner::class)
@Config(sdk = [34], application = android.app.Application::class)
class TreadmillAutoLogPrefsTest {
  private lateinit var context: Context

  @Before
  fun setUp() {
    context = ApplicationProvider.getApplicationContext()
  }

  @Test
  fun `on by default with no open session`() {
    assertTrue(TreadmillAutoLogPrefs.isEnabled(context))
    assertEquals(emptyMap<String, TreadmillSession>(), TreadmillAutoLogPrefs.openSessions(context))
  }

  @Test
  fun `the switch is kept`() {
    TreadmillAutoLogPrefs.setEnabled(context, true)
    assertTrue(TreadmillAutoLogPrefs.isEnabled(context))

    TreadmillAutoLogPrefs.setEnabled(context, false)
    assertFalse(TreadmillAutoLogPrefs.isEnabled(context))
  }

  private val session =
    TreadmillSession(
      start_millis = 1_000,
      last_active_millis = 61_000,
      last_reading_millis = 62_000,
      last_speed_kmh = 10.5f,
      moving_millis = 60_000,
      fast_millis = 30_000,
      distance_meters = 175.25,
    )

  private val stored get() = context.getSharedPreferences("treadmill_auto_log", Context.MODE_PRIVATE)

  @Test
  fun `the open sessions are kept until they are cleared`() {
    val sessions = mapOf("AA:01" to session, "AA:02" to session.copy(start_millis = 5_000, account = alice.account))

    TreadmillAutoLogPrefs.saveOpenSessions(context, sessions)
    assertEquals(sessions, TreadmillAutoLogPrefs.openSessions(context))

    TreadmillAutoLogPrefs.saveOpenSessions(context, emptyMap())
    assertEquals(emptyMap<String, TreadmillSession>(), TreadmillAutoLogPrefs.openSessions(context))
    assertFalse(stored.contains("open_sessions"))
  }

  @Test
  fun `a session an older version stored has no address, and the next save removes its key`() {
    stored.edit().putString("open_session", Json.encodeToString(session)).commit()
    assertEquals(mapOf("" to session), TreadmillAutoLogPrefs.openSessions(context))

    TreadmillAutoLogPrefs.saveOpenSessions(context, mapOf("" to session, "AA:01" to session))
    assertFalse(stored.contains("open_session"))
    assertEquals(setOf("", "AA:01"), TreadmillAutoLogPrefs.openSessions(context).keys)
  }

  @Test
  fun `open sessions that do not parse are none`() {
    stored.edit().putString("open_session", "not json").commit()
    assertEquals(emptyMap<String, TreadmillSession>(), TreadmillAutoLogPrefs.openSessions(context))

    stored.edit().putString("open_sessions", "not json").commit()
    assertEquals(emptyMap<String, TreadmillSession>(), TreadmillAutoLogPrefs.openSessions(context))
  }

  private val outcome =
    TreadmillSessionOutcome(
      start_millis = 1_000,
      end_millis = 61_000,
      moving_millis = 60_000,
      fast_millis = 30_000,
      distance_meters = 175.25,
      logged = false,
    )

  @Test
  fun `the outcomes are kept until they are cleared`() {
    val outcomes = listOf(outcome, outcome.copy(logged = true))
    assertEquals(emptyList<TreadmillSessionOutcome>(), TreadmillAutoLogPrefs.outcomes(context))

    TreadmillAutoLogPrefs.saveOutcomes(context, outcomes)
    assertEquals(outcomes, TreadmillAutoLogPrefs.outcomes(context))

    TreadmillAutoLogPrefs.saveOutcomes(context, emptyList())
    assertEquals(emptyList<TreadmillSessionOutcome>(), TreadmillAutoLogPrefs.outcomes(context))
    assertFalse(stored.contains("outcomes"))
  }

  @Test
  fun `an outcome that names no account is given to one, the others keep theirs`() {
    val older = """{"start_millis":1,"end_millis":2,"moving_millis":1,"fast_millis":0,"distance_meters":5.0,"logged":false}"""
    stored.edit().putString("outcomes", "[$older]").commit()
    TreadmillAutoLogPrefs.saveOutcomes(context, TreadmillAutoLogPrefs.outcomes(context) + outcome.copy(account = carol.account))

    TreadmillAutoLogPrefs.moveOutcomes(context, from = null, to = alice.account)

    assertEquals(listOf(alice.account, carol.account), TreadmillAutoLogPrefs.outcomes(context).map { it.account })
  }

  @Test
  fun `pruning removes the outcomes past their day and keeps the rest`() {
    val now = 100 * AUTO_LOG_OUTCOME_SHOWN_MS
    val longAgo = now - AUTO_LOG_OUTCOME_SHOWN_MS - 1_000
    val old = outcome.copy(start_millis = longAgo - 60_000, end_millis = longAgo)
    val recent = outcome.copy(start_millis = now - 120_000, end_millis = now - 60_000)
    TreadmillAutoLogPrefs.saveOutcomes(context, listOf(old, recent))

    assertEquals(listOf(recent), TreadmillAutoLogPrefs.pruneOutcomes(context, now))
    assertEquals(listOf(recent), TreadmillAutoLogPrefs.outcomes(context))

    val later = now + 2 * AUTO_LOG_OUTCOME_SHOWN_MS
    assertEquals(emptyList<TreadmillSessionOutcome>(), TreadmillAutoLogPrefs.pruneOutcomes(context, later))
    assertFalse(stored.contains("outcomes"))
  }

  @Test
  fun `the outcomes survive the open sessions and the switch being saved`() {
    TreadmillAutoLogPrefs.saveOutcomes(context, listOf(outcome))

    TreadmillAutoLogPrefs.saveOpenSessions(context, mapOf("AA:01" to session))
    TreadmillAutoLogPrefs.saveOpenSessions(context, emptyMap())
    TreadmillAutoLogPrefs.setEnabled(context, true)

    assertEquals(listOf(outcome), TreadmillAutoLogPrefs.outcomes(context))
  }

  @Test
  fun `outcomes that do not parse are none`() {
    stored.edit().putString("outcomes", "not json").commit()
    assertEquals(emptyList<TreadmillSessionOutcome>(), TreadmillAutoLogPrefs.outcomes(context))
  }

  @Test
  fun `writes to the outcomes are reported until the observer stops, other writes are not`() {
    var changes = 0
    val stop = TreadmillAutoLogPrefs.observeOutcomes(context) { changes++ }

    TreadmillAutoLogPrefs.setEnabled(context, true)
    TreadmillAutoLogPrefs.saveOutcomes(context, listOf(outcome))
    shadowOf(Looper.getMainLooper()).idle()
    assertEquals(1, changes)

    stop()
    TreadmillAutoLogPrefs.saveOutcomes(context, emptyList())
    shadowOf(Looper.getMainLooper()).idle()
    assertEquals(1, changes)
  }
}
