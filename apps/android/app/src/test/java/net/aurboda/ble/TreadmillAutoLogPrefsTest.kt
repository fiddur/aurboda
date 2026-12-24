package net.aurboda.ble

import android.content.Context
import androidx.test.core.app.ApplicationProvider
import org.junit.Assert.assertEquals
import org.junit.Assert.assertFalse
import org.junit.Assert.assertNull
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
    assertNull(TreadmillAutoLogPrefs.openSession(context))
  }

  @Test
  fun `the switch is kept`() {
    TreadmillAutoLogPrefs.setEnabled(context, true)
    assertTrue(TreadmillAutoLogPrefs.isEnabled(context))

    TreadmillAutoLogPrefs.setEnabled(context, false)
    assertFalse(TreadmillAutoLogPrefs.isEnabled(context))
  }

  @Test
  fun `the open session is kept until it is cleared`() {
    val session =
      TreadmillSession(
        start_millis = 1_000,
        last_active_millis = 61_000,
        last_reading_millis = 62_000,
        last_speed_kmh = 10.5f,
        moving_millis = 60_000,
        fast_millis = 30_000,
        distance_meters = 175.25,
      )

    TreadmillAutoLogPrefs.saveOpenSession(context, session)
    assertEquals(session, TreadmillAutoLogPrefs.openSession(context))

    TreadmillAutoLogPrefs.saveOpenSession(context, null)
    assertNull(TreadmillAutoLogPrefs.openSession(context))
  }

  @Test
  fun `an open session that does not parse is none`() {
    context
      .getSharedPreferences("treadmill_auto_log", Context.MODE_PRIVATE)
      .edit()
      .putString("open_session", "not json")
      .commit()

    assertNull(TreadmillAutoLogPrefs.openSession(context))
  }
}
