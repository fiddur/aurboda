package net.aurboda.ble

import android.annotation.SuppressLint
import android.app.Notification
import android.app.NotificationChannel
import android.app.NotificationManager
import android.app.PendingIntent
import android.app.Service
import android.content.Context
import android.content.Intent
import android.os.Build
import android.os.IBinder
import android.util.Log
import androidx.core.app.NotificationCompat
import androidx.health.connect.client.HealthConnectClient
import io.ktor.client.HttpClient
import io.ktor.client.engine.android.Android
import io.ktor.client.plugins.contentnegotiation.ContentNegotiation
import io.ktor.client.request.headers
import io.ktor.client.request.post
import io.ktor.client.request.setBody
import io.ktor.http.ContentType
import io.ktor.http.HttpHeaders
import io.ktor.http.HttpStatusCode
import io.ktor.http.contentType
import io.ktor.serialization.kotlinx.json.json
import kotlinx.coroutines.CancellationException
import kotlinx.coroutines.CoroutineScope
import kotlinx.coroutines.Dispatchers
import kotlinx.coroutines.Job
import kotlinx.coroutines.NonCancellable
import kotlinx.coroutines.SupervisorJob
import kotlinx.coroutines.cancel
import kotlinx.coroutines.delay
import kotlinx.coroutines.flow.MutableStateFlow
import kotlinx.coroutines.flow.StateFlow
import kotlinx.coroutines.flow.asStateFlow
import kotlinx.coroutines.isActive
import kotlinx.coroutines.launch
import kotlinx.coroutines.withContext
import kotlinx.coroutines.withTimeoutOrNull
import kotlinx.serialization.Serializable
import net.aurboda.AccountName
import net.aurboda.CredentialsManager
import net.aurboda.MainActivity
import net.aurboda.R
import net.aurboda.appJson
import net.aurboda.isPermanentRefusal
import net.aurboda.phonesensors.PhoneSensorUploadOutcome
import net.aurboda.phonesensors.postPhoneSensorReadings
import java.time.Instant
import java.time.ZoneId
import java.time.temporal.ChronoUnit
import java.util.Locale

private const val TAG = "SensorService"
private const val NOTIFICATION_ID = 1001
private const val CHANNEL_ID = "sensor_service_channel"
private const val SYNC_INTERVAL_MS = 5000L
private const val RR_BUFFER_MIN_SIZE = 30
private const val RR_BUFFER_MAX_SIZE = 300 // Maximum intervals (~5 minutes at 60bpm)
private const val CHART_HISTORY_DURATION_MS = 5 * 60 * 1000L
private const val ONE_MINUTE_MS = 60_000L
private const val RECONNECT_BASE_DELAY_MS = 2_000L
private const val RECONNECT_MAX_DELAY_MS = 60_000L
private const val RECONNECT_MAX_ATTEMPTS = 20
private const val STOP_UPLOAD_TIMEOUT_MS = 10_000L

/** Two bulk items each, under the server's 10,000 per request: about 80 minutes at one sample a second. */
private const val MAX_PENDING_SPEED_SAMPLES = 4_800

data class ChartDataPoint(
  val timestamp: Long, // epoch millis
  val value: Float,
)

data class DeviceState(
  val device: ConnectedDevice,
  val connectionState: BleConnectionState = BleConnectionState.Connected,
  val batteryLevel: Int? = null,
  val rssi: Int? = null,
  val lastDataReceivedTime: Instant? = null,
  val currentHeartRate: Int? = null,
  val currentCadence: Int? = null,
  val currentSpeed: Float? = null,
  val stepsSinceStart: Int = 0,
  val currentTreadmill: TreadmillReading? = null,
)

data class SensorServiceState(
  val isRunning: Boolean = false,
  val connectedDevices: Map<String, DeviceState> = emptyMap(), // keyed by device address
  val connectingDevices: Set<String> = emptySet(), // addresses of devices currently connecting
  val lastSyncTime: Instant? = null,
  val pendingSamples: Int = 0,
  val pendingCadenceSamples: Int = 0,
  val pendingSpeedSamples: Int = 0,
  val currentHrv: Double? = null, // Latest RMSSD in ms
  val hrvReliable: Boolean = false,
  val rrIntervalCount: Int = 0,
  val hrChartHistory: List<ChartDataPoint> = emptyList(), // 5 min HR history for chart
  val hrvChartHistory: List<ChartDataPoint> = emptyList(), // 5 min HRV history for chart
  val phoneStepCounterAvailable: Boolean = false,
  val phoneStepCounterActive: Boolean = false,
  val phoneStepsSinceStart: Int = 0,
  val phoneStepLastUpdateTime: Instant? = null,
  val treadmillSessionStart: Instant? = null,
) {
  // Convenience accessors for backward compatibility and easy access
  val hrDevice: DeviceState? get() = connectedDevices.values.find { it.device.type == SensorType.HEART_RATE }
  val rscDevice: DeviceState? get() = connectedDevices.values.find { it.device.type == SensorType.RUNNING_SPEED_CADENCE }
  val treadmillDevice: DeviceState? get() = connectedDevices.values.find { it.device.type == SensorType.TREADMILL }
  val currentHeartRate: Int? get() = hrDevice?.currentHeartRate
  val currentCadence: Int? get() = rscDevice?.currentCadence
  val stepsSinceStart: Int get() = rscDevice?.stepsSinceStart ?: 0
  val hasConnectedDevices: Boolean get() = connectedDevices.isNotEmpty()
  val isConnecting: Boolean get() = connectingDevices.isNotEmpty()
}

/**
 * Heart rate sample in Health Connect format for backend sync.
 */
@Serializable
data class LiveHeartRateSample(
  val time: String,
  val beatsPerMinute: Long,
)

/**
 * Heart rate record in Health Connect format for backend sync.
 * Uses simplified metadata suitable for live BLE data.
 */
@Serializable
data class LiveHeartRateRecord(
  val startTime: String,
  val endTime: String,
  val samples: List<LiveHeartRateSample>,
  val metadata: LiveRecordMetadata,
)

@Serializable
data class LiveRecordMetadata(
  val id: String,
  val dataOrigin: String = "net.aurboda",
  val device: LiveDeviceInfo? = null,
)

@Serializable
data class LiveDeviceInfo(
  val type: Int = 2, // TYPE_CHEST_STRAP
  val model: String? = null,
)

@Serializable
private data class HeartRateSyncBody(
  val data: List<LiveHeartRateRecord>,
)

/**
 * Steps record in Health Connect format for backend sync.
 */
@Serializable
data class LiveStepsRecord(
  val startTime: String,
  val endTime: String,
  val count: Long,
  val metadata: LiveRecordMetadata,
)

@Serializable
private data class StepsSyncBody(
  val data: List<LiveStepsRecord>,
)

data class MinuteStepBucket(
  val minuteStart: Instant, // Start of the clock minute (e.g., 11:46:00.000)
  var totalSteps: Long = 0,
  var lastCadence: Int = 0,
)

/**
 * HRV record in Health Connect format for backend sync.
 */
@Serializable
data class LiveHrvRecord(
  val time: String,
  val heartRateVariabilityMillis: Double,
  val metadata: LiveRecordMetadata,
)

@Serializable
private data class HrvSyncBody(
  val data: List<LiveHrvRecord>,
)

/**
 * Keeps connections alive in the background, buffers HR samples, syncs to backend every 5 seconds,
 * and writes what the backend took to Health Connect once a minute, in one batched call.
 *
 * All it holds is of one account, the one signed in when it was created, or that last was: [restart] when that changes.
 */
class SensorService : Service() {
  /** Null while nobody is known, or the store could not be read. */
  @Volatile private var account: AccountName? = null

