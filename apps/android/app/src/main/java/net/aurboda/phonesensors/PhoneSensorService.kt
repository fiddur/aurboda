package net.aurboda.phonesensors

import android.app.AlarmManager
import android.app.Notification
import android.app.NotificationChannel
import android.app.NotificationManager
import android.app.PendingIntent
import android.app.Service
import android.content.BroadcastReceiver
import android.content.Context
import android.content.Intent
import android.content.pm.ServiceInfo
import android.hardware.SensorManager
import android.os.IBinder
import android.os.PowerManager
import android.os.SystemClock
import android.util.Log
import androidx.core.app.NotificationCompat
import kotlinx.coroutines.CoroutineScope
import kotlinx.coroutines.Dispatchers
import kotlinx.coroutines.SupervisorJob
import kotlinx.coroutines.cancel
import kotlinx.coroutines.launch
import kotlinx.coroutines.sync.Mutex
import kotlinx.coroutines.withTimeoutOrNull
import net.aurboda.CredentialsManager
import net.aurboda.MainActivity
import net.aurboda.R
import net.aurboda.forgetRefusedToken
import net.aurboda.syncHttpClient
import java.time.Instant

private const val TAG = "PhoneSensorService"
private const val NOTIFICATION_ID = 1002
private const val CHANNEL_ID = "phone_sensors"
private const val ALARM_REQUEST_CODE = 2002
private const val WAKE_LOCK_TAG = "aurboda:phone-sensors"
private const val TICK_WAKE_LOCK_MS = 60_000L
private const val RECEIVER_WAKE_LOCK_MS = 10_000L
private const val UPLOAD_TIMEOUT_MS = 30_000L

private fun sensorManagerOf(context: Context): SensorManager = context.getSystemService(Context.SENSOR_SERVICE) as SensorManager

private fun alarmIntent(context: Context): PendingIntent =
  PendingIntent.getBroadcast(
    context,
    ALARM_REQUEST_CODE,
    Intent(context, PhoneSensorAlarmReceiver::class.java),
    PendingIntent.FLAG_UPDATE_CURRENT or PendingIntent.FLAG_IMMUTABLE,
  )

fun schedulePhoneSensorAlarm(
  context: Context,
  intervalMinutes: Int,
) {
  val alarmManager = context.getSystemService(AlarmManager::class.java) ?: return
  alarmManager.setAndAllowWhileIdle(
    AlarmManager.ELAPSED_REALTIME_WAKEUP,
    SystemClock.elapsedRealtime() + intervalMinutes * 60_000L,
    alarmIntent(context),
  )
}

fun cancelPhoneSensorAlarm(context: Context) {
  context.getSystemService(AlarmManager::class.java)?.cancel(alarmIntent(context))
}

class PhoneSensorService : Service() {
  private val serviceScope = CoroutineScope(SupervisorJob() + Dispatchers.Default)
  private val tickMutex = Mutex()

  private val httpClientDelegate =
    lazy {
      syncHttpClient(onTokenRefused = { forgetRefusedToken(applicationContext, it, notify = true) })
    }
  private val httpClient by httpClientDelegate

  @Volatile private var foregroundTypes = 0

  override fun onCreate() {
    super.onCreate()
    createNotificationChannel()
  }

  override fun onStartCommand(
    intent: Intent?,
    flags: Int,
    startId: Int,
  ): Int {
    if (intent?.action == ACTION_STOP) {
      savePhoneSensorSettings(this, loadPhoneSensorSettings(this).copy(enabled = false))
    }
    val settings = loadPhoneSensorSettings(this)
    val kinds = enabledKinds(settings, availablePhoneSensorKinds(this))
    val interval = intervalMinutesOf(settings)

    if (!settings.enabled || kinds.isEmpty()) {
      stopRecording(kinds, interval)
      return START_NOT_STICKY
    }

    val running = foregroundTypes != 0
    val action = intent?.action
    if (running && action == ACTION_SAMPLE) {
      getSystemService(NotificationManager::class.java)?.notify(NOTIFICATION_ID, buildNotification(kinds, interval))
    } else if (running && action == ACTION_ENSURE && wantedForegroundTypes(kinds) == foregroundTypes) {
      return START_STICKY
    } else if (!enterForeground(kinds, interval)) {
      schedulePhoneSensorAlarm(this, interval)
      stopSelf()
      return START_NOT_STICKY
    }

    // An app resume only restores the foreground types; a reading on every resume would open the microphone each time.
    if (running && action == ACTION_ENSURE) return START_STICKY

    serviceScope.launch { tick() }
    return START_STICKY
  }

