package net.aurboda.ble

import android.app.Application
import android.os.Looper
import androidx.test.core.app.ApplicationProvider
import androidx.work.Configuration
import androidx.work.testing.WorkManagerTestInitHelper
import net.aurboda.AccountName
import net.aurboda.CredentialsManager
import net.aurboda.alice
import net.aurboda.carol
import net.aurboda.getPendingEntries
import net.aurboda.installFakeAndroidKeyStore
import org.junit.Assert.assertEquals
import org.junit.Test
import org.junit.runner.RunWith
import org.robolectric.Robolectric
import org.robolectric.RobolectricTestRunner
import org.robolectric.Shadows.shadowOf
import org.robolectric.annotation.Config
import java.time.Duration

@RunWith(RobolectricTestRunner::class)
@Config(sdk = [34], application = Application::class)
class SensorServiceTreadmillTest {
  private val context: Application = ApplicationProvider.getApplicationContext()

  private fun sessionEndedLongAgo(account: AccountName?): TreadmillSession {
    val end = System.currentTimeMillis() - 2 * AUTO_LOG_PAUSE_LIMIT_MS
    return TreadmillSession(
      start_millis = end - 600_000,
      last_active_millis = end,
      last_reading_millis = end,
      last_speed_kmh = 0f,
      moving_millis = 600_000,
      account = account,
    )
  }

  @Test
  fun `restored sessions are queued for their own account, or for the last one when they have none`() {
    installFakeAndroidKeyStore()
    WorkManagerTestInitHelper.initializeTestWorkManager(context, Configuration.Builder().build())
    CredentialsManager.saveCredentials(context, carol.serverUrl, carol.username, carol.authToken)
    CredentialsManager.clearCredentials(context)
    val sessions = mapOf("AA:01" to sessionEndedLongAgo(alice.account), "AA:02" to sessionEndedLongAgo(null))
    TreadmillAutoLogPrefs.saveOpenSessions(context, sessions)

    val service = Robolectric.buildService(SensorService::class.java).create()
    shadowOf(Looper.getMainLooper()).idleFor(Duration.ofSeconds(6))
    service.destroy()

    assertEquals(listOf(alice.account, carol.account), getPendingEntries(context).map { it.account })
  }
}