  private val serviceScope = CoroutineScope(SupervisorJob() + Dispatchers.Main)
  private val connectionManagers = mutableMapOf<String, BleConnectionManager>()
  private val deviceJobs = mutableMapOf<String, List<Job>>() // Jobs per device address
  private var syncJob: Job? = null
  private var phoneStepJob: Job? = null

  private val reconnectJobs = mutableMapOf<String, Job>()
  private val reconnectAttempts = mutableMapOf<String, Int>()

  private var phoneStepCounter: PhoneStepCounter? = null

  private val sampleBuffer = mutableListOf<HeartRateSample>()
  private val cadenceSampleBuffer = mutableListOf<CadenceSample>()
  private val speedSampleBuffer = mutableListOf<SpeedSample>()
  private var lastRecordedSpeedKmh: Float? = null
  private var carriedClimb: CarriedClimb? = null
  private var treadmillSessions: Map<String, TreadmillSession> = emptyMap() // keyed by device address
  private var storedTreadmillSessions: Map<String, TreadmillSession> = emptyMap()
  private val rrIntervalBuffer = ArrayDeque<Int>(RR_BUFFER_MAX_SIZE)
  private val hrChartBuffer = mutableListOf<ChartDataPoint>()
  private val hrvChartBuffer = mutableListOf<ChartDataPoint>()

  // Step buckets keyed by minute start time (epoch millis truncated to minute)
  private val stepBuckets = mutableMapOf<Long, MinuteStepBucket>()
  private val phoneStepBuckets = mutableMapOf<Long, MinuteStepBucket>()
  private var healthConnectBuffer = LiveHealthConnectBuffer()
  private val bufferLock = Any()

  private var lastHealthConnectFlushMinute: Instant? = null

  // Never cancelled: serviceScope is, in onDestroy, and the flush on stop must outlive it.
  private val flushScope = CoroutineScope(SupervisorJob() + Dispatchers.IO)

  private val httpClient by lazy {
    HttpClient(Android) {
      install(ContentNegotiation) { json(appJson) }
    }
  }

  private val healthConnectClient by lazy {
    HealthConnectClient.getOrCreate(applicationContext)
  }

  override fun onCreate() {
    super.onCreate()
    Log.d(TAG, "Service created")
    createNotificationChannel()
    account = CredentialsManager.lastAccount(this)
    restoreTreadmillSessions()
  }

  override fun onStartCommand(
    intent: Intent?,
    flags: Int,
    startId: Int,
  ): Int {
    when (intent?.action) {
      ACTION_CONNECT -> {
        val deviceAddress = intent.getStringExtra(EXTRA_DEVICE_ADDRESS)
        if (deviceAddress != null) {
          if (!_serviceState.value.isRunning) {
            startForegroundWithNotification()
          }
          AutoReconnectPrefs.resume(this, deviceAddress)
          connectToDevice(deviceAddress)
        } else {
          Log.w(TAG, "No device address provided")
          if (!_serviceState.value.hasConnectedDevices) {
            stopSelf()
          }
        }
      }
      ACTION_DISCONNECT -> {
        val deviceAddress = intent.getStringExtra(EXTRA_DEVICE_ADDRESS)
        if (deviceAddress != null) {
          AutoReconnectPrefs.pause(this, deviceAddress)
          cancelReconnect(deviceAddress)
          disconnectDevice(deviceAddress)
        } else {
          pauseActiveDevices()
          reconnectJobs.values.forEach { it.cancel() }
          reconnectJobs.clear()
          reconnectAttempts.clear()
          carriedClimb = null
          disconnectAll()
        }
      }
      ACTION_STOP -> {
        pauseActiveDevices()
        reconnectJobs.values.forEach { it.cancel() }
        reconnectJobs.clear()
        reconnectAttempts.clear()
        stopSensorService()
      }
      ACTION_START_PHONE_STEPS -> {
        startPhoneStepCounter()
      }
      ACTION_STOP_PHONE_STEPS -> {
        stopPhoneStepCounter()
      }
      ACTION_AUTO_RECONNECT -> {
        reconnectSavedDevices()
      }
      ACTION_TOGGLE_AUTO_RECONNECT -> {
        val deviceAddress = intent.getStringExtra(EXTRA_DEVICE_ADDRESS)
        val enabled = intent.getBooleanExtra(EXTRA_AUTO_RECONNECT_ENABLED, false)
        if (deviceAddress != null) {
          handleAutoReconnectToggle(deviceAddress, enabled)
        }
      }
      null -> {
        // Service restarted by system (START_STICKY) -- must satisfy foreground contract
        reconnectSavedDevices()
      }
    }
    return START_STICKY
  }

  override fun onBind(intent: Intent?): IBinder? = null

  override fun onDestroy() {
    super.onDestroy()
    Log.d(TAG, "Service destroyed")
    cleanup()
    updateState { SensorServiceState() }
    serviceScope.cancel()
  }

  private fun createNotificationChannel() {
    if (Build.VERSION.SDK_INT >= Build.VERSION_CODES.O) {
      val channel =
        NotificationChannel(
          CHANNEL_ID,
          "Sensor Service",
          NotificationManager.IMPORTANCE_LOW,
        ).apply {
          description = "Keeps BLE sensor connections active"
          setShowBadge(false)
        }
      val notificationManager = getSystemService(NotificationManager::class.java)
      notificationManager.createNotificationChannel(channel)
    }
  }

  @SuppressLint("ForegroundServiceType")
  private fun startForegroundWithNotification() {
    val notification = buildNotification(_serviceState.value)
    startForeground(NOTIFICATION_ID, notification)
    updateState { it.copy(isRunning = true) }
  }

  private fun buildNotification(state: SensorServiceState): Notification {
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

    val stopIntent =
      Intent(this, SensorService::class.java).apply {
        action = ACTION_STOP
      }
    val stopPendingIntent =
      PendingIntent.getService(
        this,
        1,
        stopIntent,
        PendingIntent.FLAG_UPDATE_CURRENT or PendingIntent.FLAG_IMMUTABLE,
      )

    val contentText =
      buildString {
        val hrText = state.currentHeartRate?.let { "HR: $it BPM" }
        val treadmillText =
          state.treadmillDevice
            ?.currentTreadmill
            ?.speedKmh
            ?.let { String.format(Locale.ROOT, "Treadmill: %.1f km/h", it) }
        val cadenceText = state.currentCadence?.let { "Cadence: $it spm • ${state.stepsSinceStart} steps" }
        val phoneStepsText = if (state.phoneStepCounterActive) "Phone: ${state.phoneStepsSinceStart} steps" else null
        val stepsText = cadenceText ?: phoneStepsText
        val parts = listOfNotNull(hrText, treadmillText, stepsText)

        when {
          parts.isNotEmpty() -> append(parts.joinToString(" • "))
          state.hasConnectedDevices -> append("${state.connectedDevices.size} sensor(s) connected")
          state.isConnecting -> append("Connecting...")
          reconnectJobs.isNotEmpty() -> append("Reconnecting to ${reconnectJobs.size} device(s)...")
          else -> append("Ready")
        }
      }

    return NotificationCompat
      .Builder(this, CHANNEL_ID)
      .setContentTitle("Aurboda - Sensors Active")
      .setContentText(contentText)
      .setSmallIcon(R.mipmap.ic_launcher)
      .setOngoing(true)
      .setSilent(true)
      .setContentIntent(openPendingIntent)
      .addAction(0, "Stop", stopPendingIntent)
      .build()
  }

  private fun updateNotification() {
    val notification = buildNotification(_serviceState.value)
    val notificationManager = getSystemService(NotificationManager::class.java)
    notificationManager.notify(NOTIFICATION_ID, notification)
  }