  private fun wantedForegroundTypes(kinds: List<PhoneSensorKind>): Int =
    if (PhoneSensorKind.Sound in kinds && hasRecordAudioPermission(this)) {
      ServiceInfo.FOREGROUND_SERVICE_TYPE_HEALTH or ServiceInfo.FOREGROUND_SERVICE_TYPE_MICROPHONE
    } else {
      ServiceInfo.FOREGROUND_SERVICE_TYPE_HEALTH
    }

  private fun tryStartForeground(
    notification: Notification,
    types: Int,
  ): Boolean =
    try {
      startForeground(NOTIFICATION_ID, notification, types)
      true
    } catch (e: Exception) {
      Log.w(TAG, "Could not start in the foreground with types $types", e)
      false
    }

  /** Android grants the microphone type only while the app is visible, so a refusal falls back to health alone. */
  private fun enterForeground(
    kinds: List<PhoneSensorKind>,
    interval: Int,
  ): Boolean {
    val notification = buildNotification(kinds, interval)
    val wanted = wantedForegroundTypes(kinds)
    val health = ServiceInfo.FOREGROUND_SERVICE_TYPE_HEALTH
    val started =
      when {
        tryStartForeground(notification, wanted) -> wanted
        wanted != health && tryStartForeground(notification, health) -> health
        else -> 0
      }
    setForegroundTypes(started)
    return started != 0
  }

  private fun setForegroundTypes(types: Int) {
    foregroundTypes = types
    publishPhoneSoundActive(hasMicrophoneType())
  }

  private fun hasMicrophoneType(): Boolean = (foregroundTypes and ServiceInfo.FOREGROUND_SERVICE_TYPE_MICROPHONE) != 0

  override fun onBind(intent: Intent?): IBinder? = null

  override fun onDestroy() {
    super.onDestroy()
    setForegroundTypes(0)
    serviceScope.cancel()
    if (httpClientDelegate.isInitialized()) httpClient.close()
  }

  private fun stopRecording(
    kinds: List<PhoneSensorKind>,
    interval: Int,
  ) {
    try {
      startForeground(NOTIFICATION_ID, buildNotification(kinds, interval), ServiceInfo.FOREGROUND_SERVICE_TYPE_HEALTH)
    } catch (e: Exception) {
      Log.d(TAG, "Not in the foreground while stopping", e)
    }
    stopForeground(STOP_FOREGROUND_REMOVE)
    setForegroundTypes(0)
    cancelPhoneSensorAlarm(this)
    stopSelf()
  }

  private suspend fun tick() {
    if (!tickMutex.tryLock()) return
    val powerManager = getSystemService(PowerManager::class.java)
    val wakeLock = powerManager?.newWakeLock(PowerManager.PARTIAL_WAKE_LOCK, WAKE_LOCK_TAG)
    try {
      wakeLock?.acquire(TICK_WAKE_LOCK_MS)
      val settings = loadPhoneSensorSettings(this)
      sampleAndQueue(settings, enabledKinds(settings, availablePhoneSensorKinds(this)))
      upload()
    } catch (e: Exception) {
      Log.e(TAG, "Phone sensor tick failed", e)
    } finally {
      if (recordingOn(this)) schedulePhoneSensorAlarm(this, intervalMinutesOf(loadPhoneSensorSettings(this)))
      wakeLock?.let { if (it.isHeld) it.release() }
      tickMutex.unlock()
    }
  }

  private suspend fun sampleAndQueue(
    settings: PhoneSensorSettings,
    kinds: List<PhoneSensorKind>,
  ) {
    val sampled = samplePhoneSensors(sensorManagerOf(this), kinds).toMutableMap()
    if (PhoneSensorKind.Sound in kinds && hasMicrophoneType()) {
      samplePhoneSoundLevel(this, soundSecondsOf(settings))?.let { sampled[PhoneSensorKind.Sound] = it.toFloat() }
    }
    val readings = readingsOf(sampled, Instant.now())
    if (readings.isEmpty()) return
    updatePhoneSensorQueue(this) { appendCapped(it, readings) }
    saveLatestPhoneSensorReadings(this, loadLatestPhoneSensorReadings(this) + readings.associateBy { it.metric })
  }

