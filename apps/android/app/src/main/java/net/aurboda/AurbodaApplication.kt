package net.aurboda

import android.app.Application
import android.content.Context
import android.util.Log
import kotlinx.coroutines.flow.MutableStateFlow
import net.aurboda.phonesensors.PhoneSensorService

private const val TAG = "AurbodaApplication"
private const val PREFS_NAME = "AurbodaAppPrefs"
private const val BACKGROUND_SYNC_ENABLED_KEY = "backgroundSyncEnabled"

class AurbodaApplication : Application() {
  val syncProgress: SyncProgressReporter = DefaultSyncProgressReporter()
  val backgroundSyncStatus: MutableStateFlow<BackgroundSyncStatus> = MutableStateFlow(BackgroundSyncStatus())

  /** Set by [forgetRefusedToken]; the UI logs out with a notice and clears it. */
  val sessionRefused: MutableStateFlow<Boolean> = MutableStateFlow(false)

  override fun onCreate() {
    super.onCreate()

    claimUnnamedEntries(this) { CredentialsManager.lastAccount(this) }
    backgroundSyncStatus.value = loadBackgroundSyncStatus(this)
    sessionRefused.value = isSessionRefused(this)

    // Keeps sync going across app restarts and device reboots.
    if (isBackgroundSyncEnabled(this)) {
      Log.d(TAG, "Background sync was previously enabled, scheduling worker")
      SyncWorker.schedule(this)
    } else {
      Log.d(TAG, "Background sync is not enabled")
    }

    // Resume the home-timeline post notifier across restarts if the user left it on.
    if (isPostNotificationsEnabled(this)) {
      NotificationWorker.schedule(this)
    }

    PhoneSensorService.ensureRunning(this)
  }

  private fun isBackgroundSyncEnabled(context: Context): Boolean {
    val prefs = context.getSharedPreferences(PREFS_NAME, Context.MODE_PRIVATE)
    return prefs.getBoolean(BACKGROUND_SYNC_ENABLED_KEY, false)
  }
}