  private fun reconnectSavedDevices() {
    val savedDevices = AutoReconnectPrefs.getDevicesToReconnect(this)
    if (savedDevices.isNotEmpty()) {
      Log.d(TAG, "Auto-reconnecting to ${savedDevices.size} saved device(s)")
      if (!_serviceState.value.isRunning) {
        startForegroundWithNotification()
      }
      savedDevices.forEach { saved ->
        connectToDevice(saved.address, autoConnect = true)
      }
    } else {
      Log.d(TAG, "No saved devices to auto-reconnect")
      if (!_serviceState.value.hasConnectedDevices && !_serviceState.value.isConnecting) {
        // Must satisfy foreground contract before stopping
        if (!_serviceState.value.isRunning) {
          startForegroundWithNotification()
        }
        stopSensorService()
      }
    }
  }

  private fun connectToDevice(
    deviceAddress: String,
    autoConnect: Boolean = false,
  ) {
    if (connectionManagers.containsKey(deviceAddress)) {
      Log.w(TAG, "Already connected to device: $deviceAddress")
      return
    }
    if (_serviceState.value.connectingDevices.contains(deviceAddress)) {
      Log.w(TAG, "Already connecting to device: $deviceAddress")
      return
    }

    Log.d(TAG, "Connecting to device: $deviceAddress (autoConnect=$autoConnect)")
    updateState { it.copy(connectingDevices = it.connectingDevices + deviceAddress) }

    val manager = BleConnectionManager(this, climbOnConnect(carriedClimb, deviceAddress))
    val jobs = mutableListOf<Job>()

    jobs +=
      serviceScope.launch {
        manager.connectionState.collect { state ->
          Log.d(TAG, "Connection state for $deviceAddress: $state")

          when (state) {
            is BleConnectionState.Connected -> {
              reconnectAttempts.remove(deviceAddress)
              updateState { it.copy(connectingDevices = it.connectingDevices - deviceAddress) }
              startDataCollection(manager, deviceAddress)
              startSyncLoop()
            }
            is BleConnectionState.Disconnected -> {
              handleDeviceDisconnected(deviceAddress)
            }
            is BleConnectionState.Error -> {
              Log.e(TAG, "Connection error for $deviceAddress: ${state.message}")
              updateState { it.copy(connectingDevices = it.connectingDevices - deviceAddress) }
              // Reconnect will be handled by handleDeviceDisconnected when Disconnected follows
            }
            else -> {}
          }
        }
      }

    jobs +=
      serviceScope.launch {
        manager.connectedDeviceInfo.collect { device ->
          if (device != null) {
            if (device.type == SensorType.TREADMILL) carriedClimb = null
            updateState { state ->
              val deviceState =
                state.connectedDevices[deviceAddress]?.copy(device = device)
                  ?: DeviceState(device = device)
              state.copy(connectedDevices = state.connectedDevices + (deviceAddress to deviceState))
            }
            updateNotification()
          }
        }
      }

    jobs +=
      serviceScope.launch {
        manager.batteryLevel.collect { level ->
          updateDeviceState(deviceAddress) { it.copy(batteryLevel = level) }
        }
      }

    jobs +=
      serviceScope.launch {
        manager.currentHeartRate.collect { hr ->
          updateDeviceState(deviceAddress) { it.copy(currentHeartRate = hr) }
          updateNotification()
        }
      }

    jobs +=
      serviceScope.launch {
        manager.currentCadence.collect { cadence ->
          updateDeviceState(deviceAddress) { it.copy(currentCadence = cadence) }
          updateNotification()
        }
      }

    jobs +=
      serviceScope.launch {
        manager.currentSpeed.collect { speed ->
          updateDeviceState(deviceAddress) { it.copy(currentSpeed = speed) }
        }
      }

    jobs +=
      serviceScope.launch {
        manager.currentTreadmill.collect { reading ->
          updateDeviceState(deviceAddress) { it.copy(currentTreadmill = reading) }
          updateNotification()
        }
      }

    jobs +=
      serviceScope.launch {
        manager.stepsSinceStart.collect { steps ->
          updateDeviceState(deviceAddress) { it.copy(stepsSinceStart = steps) }
          updateNotification()
        }
      }

    jobs +=
      serviceScope.launch {
        manager.rssi.collect { rssi ->
          updateDeviceState(deviceAddress) { it.copy(rssi = rssi) }
        }
      }

    jobs +=
      serviceScope.launch {
        manager.lastDataReceivedTime.collect { time ->
          updateDeviceState(deviceAddress) { it.copy(lastDataReceivedTime = time) }
        }
      }

    connectionManagers[deviceAddress] = manager
    deviceJobs[deviceAddress] = jobs

    manager.connect(deviceAddress, autoConnect = autoConnect)
  }

  private fun updateDeviceState(
    deviceAddress: String,
    update: (DeviceState) -> DeviceState,
  ) {
    updateState { state ->
      val deviceState = state.connectedDevices[deviceAddress] ?: return@updateState state
      state.copy(connectedDevices = state.connectedDevices + (deviceAddress to update(deviceState)))
    }
  }

  private fun handleDeviceDisconnected(deviceAddress: String) {
    Log.d(TAG, "Device disconnected: $deviceAddress")

    val disconnectedType = _serviceState.value.connectedDevices[deviceAddress]?.device?.type
    if (disconnectedType == SensorType.TREADMILL) {
      synchronized(bufferLock) {
        lastRecordedSpeedKmh = null
      }
    }

    val wasHrDevice = disconnectedType == SensorType.HEART_RATE
    if (wasHrDevice) {
      synchronized(bufferLock) {
        rrIntervalBuffer.clear()
        hrChartBuffer.clear()
        hrvChartBuffer.clear()
        Log.d(TAG, "Cleared RR interval buffer and chart history due to HR device disconnect")
      }
      updateState {
        it.copy(
          currentHrv = null,
          hrvReliable = false,
          rrIntervalCount = 0,
          hrChartHistory = emptyList(),
          hrvChartHistory = emptyList(),
        )
      }
    }

    deviceJobs[deviceAddress]?.forEach { it.cancel() }
    deviceJobs.remove(deviceAddress)

    val shouldAutoReconnect = AutoReconnectPrefs.shouldAutoReconnect(this, deviceAddress)
    val manager = connectionManagers[deviceAddress]
    if (disconnectedType == SensorType.TREADMILL && manager != null) {
      carriedClimb = climbToCarry(deviceAddress, manager.climb, shouldAutoReconnect)
    }
    if (disconnectedType == SensorType.TREADMILL && !shouldAutoReconnect) {
      applyAutoLogSteps(onTreadmillGone(treadmillSessions, deviceAddress))
    }

    manager?.close()
    connectionManagers.remove(deviceAddress)

    updateState { state ->
      state.copy(
        connectedDevices = state.connectedDevices - deviceAddress,
        connectingDevices = state.connectingDevices - deviceAddress,
      )
    }
    updateNotification()

    if (shouldAutoReconnect) {
      Log.d(TAG, "Auto-reconnect enabled for $deviceAddress, scheduling reconnect")
      scheduleReconnect(deviceAddress)
      return
    }

    if (connectionManagers.isEmpty() &&
      _serviceState.value.connectingDevices.isEmpty() &&
      reconnectJobs.isEmpty() &&
      !_serviceState.value.phoneStepCounterActive
    ) {
      Log.d(TAG, "No devices connected and no reconnects pending, stopping service")
      stopSensorService()
    }
  }

