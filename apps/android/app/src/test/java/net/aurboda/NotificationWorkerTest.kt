package net.aurboda

import android.content.Context
import androidx.test.core.app.ApplicationProvider
import androidx.work.Configuration
import androidx.work.WorkInfo
import androidx.work.WorkManager
import androidx.work.testing.WorkManagerTestInitHelper
import org.junit.After
import org.junit.Assert.assertEquals
import org.junit.Assert.assertNull
import org.junit.Assert.assertTrue
import org.junit.Before
import org.junit.Test
import org.junit.runner.RunWith
import org.robolectric.RobolectricTestRunner
import org.robolectric.annotation.Config
import java.time.Instant

@RunWith(RobolectricTestRunner::class)
@Config(sdk = [34], application = android.app.Application::class)
class NotificationWorkerTest {
  private lateinit var context: Context

  @Before
  fun setup() {
    context = ApplicationProvider.getApplicationContext()
    WorkManagerTestInitHelper.initializeTestWorkManager(context, Configuration.Builder().build())
  }

  @After
  fun teardown() {
    context
      .getSharedPreferences("AurbodaAppPrefs", Context.MODE_PRIVATE)
      .edit()
      .clear()
      .apply()
    WorkManager.getInstance(context).cancelAllWork()
  }

  @Test
  fun `cancel stops the reminder poll and forgets when it was due`() {
    NotificationWorker.scheduleReminderPoll(context, delaySeconds = 600)
    setReminderPollAt(context, Instant.parse("2026-03-10T12:10:00Z"))

    NotificationWorker.cancel(context)

    assertNull(getReminderPollAt(context))
    val reminderPolls =
      WorkManager
        .getInstance(context)
        .getWorkInfosForUniqueWork("notifications_reminder_poll")
        .get()
    assertEquals(1, reminderPolls.size)
    assertTrue(reminderPolls.all { it.state == WorkInfo.State.CANCELLED })
  }
}