  private suspend fun upload() {
    val credentials = CredentialsManager.getCredentials(this) ?: return
    val queue = loadPhoneSensorQueue(this)
    if (queue.isEmpty()) return
    val remaining =
      withTimeoutOrNull(UPLOAD_TIMEOUT_MS) {
        uploadPhoneSensorQueue(queue, post = { chunk ->
          postPhoneSensorReadings(httpClient, credentials.apiUrl, credentials.authToken, chunk)
        })
      } ?: return
    val sent = queue.size - remaining.size
    if (sent > 0) updatePhoneSensorQueue(this) { it.drop(sent) }
  }

  private fun createNotificationChannel() {
    val channel =
      NotificationChannel(
        CHANNEL_ID,
        "Phone sensors",
        NotificationManager.IMPORTANCE_LOW,
      ).apply {
        description = "Shown while the phone's own sensors are recorded"
        setShowBadge(false)
      }
    getSystemService(NotificationManager::class.java).createNotificationChannel(channel)
  }

  private fun buildNotification(
    kinds: List<PhoneSensorKind>,
    interval: Int,
  ): Notification {
    val openIntent =
      Intent(this, MainActivity::class.java).apply {
        flags = Intent.FLAG_ACTIVITY_SINGLE_TOP
      }
    val openPendingIntent =
      PendingIntent.getActivity(
        this,
        0,
        openIntent,
        PendingIntent.FLAG_UPDATE_CURRENT or PendingIntent.FLAG_IMMUTABLE,
      )
    val stopPendingIntent =
      PendingIntent.getService(
        this,
        1,
        Intent(this, PhoneSensorService::class.java).apply { action = ACTION_STOP },
        PendingIntent.FLAG_UPDATE_CURRENT or PendingIntent.FLAG_IMMUTABLE,
      )
    return NotificationCompat
      .Builder(this, CHANNEL_ID)
      .setContentTitle("Recording phone sensors")
      .setContentText(recordingSummary(kinds, interval))
      .setSmallIcon(R.mipmap.ic_launcher)
      .setOngoing(true)
      .setSilent(true)
      .setContentIntent(openPendingIntent)
      .addAction(0, "Stop", stopPendingIntent)
      .build()
  }

  companion object {
    const val ACTION_START = "net.aurboda.action.PHONE_SENSORS_START"
    const val ACTION_SAMPLE = "net.aurboda.action.PHONE_SENSORS_SAMPLE"
    const val ACTION_STOP = "net.aurboda.action.PHONE_SENSORS_STOP"
    const val ACTION_ENSURE = "net.aurboda.action.PHONE_SENSORS_ENSURE"

    private fun start(
      context: Context,
      action: String,
    ) {
      context.startForegroundService(Intent(context, PhoneSensorService::class.java).apply { this.action = action })
    }

    fun recordingOn(context: Context): Boolean = isRecording(loadPhoneSensorSettings(context), availablePhoneSensorKinds(context))

    fun applySettings(context: Context) {
      if (recordingOn(context)) {
        start(context, ACTION_START)
      } else {
        cancelPhoneSensorAlarm(context)
        context.stopService(Intent(context, PhoneSensorService::class.java))
      }
    }

    /** False when recording is on but Android refused the start (a start from the background can be). */
    fun ensureRunning(context: Context): Boolean =
      try {
        if (recordingOn(context)) start(context, ACTION_ENSURE)
        true
      } catch (e: Exception) {
        Log.w(TAG, "Could not start phone sensor recording", e)
        false
      }
  }
}

class PhoneSensorAlarmReceiver : BroadcastReceiver() {
  override fun onReceive(
    context: Context,
    intent: Intent,
  ) {
    if (!PhoneSensorService.recordingOn(context)) return
    context
      .getSystemService(PowerManager::class.java)
      ?.newWakeLock(PowerManager.PARTIAL_WAKE_LOCK, WAKE_LOCK_TAG)
      ?.acquire(RECEIVER_WAKE_LOCK_MS)
    try {
      context.startService(Intent(context, PhoneSensorService::class.java).apply { action = PhoneSensorService.ACTION_SAMPLE })
      return
    } catch (e: IllegalStateException) {
      Log.d(TAG, "Recorder not in the foreground, starting it", e)
    }
    if (!PhoneSensorService.ensureRunning(context)) schedulePhoneSensorAlarm(context, intervalMinutesOf(loadPhoneSensorSettings(context)))
  }
}

class PhoneSensorBootReceiver : BroadcastReceiver() {
  override fun onReceive(
    context: Context,
    intent: Intent,
  ) {
    when (intent.action) {
      Intent.ACTION_BOOT_COMPLETED, Intent.ACTION_MY_PACKAGE_REPLACED -> PhoneSensorService.ensureRunning(context)
    }
  }
}