  private fun scheduleReconnect(deviceAddress: String) {
    reconnectJobs[deviceAddress]?.cancel()

    val attempt = (reconnectAttempts[deviceAddress] ?: 0) + 1
    reconnectAttempts[deviceAddress] = attempt

    if (attempt > RECONNECT_MAX_ATTEMPTS) {
      Log.w(TAG, "Max reconnect attempts ($RECONNECT_MAX_ATTEMPTS) reached for $deviceAddress")
      reconnectAttempts.remove(deviceAddress)
      reconnectJobs.remove(deviceAddress)
      dropCarriedClimb(deviceAddress)
      if (connectionManagers.isEmpty() &&
        _serviceState.value.connectingDevices.isEmpty() &&
        reconnectJobs.isEmpty() &&
        !_serviceState.value.phoneStepCounterActive
      ) {
        stopSensorService()
      }
      return
    }

    // Exponential backoff: 2s, 4s, 8s, 16s, 32s, 60s, 60s, ...
    val delayMs =
      (RECONNECT_BASE_DELAY_MS * (1L shl (attempt - 1).coerceAtMost(5)))
        .coerceAtMost(RECONNECT_MAX_DELAY_MS)

    Log.d(TAG, "Scheduling reconnect #$attempt for $deviceAddress in ${delayMs}ms")

    reconnectJobs[deviceAddress] =
      serviceScope.launch {
        delay(delayMs)
        if (AutoReconnectPrefs.shouldAutoReconnect(this@SensorService, deviceAddress) &&
          isBleEnabled(this@SensorService)
        ) {
          reconnectJobs.remove(deviceAddress)
          Log.d(TAG, "Attempting reconnect #$attempt for $deviceAddress")
          connectToDevice(deviceAddress, autoConnect = true)
        } else {
          reconnectJobs.remove(deviceAddress)
          Log.d(TAG, "Skipping reconnect for $deviceAddress (auto-reconnect off or paused, or BLE disabled)")
          reconnectAttempts.remove(deviceAddress)
          dropCarriedClimb(deviceAddress)
        }
      }
  }

  private fun pauseActiveDevices() {
    (connectionManagers.keys + reconnectJobs.keys + _serviceState.value.connectingDevices)
      .forEach { AutoReconnectPrefs.pause(this, it) }
  }

  private fun cancelReconnect(deviceAddress: String) {
    reconnectJobs[deviceAddress]?.cancel()
    reconnectJobs.remove(deviceAddress)
    reconnectAttempts.remove(deviceAddress)
    dropCarriedClimb(deviceAddress)
  }

  private fun dropCarriedClimb(deviceAddress: String) {
    if (carriedClimb?.address == deviceAddress) carriedClimb = null
  }

  private fun handleAutoReconnectToggle(
    deviceAddress: String,
    enabled: Boolean,
  ) {
    val deviceState = _serviceState.value.connectedDevices[deviceAddress]
    if (enabled && deviceState != null) {
      val saved =
        SavedDevice(
          address = deviceAddress,
          name = deviceState.device.name,
          type = deviceState.device.type,
        )
      AutoReconnectPrefs.addDevice(this, saved)
      Log.d(TAG, "Auto-reconnect enabled for ${saved.name} ($deviceAddress)")
    } else {
      AutoReconnectPrefs.removeDevice(this, deviceAddress)
      cancelReconnect(deviceAddress)
      Log.d(TAG, "Auto-reconnect disabled for $deviceAddress")
    }
    // Notify UI by emitting updated state (force re-read of prefs)
    updateState { it.copy() }
  }

  private fun startDataCollection(
    manager: BleConnectionManager,
    deviceAddress: String,
  ) {
    val existingJobs = deviceJobs[deviceAddress]?.toMutableList() ?: mutableListOf()

    existingJobs +=
      serviceScope.launch {
        manager.heartRateSamples.collect { sample ->
          synchronized(bufferLock) {
            sampleBuffer.add(sample)

            val now = System.currentTimeMillis()
            val cutoff = now - CHART_HISTORY_DURATION_MS
            hrChartBuffer.add(ChartDataPoint(now, sample.bpm.toFloat()))
            hrChartBuffer.removeAll { it.timestamp < cutoff }

            updateState {
              it.copy(
                pendingSamples = sampleBuffer.size,
                hrChartHistory = hrChartBuffer.toList(),
              )
            }

            sample.rrIntervals?.forEach { rr ->
              if (rrIntervalBuffer.size >= RR_BUFFER_MAX_SIZE) {
                rrIntervalBuffer.removeFirst()
              }
              rrIntervalBuffer.addLast(rr)
            }
          }
        }
      }

    existingJobs +=
      serviceScope.launch {
        var lastSampleTime: Instant? = null
        manager.cadenceSamples.collect { sample ->
          synchronized(bufferLock) {
            cadenceSampleBuffer.add(sample)

            val sampleTimeMs = sample.timestamp.toEpochMilli()
            val minuteStartMs = sampleTimeMs - (sampleTimeMs % ONE_MINUTE_MS)
            val minuteStart = Instant.ofEpochMilli(minuteStartMs)

            val bucket =
              stepBuckets.getOrPut(minuteStartMs) {
                MinuteStepBucket(minuteStart = minuteStart)
              }

            lastSampleTime?.let { lastTime ->
              val elapsedSeconds =
                java.time.Duration
                  .between(lastTime, sample.timestamp)
                  .toMillis() / 1000.0
              if (elapsedSeconds > 0 && elapsedSeconds < 30) {
                val stepsInInterval = (sample.cadence * elapsedSeconds / 60.0).toLong()
                bucket.totalSteps += stepsInInterval
              }
            }
            bucket.lastCadence = sample.cadence
            lastSampleTime = sample.timestamp

            updateState { it.copy(pendingCadenceSamples = cadenceSampleBuffer.size) }
          }
        }
      }

    existingJobs +=
      serviceScope.launch {
        manager.treadmillReadings.collect { reading ->
          val kmh = reading.speedKmh ?: return@collect
          applyAutoLogSteps(
            onTreadmillSpeed(treadmillSessions, deviceAddress, reading.timestamp.toEpochMilli(), kmh) {
              CredentialsManager.signedInAccount(this@SensorService)
            },
          )
          synchronized(bufferLock) {
            if (shouldRecordSpeed(lastRecordedSpeedKmh, kmh)) {
              speedSampleBuffer.add(
                SpeedSample(timestamp = reading.timestamp, kmh = kmh, climbMeters = reading.climbMeters ?: 0.0),
              )
              lastRecordedSpeedKmh = kmh
              updateState { it.copy(pendingSpeedSamples = speedSampleBuffer.size) }
            }
          }
        }
      }

    deviceJobs[deviceAddress] = existingJobs
  }

  private fun restoreTreadmillSessions() {
    val sessions = TreadmillAutoLogPrefs.openSessions(this)
    treadmillSessions = sessions
    storedTreadmillSessions = sessions
    applyAutoLogSteps(onTreadmillsRestored(sessions, account))
    publishTreadmillSessionStart()
    // No sensor may connect again, and only the loop's tick ends a session the belt has left.
    if (treadmillSessions.isNotEmpty()) startSyncLoop()
  }

  private fun applyAutoLogSteps(steps: AutoLogSteps) {
    val startsChanged = startsOf(steps.sessions) != startsOf(treadmillSessions)
    treadmillSessions = steps.sessions
    steps.finished.forEach { logTreadmillActivity(it) }
    if (startsChanged) {
      storeTreadmillSessions()
      publishTreadmillSessionStart()
    }
  }

  private fun startsOf(sessions: Map<String, TreadmillSession>): Map<String, Long> = sessions.mapValues { it.value.start_millis }

  private fun publishTreadmillSessionStart() {
    val start = earliestStart(treadmillSessions)?.let { Instant.ofEpochMilli(it) }
    updateState { it.copy(treadmillSessionStart = start) }
  }

