package net.aurboda.ble

import android.content.Context
import androidx.test.core.app.ApplicationProvider
import kotlinx.serialization.encodeToString
import kotlinx.serialization.json.Json
import org.junit.Assert.assertEquals
import org.junit.Assert.assertFalse
import org.junit.Assert.assertTrue
import org.junit.Before
import org.junit.Test
import org.junit.runner.RunWith
import org.robolectric.RobolectricTestRunner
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
  fun `off by default with no open session`() {
    assertFalse(TreadmillAutoLogPrefs.isEnabled(context))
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
    val sessions = mapOf("AA:01" to session, "AA:02" to session.copy(start_millis = 5_000))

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
}