  private fun storeTreadmillSessions() {
    if (treadmillSessions == storedTreadmillSessions) return
    TreadmillAutoLogPrefs.saveOpenSessions(this, treadmillSessions)
    storedTreadmillSessions = treadmillSessions
  }

  private fun logTreadmillActivity(ended: FinishedTreadmillSession) {
    val finished = ended.copy(account = ended.account ?: CredentialsManager.lastAccount(this))
    val enabled = TreadmillAutoLogPrefs.isEnabled(this)
    val outcome = treadmillSessionOutcome(finished, logged = enabled) ?: return
    val stored = TreadmillAutoLogPrefs.outcomes(this)
    TreadmillAutoLogPrefs.saveOutcomes(this, outcomesAfterSession(stored, outcome, System.currentTimeMillis()))
    val verdict = if (enabled) "logged" else "not logged, the switch is off"
    val start = Instant.ofEpochMilli(finished.start_millis)
    Log.d(TAG, "Treadmill session ended, $start to ${Instant.ofEpochMilli(finished.end_millis)}: $verdict")
    if (!enabled) return
    val payload = autoLoggedTreadmillActivity(finished) ?: return
    val entry = queueTreadmillActivity(this, payload, finished.account)
    flushScope.launch { sendQueuedTreadmillActivity(this@SensorService, httpClient, entry) }
  }

  private fun startSyncLoop() {
    syncJob?.cancel()
    syncJob =
      serviceScope.launch {
        while (true) {
          delay(SYNC_INTERVAL_MS)
          applyAutoLogSteps(onTreadmillsTick(treadmillSessions, System.currentTimeMillis()))
          storeTreadmillSessions()
          syncPendingSamples()
          flushHealthConnectOncePerMinute()
        }
      }
  }

  private suspend fun syncPendingSamples() {
    val hrSamplesToSync: List<HeartRateSample>
    val speedSamplesToSync: List<SpeedSample>
    val rrIntervalsForHrv: List<Int>
    val completedStepBuckets: List<MinuteStepBucket>
    val completedPhoneStepBuckets: List<MinuteStepBucket>

    synchronized(bufferLock) {
      hrSamplesToSync = sampleBuffer.toList()
      speedSamplesToSync = speedSampleBuffer.toList()
      // Copy RR intervals for HRV calculation (don't clear - rolling window)
      rrIntervalsForHrv = rrIntervalBuffer.toList()

      val nowMs = System.currentTimeMillis()
      val currentMinuteStartMs = nowMs - (nowMs % ONE_MINUTE_MS)

      completedStepBuckets =
        stepBuckets.entries
          .filter { it.key < currentMinuteStartMs && it.value.totalSteps > 0 }
          .map { it.value }
          .sortedBy { it.minuteStart }

      completedStepBuckets.forEach { bucket ->
        stepBuckets.remove(bucket.minuteStart.toEpochMilli())
      }

      completedPhoneStepBuckets =
        phoneStepBuckets.entries
          .filter { it.key < currentMinuteStartMs && it.value.totalSteps > 0 }
          .map { it.value }
          .sortedBy { it.minuteStart }

      completedPhoneStepBuckets.forEach { bucket ->
        phoneStepBuckets.remove(bucket.minuteStart.toEpochMilli())
      }

      // Clear raw cadence samples (they've been accumulated into buckets)
      cadenceSampleBuffer.clear()

      if (hrSamplesToSync.isEmpty() &&
        speedSamplesToSync.isEmpty() &&
        completedStepBuckets.isEmpty() &&
        completedPhoneStepBuckets.isEmpty()
      ) {
        return
      }
      sampleBuffer.clear()
      speedSampleBuffer.clear()
      updateState { it.copy(pendingSamples = 0, pendingCadenceSamples = 0, pendingSpeedSamples = 0) }
    }

    if (hrSamplesToSync.isNotEmpty()) {
      Log.d(TAG, "Syncing ${hrSamplesToSync.size} HR samples")
      val backendSuccess = syncHeartRateToBackend(hrSamplesToSync)
      if (!backendSuccess) {
        synchronized(bufferLock) {
          sampleBuffer.addAll(0, hrSamplesToSync)
          updateState { it.copy(pendingSamples = sampleBuffer.size) }
        }
      } else {
        bufferForHealthConnect(LiveHealthConnectBuffer(heartRate = hrSamplesToSync))
      }
    }

    if (speedSamplesToSync.isNotEmpty()) {
      Log.d(TAG, "Syncing ${speedSamplesToSync.size} treadmill speed samples")
      // A stop cancels this loop mid-upload; the samples go back for the upload on stop to send.
      val taken =
        try {
          syncSpeedToBackend(speedSamplesToSync)
        } catch (e: CancellationException) {
          putBackSpeedSamples(speedSamplesToSync)
          throw e
        }
      if (!taken) putBackSpeedSamples(speedSamplesToSync)
    }

    if (completedStepBuckets.isNotEmpty()) {
      val totalSteps = completedStepBuckets.sumOf { it.totalSteps }
      Log.d(TAG, "Syncing ${completedStepBuckets.size} BLE step bucket(s) with $totalSteps total steps")
      val backendSuccess = syncStepBucketsToBackend(completedStepBuckets, "ble-footpod")
      if (!backendSuccess) {
        synchronized(bufferLock) {
          completedStepBuckets.forEach { bucket ->
            stepBuckets[bucket.minuteStart.toEpochMilli()] = bucket
          }
        }
      } else {
        bufferForHealthConnect(LiveHealthConnectBuffer(steps = completedStepBuckets.map { it.copy() }))
      }
    }

    if (completedPhoneStepBuckets.isNotEmpty()) {
      val totalSteps = completedPhoneStepBuckets.sumOf { it.totalSteps }
      Log.d(TAG, "Syncing ${completedPhoneStepBuckets.size} phone step bucket(s) with $totalSteps total steps")
      val backendSuccess = syncStepBucketsToBackend(completedPhoneStepBuckets, "phone")
      if (!backendSuccess) {
        synchronized(bufferLock) {
          completedPhoneStepBuckets.forEach { bucket ->
            phoneStepBuckets[bucket.minuteStart.toEpochMilli()] = bucket
          }
        }
      } else {
        bufferForHealthConnect(LiveHealthConnectBuffer(steps = completedPhoneStepBuckets.map { it.copy() }))
      }
    }

    if (rrIntervalsForHrv.size >= RR_BUFFER_MIN_SIZE) {
      val hrvResult = calculateHrv(rrIntervalsForHrv)
      Log.d(
        TAG,
        "HRV calculation: rmssd=${hrvResult.rmssd}, valid=${hrvResult.validIntervals}, " +
          "artifacts=${hrvResult.artifactCount} (${String.format("%.1f", hrvResult.artifactPercentage)}%), " +
          "reliable=${hrvResult.isReliable}",
      )

      if (hrvResult.rmssd != null) {
        synchronized(bufferLock) {
          val now = System.currentTimeMillis()
          val cutoff = now - CHART_HISTORY_DURATION_MS
          hrvChartBuffer.add(ChartDataPoint(now, hrvResult.rmssd.toFloat()))
          hrvChartBuffer.removeAll { it.timestamp < cutoff }
        }
      }

      updateState {
        it.copy(
          currentHrv = hrvResult.rmssd,
          hrvReliable = hrvResult.isReliable,
          rrIntervalCount = rrIntervalsForHrv.size,
          hrvChartHistory = hrvChartBuffer.toList(),
        )
      }

      if (hrvResult.isReliable && hrvResult.rmssd != null) {
        val timestamp = Instant.now()
        syncHrvToBackend(hrvResult.rmssd, timestamp)
        bufferForHealthConnect(LiveHealthConnectBuffer(hrv = listOf(HrvReading(timestamp, hrvResult.rmssd))))
      }
    } else {
      updateState {
        it.copy(
          currentHrv = null,
          hrvReliable = false,
          rrIntervalCount = rrIntervalsForHrv.size,
        )
      }
      if (rrIntervalsForHrv.isNotEmpty()) {
        Log.d(TAG, "HRV: Collecting RR intervals (${rrIntervalsForHrv.size}/$RR_BUFFER_MIN_SIZE)")
      }
    }

    updateState { it.copy(lastSyncTime = Instant.now()) }
  }

  private fun heartRateDeviceInfo(): LiveDeviceInfo? =
    connectionManagers.values
      .find { it.connectedDeviceInfo.value?.type == SensorType.HEART_RATE }
      ?.connectedDeviceInfo
      ?.value
      ?.let { device ->
        LiveDeviceInfo(
          type = 2, // TYPE_CHEST_STRAP
          model = device.name,
        )
      }

  private fun putBackSpeedSamples(samples: List<SpeedSample>) {
    synchronized(bufferLock) {
      speedSampleBuffer.addAll(0, samples)
      val overflow = speedSampleBuffer.size - MAX_PENDING_SPEED_SAMPLES
      if (overflow > 0) {
        Log.w(TAG, "Dropping the $overflow oldest unsent treadmill samples")
        speedSampleBuffer.subList(0, overflow).clear()
      }
      updateState { it.copy(pendingSpeedSamples = speedSampleBuffer.size) }
    }
  }

  /** Null as well when another account is signed in by now. */
  private fun credentials(): CredentialsManager.Credentials? {
    if (account == null) account = CredentialsManager.lastAccount(this)
    return CredentialsManager.getCredentials(this)?.takeIf { it.account == account }
  }

  /** [deviceInfo] is passed in on stop, where the connections are closed before the upload runs. */
  private suspend fun syncHeartRateToBackend(
    samples: List<HeartRateSample>,
    deviceInfo: LiveDeviceInfo? = heartRateDeviceInfo(),
  ): Boolean {
    val credentials =
      credentials() ?: run {
        Log.w(TAG, "No credentials, skipping backend sync")
        return true // Don't block on missing credentials
      }

    if (samples.isEmpty()) return true

    val sortedSamples = samples.sortedBy { it.timestamp }
    val startTime = sortedSamples.first().timestamp
    val endTime = sortedSamples.last().timestamp.plusSeconds(1)

    val recordId = "live-hr-${startTime.epochSecond}-${startTime.nano}"

    val record =
      LiveHeartRateRecord(
        startTime = startTime.toString(),
        endTime = endTime.toString(),
        samples =
          sortedSamples.map { sample ->
            LiveHeartRateSample(
              time = sample.timestamp.toString(),
              beatsPerMinute = sample.bpm.toLong(),
            )
          },
        metadata =
          LiveRecordMetadata(
            id = recordId,
            device = deviceInfo,
          ),
      )

    return try {
      val response =
        httpClient.post("${credentials.apiUrl}/sync/HeartRateRecord") {
          contentType(ContentType.Application.Json)
          headers { append(HttpHeaders.Authorization, "Bearer ${credentials.authToken}") }
          setBody(HeartRateSyncBody(listOf(record)))
        }
      val success = response.status == HttpStatusCode.OK || response.status == HttpStatusCode.Created
      Log.d(TAG, "Backend sync ${if (success) "succeeded" else "failed"}: ${response.status}")
      success
    } catch (e: Exception) {
      Log.e(TAG, "Backend sync error", e)
      false
    }
  }

  private suspend fun syncSpeedToBackend(samples: List<SpeedSample>): Boolean {
    val credentials =
      credentials() ?: run {
        Log.w(TAG, "No credentials, skipping backend sync")
        return true // Don't block on missing credentials
      }

    if (samples.isEmpty()) return true

    return when (
      val outcome =
        postPhoneSensorReadings(
          httpClient,
          credentials.apiUrl,
          credentials.authToken,
          treadmillMetricReadings(samples),
          source = FTMS_SOURCE,
        )
    ) {
      is PhoneSensorUploadOutcome.Sent -> {
        if (outcome.refusedIndexes.isNotEmpty()) {
          Log.w(TAG, "Backend refused ${outcome.refusedIndexes.size} treadmill readings")
        }
        Log.d(TAG, "Treadmill backend sync succeeded (${samples.size} samples)")
        true
      }
      is PhoneSensorUploadOutcome.Failed -> {
        // A 404 is a server without the route, so the samples wait for it; another refusal would refuse them forever.
        val refused = outcome.status != 404 && isPermanentRefusal(outcome.status)
        Log.w(TAG, "Treadmill backend sync failed: ${outcome.status ?: "no answer"}${if (refused) ", dropping them" else ""}")
        refused
      }
    }
  }

  /**
   * Each bucket represents one clock minute with
   * timestamps aligned to minute boundaries (e.g., 11:46:00.000 - 11:46:59.999).
   */
  private suspend fun syncStepBucketsToBackend(
    buckets: List<MinuteStepBucket>,
    source: String = "ble-footpod",
  ): Boolean {
    val credentials =
      credentials() ?: run {
        Log.w(TAG, "No credentials, skipping backend sync")
        return true // Don't block on missing credentials
      }

    if (buckets.isEmpty()) return true

    val deviceInfo =
      when (source) {
        "phone" ->
          LiveDeviceInfo(
            type = 1, // TYPE_PHONE
            model = android.os.Build.MODEL,
          )
        else -> {
          val rscManager =
            connectionManagers.values.find {
              it.connectedDeviceInfo.value?.type == SensorType.RUNNING_SPEED_CADENCE
            }
          rscManager?.connectedDeviceInfo?.value?.let { device ->
            LiveDeviceInfo(
              type = 4, // TYPE_WATCH or foot pod
              model = device.name,
            )
          }
        }
      }

    val records =
      buckets.map { bucket ->
        val minuteEnd = bucket.minuteStart.plusMillis(ONE_MINUTE_MS - 1) // 11:46:59.999
        val recordId = "live-steps-$source-${bucket.minuteStart.epochSecond}"

        LiveStepsRecord(
          startTime = bucket.minuteStart.toString(),
          endTime = minuteEnd.toString(),
          count = bucket.totalSteps,
          metadata =
            LiveRecordMetadata(
              id = recordId,
              device = deviceInfo,
            ),
        )
      }

    return try {
      val response =
        httpClient.post("${credentials.apiUrl}/sync/StepsRecord") {
          contentType(ContentType.Application.Json)
          headers { append(HttpHeaders.Authorization, "Bearer ${credentials.authToken}") }
          setBody(StepsSyncBody(records))
        }
      val success = response.status == HttpStatusCode.OK || response.status == HttpStatusCode.Created
      val totalSteps = buckets.sumOf { it.totalSteps }
      Log.d(
        TAG,
        "Steps backend sync (${buckets.size} minutes, $totalSteps steps) ${if (success) "succeeded" else "failed"}: ${response.status}",
      )
      success
    } catch (e: Exception) {
      Log.e(TAG, "Steps backend sync error", e)
      false
    }
  }

  private suspend fun syncHrvToBackend(
    rmssd: Double,
    timestamp: Instant,
  ) {
    val credentials =
      credentials() ?: run {
        Log.w(TAG, "No credentials, skipping HRV backend sync")
        return
      }

    val recordId = "live-hrv-${timestamp.epochSecond}-${timestamp.nano}"

    val hrManager =
      connectionManagers.values.find {
        it.connectedDeviceInfo.value?.type == SensorType.HEART_RATE
      }
    val deviceInfo =
      hrManager?.connectedDeviceInfo?.value?.let { device ->
        LiveDeviceInfo(
          type = 2, // TYPE_CHEST_STRAP
          model = device.name,
        )
      }

    val record =
      LiveHrvRecord(
        time = timestamp.toString(),
        heartRateVariabilityMillis = rmssd,
        metadata =
          LiveRecordMetadata(
            id = recordId,
            device = deviceInfo,
          ),
      )

    try {
      val response =
        httpClient.post("${credentials.apiUrl}/sync/HeartRateVariabilityRmssdRecord") {
          contentType(ContentType.Application.Json)
          headers { append(HttpHeaders.Authorization, "Bearer ${credentials.authToken}") }
          setBody(HrvSyncBody(listOf(record)))
        }
      val success = response.status == HttpStatusCode.OK || response.status == HttpStatusCode.Created
      Log.d(TAG, "HRV backend sync ${if (success) "succeeded" else "failed"}: ${response.status}")
    } catch (e: Exception) {
      Log.e(TAG, "HRV backend sync error", e)
    }
  }

  private fun bufferForHealthConnect(readings: LiveHealthConnectBuffer) {
    synchronized(bufferLock) {
      healthConnectBuffer = withoutExpired(healthConnectBuffer + readings, Instant.now())
    }
  }

  private fun withoutExpired(
    buffer: LiveHealthConnectBuffer,
    now: Instant,
  ): LiveHealthConnectBuffer {
    val kept = buffer.dropBefore(now.minus(LIVE_BUFFER_MAX_AGE))
    val dropped = buffer.size() - kept.size()
    if (dropped > 0) {
      Log.w(TAG, "Dropped $dropped live readings older than ${LIVE_BUFFER_MAX_AGE.toHours()} hours that Health Connect never took")
    }
    return kept
  }

  /** Health Connect allows 1000 writes per 15 minutes, so the 5-second loop writes at most once a clock minute. */
  private suspend fun flushHealthConnectOncePerMinute() {
    val now = Instant.now()
    val minute = now.truncatedTo(ChronoUnit.MINUTES)
    if (minute == lastHealthConnectFlushMinute) return
    lastHealthConnectFlushMinute = minute

    val due =
      synchronized(bufferLock) {
        val kept = withoutExpired(healthConnectBuffer, now)
        val (before, rest) = kept.splitAt(nextWriteCutoff(kept, now))
        healthConnectBuffer = rest
        before
      }
    if (due.isEmpty()) return

    // A reconnect restarts the loop; the batch taken out of the buffer must still be written or put back.
    val unwritten = withContext(NonCancellable) { writeLiveBatch(due) }
    if (!unwritten.isEmpty()) {
      synchronized(bufferLock) {
        healthConnectBuffer = unwritten + healthConnectBuffer
      }
    }
  }

  /**
   * [syncLoop] is joined first: an upload it has in flight puts its samples back, and a write puts
   * back what Health Connect refused. The samples left unsent, often the closing zero of a treadmill,
   * get one bounded upload attempt; what the backend took then goes to Health Connect with the rest.
   */
  private fun flushOnStop(
    syncLoop: Job?,
    heartRate: List<HeartRateSample>,
    speed: List<SpeedSample>,
    heartRateDevice: LiveDeviceInfo?,
  ) {
    flushScope.launch {
      syncLoop?.join()
      val (pendingHeartRate, pendingSpeed) =
        synchronized(bufferLock) {
          val taken = (sampleBuffer + heartRate) to (speedSampleBuffer + speed)
          sampleBuffer.clear()
          speedSampleBuffer.clear()
          taken
        }
      uploadOnStop(pendingHeartRate, pendingSpeed, heartRateDevice)

      var rest =
        synchronized(bufferLock) {
          val taken = healthConnectBuffer
          healthConnectBuffer = LiveHealthConnectBuffer()
          withoutExpired(taken, Instant.now())
        }
      while (!rest.isEmpty()) {
        val (due, later) = rest.splitAt(nextWriteCutoff(rest, Instant.MAX))
        if (!writeLiveBatch(due).isEmpty()) {
          Log.w(TAG, "Dropping ${rest.summary()} that Health Connect did not take as the sensors stopped")
          break
        }
        rest = later
      }
    }
  }

  private suspend fun uploadOnStop(
    heartRate: List<HeartRateSample>,
    speed: List<SpeedSample>,
    heartRateDevice: LiveDeviceInfo?,
  ) {
    var heartRateSent = heartRate.isEmpty()
    var speedSent = speed.isEmpty()
    if (heartRateSent && speedSent) return
    withTimeoutOrNull<Unit>(STOP_UPLOAD_TIMEOUT_MS) {
      if (!heartRateSent) {
        heartRateSent = syncHeartRateToBackend(heartRate, heartRateDevice)
        if (heartRateSent) bufferForHealthConnect(LiveHealthConnectBuffer(heartRate = heartRate))
      }
      if (!speedSent) speedSent = syncSpeedToBackend(speed)
    }
    if (!heartRateSent) Log.w(TAG, "Dropping ${heartRate.size} HR samples the backend did not take as the sensors stopped")
    if (!speedSent) Log.w(TAG, "Dropping ${speed.size} treadmill samples the backend did not take as the sensors stopped")
  }

  /** Writes [batch] in one Health Connect call and returns what to try again: all of it, or nothing. */
  private suspend fun writeLiveBatch(batch: LiveHealthConnectBuffer): LiveHealthConnectBuffer {
    val grantedPermissions =
      try {
        healthConnectClient.permissionController.getGrantedPermissions()
      } catch (e: CancellationException) {
        throw e
      } catch (e: Exception) {
        Log.e(TAG, "Could not read the Health Connect permissions, keeping ${batch.summary()}", e)
        return batch
      }

    val records = liveHealthConnectRecords(batch, grantedPermissions, ZoneId.systemDefault())
    if (records.isEmpty()) return LiveHealthConnectBuffer()

    return when (val outcome = writeLiveRecords(records) { healthConnectClient.insertRecords(it) }) {
      LiveWriteOutcome.Written -> {
        Log.d(TAG, "Wrote ${records.size} records (${batch.summary()}) to Health Connect")
        LiveHealthConnectBuffer()
      }
      LiveWriteOutcome.RateLimited -> {
        Log.w(TAG, "Health Connect refused the write for its rate limit, keeping ${batch.summary()}")
        batch
      }
      is LiveWriteOutcome.Failed -> {
        Log.e(TAG, "Health Connect write error, dropping ${batch.summary()}", outcome.error)
        LiveHealthConnectBuffer()
      }
    }
  }

  private fun disconnectDevice(deviceAddress: String) {
    Log.d(TAG, "Disconnecting device: $deviceAddress")
    connectionManagers[deviceAddress]?.disconnect()
  }

  private fun disconnectAll() {
    Log.d(TAG, "Disconnecting all devices...")
    connectionManagers.keys.toList().forEach { address ->
      connectionManagers[address]?.disconnect()
    }
  }

  private fun startPhoneStepCounter() {
    Log.d(TAG, "Starting phone step counter")

    if (phoneStepCounter == null) {
      phoneStepCounter = PhoneStepCounter(applicationContext)
    }

    val counter = phoneStepCounter!!

    updateState { it.copy(phoneStepCounterAvailable = counter.isAvailable.value) }

    if (!counter.isAvailable.value) {
      Log.w(TAG, "Phone step counter not available on this device")
      return
    }

    if (!_serviceState.value.isRunning) {
      startForegroundWithNotification()
    }

    if (counter.startMonitoring()) {
      updateState { it.copy(phoneStepCounterActive = true) }

      if (syncJob == null || syncJob?.isActive != true) {
        startSyncLoop()
      }

      phoneStepJob?.cancel()
      phoneStepJob =
        serviceScope.launch {
          var lastStepCount = 0

          counter.stepsSinceStart.collect { steps ->
            updateState { it.copy(phoneStepsSinceStart = steps) }

            val now = Instant.now()
            val minuteStartMs = now.toEpochMilli() - (now.toEpochMilli() % ONE_MINUTE_MS)

            synchronized(bufferLock) {
              val stepsDelta = steps - lastStepCount

              if (stepsDelta > 0) {
                val bucket =
                  phoneStepBuckets.getOrPut(minuteStartMs) {
                    MinuteStepBucket(minuteStart = Instant.ofEpochMilli(minuteStartMs))
                  }

                bucket.totalSteps += stepsDelta
                Log.d(TAG, "Phone steps: +$stepsDelta in bucket ${bucket.minuteStart}, total in bucket: ${bucket.totalSteps}")
              }

              lastStepCount = steps
            }

            updateNotification()
          }
        }

      serviceScope.launch {
        counter.lastUpdateTime.collect { time ->
          updateState { it.copy(phoneStepLastUpdateTime = time) }
        }
      }

      Log.d(TAG, "Phone step counter started")
    } else {
      Log.e(TAG, "Failed to start phone step counter")
    }
  }

  private fun stopPhoneStepCounter() {
    Log.d(TAG, "Stopping phone step counter")
    phoneStepJob?.cancel()
    phoneStepJob = null
    phoneStepCounter?.stopMonitoring()
    updateState {
      it.copy(
        phoneStepCounterActive = false,
        phoneStepsSinceStart = 0,
        phoneStepLastUpdateTime = null,
      )
    }
    synchronized(bufferLock) {
      phoneStepBuckets.clear()
    }

    if (!_serviceState.value.hasConnectedDevices &&
      !_serviceState.value.isConnecting &&
      reconnectJobs.isEmpty()
    ) {
      stopSensorService()
    } else {
      updateNotification()
    }
  }

  private fun stopSensorService() {
    Log.d(TAG, "Stopping service...")
    cleanup()
    stopForeground(STOP_FOREGROUND_REMOVE)
    stopSelf()
    updateState { SensorServiceState() }
  }

  private fun cleanup() {
    val syncLoop = syncJob
    syncLoop?.cancel()
    phoneStepJob?.cancel()
    val heartRateDevice = heartRateDeviceInfo()
    carriedClimb = null

    reconnectJobs.values.forEach { it.cancel() }
    reconnectJobs.clear()
    reconnectAttempts.clear()

    phoneStepCounter?.stopMonitoring()
    phoneStepCounter = null

    deviceJobs.values.forEach { jobs ->
      jobs.forEach { it.cancel() }
    }
    deviceJobs.clear()

    connectionManagers.values.forEach { it.close() }
    connectionManagers.clear()

    applyAutoLogSteps(onTreadmillsGone(treadmillSessions))

    val (heartRate, speed) =
      synchronized(bufferLock) {
        val taken = sampleBuffer.toList() to speedSampleBuffer.toList()
        sampleBuffer.clear()
        cadenceSampleBuffer.clear()
        speedSampleBuffer.clear()
        lastRecordedSpeedKmh = null
        rrIntervalBuffer.clear()
        hrChartBuffer.clear()
        hrvChartBuffer.clear()
        stepBuckets.clear()
        phoneStepBuckets.clear()
        taken
      }

    flushOnStop(syncLoop, heartRate, speed, heartRateDevice)
  }

  /** Once destroyed it has nothing more to say: what was under way would write into the next service's state. */
  private fun updateState(update: (SensorServiceState) -> SensorServiceState) {
    if (serviceScope.isActive) _serviceState.value = update(_serviceState.value)
  }

  companion object {
    const val ACTION_CONNECT = "net.aurboda.action.CONNECT_SENSOR"
    const val ACTION_DISCONNECT = "net.aurboda.action.DISCONNECT_SENSOR"
    const val ACTION_STOP = "net.aurboda.action.STOP_SENSOR_SERVICE"
    const val ACTION_START_PHONE_STEPS = "net.aurboda.action.START_PHONE_STEPS"
    const val ACTION_STOP_PHONE_STEPS = "net.aurboda.action.STOP_PHONE_STEPS"
    const val ACTION_AUTO_RECONNECT = "net.aurboda.action.AUTO_RECONNECT"
    const val ACTION_TOGGLE_AUTO_RECONNECT = "net.aurboda.action.TOGGLE_AUTO_RECONNECT"
    const val EXTRA_DEVICE_ADDRESS = "device_address"
    const val EXTRA_AUTO_RECONNECT_ENABLED = "auto_reconnect_enabled"

    private val _serviceState = MutableStateFlow(SensorServiceState())
    val serviceState: StateFlow<SensorServiceState> = _serviceState.asStateFlow()

    fun connect(
      context: Context,
      deviceAddress: String,
    ) {
      val intent =
        Intent(context, SensorService::class.java).apply {
          action = ACTION_CONNECT
          putExtra(EXTRA_DEVICE_ADDRESS, deviceAddress)
        }
      context.startForegroundService(intent)
    }

    fun disconnect(
      context: Context,
      deviceAddress: String,
    ) {
      val intent =
        Intent(context, SensorService::class.java).apply {
          action = ACTION_DISCONNECT
          putExtra(EXTRA_DEVICE_ADDRESS, deviceAddress)
        }
      context.startService(intent)
    }

    fun disconnectAll(context: Context) {
      val intent =
        Intent(context, SensorService::class.java).apply {
          action = ACTION_DISCONNECT
        }
      context.startService(intent)
    }

    fun startPhoneStepCounter(context: Context) {
      val intent =
        Intent(context, SensorService::class.java).apply {
          action = ACTION_START_PHONE_STEPS
        }
      context.startForegroundService(intent)
    }

    fun stopPhoneStepCounter(context: Context) {
      val intent =
        Intent(context, SensorService::class.java).apply {
          action = ACTION_STOP_PHONE_STEPS
        }
      context.startService(intent)
    }

    fun stop(context: Context) {
      val intent =
        Intent(context, SensorService::class.java).apply {
          action = ACTION_STOP
        }
      context.startService(intent)
    }

    fun autoReconnect(context: Context) {
      val intent =
        Intent(context, SensorService::class.java).apply {
          action = ACTION_AUTO_RECONNECT
        }
      context.startForegroundService(intent)
    }

    /** For another account than the one whose readings it holds: a new service, with the same sensors. */
    fun restart(context: Context) {
      val state = serviceState.value
      try {
        context.stopService(Intent(context, SensorService::class.java))
        if (!state.isRunning) return
        val saved = AutoReconnectPrefs.getDevicesToReconnect(context).map { it.address }
        if (saved.isNotEmpty()) autoReconnect(context)
        (state.connectedDevices.keys + state.connectingDevices - saved.toSet()).forEach { connect(context, it) }
        if (state.phoneStepCounterActive) startPhoneStepCounter(context)
      } catch (e: RuntimeException) {
        Log.w(TAG, "The sensors did not start again for the new account", e)
      }
    }

    fun toggleAutoReconnect(
      context: Context,
      deviceAddress: String,
      enabled: Boolean,
    ) {
      val intent =
        Intent(context, SensorService::class.java).apply {
          action = ACTION_TOGGLE_AUTO_RECONNECT
          putExtra(EXTRA_DEVICE_ADDRESS, deviceAddress)
          putExtra(EXTRA_AUTO_RECONNECT_ENABLED, enabled)
        }
      context.startService(intent)
    }

    internal fun updateServiceState(state: SensorServiceState) {
      _serviceState.value = state
    }
  }
}
