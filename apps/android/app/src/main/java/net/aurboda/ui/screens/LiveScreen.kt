package net.aurboda.ui.screens

import android.Manifest
import android.content.Intent
import android.provider.Settings
import android.util.Log
import androidx.activity.compose.rememberLauncherForActivityResult
import androidx.activity.result.contract.ActivityResultContracts
import androidx.compose.foundation.Canvas
import androidx.compose.foundation.background
import androidx.compose.foundation.border
import androidx.compose.foundation.layout.Arrangement
import androidx.compose.foundation.layout.Box
import androidx.compose.foundation.layout.Column
import androidx.compose.foundation.layout.Row
import androidx.compose.foundation.layout.Spacer
import androidx.compose.foundation.layout.fillMaxHeight
import androidx.compose.foundation.layout.fillMaxSize
import androidx.compose.foundation.layout.fillMaxWidth
import androidx.compose.foundation.layout.height
import androidx.compose.foundation.layout.padding
import androidx.compose.foundation.layout.size
import androidx.compose.foundation.layout.width
import androidx.compose.foundation.rememberScrollState
import androidx.compose.foundation.verticalScroll
import androidx.compose.material.icons.Icons
import androidx.compose.material.icons.filled.Favorite
import androidx.compose.material.icons.filled.PlayArrow
import androidx.compose.material.icons.filled.Search
import androidx.compose.material3.Button
import androidx.compose.material3.Card
import androidx.compose.material3.CardDefaults
import androidx.compose.material3.CircularProgressIndicator
import androidx.compose.material3.Icon
import androidx.compose.material3.MaterialTheme
import androidx.compose.material3.OutlinedButton
import androidx.compose.material3.Switch
import androidx.compose.material3.Text
import androidx.compose.material3.TextButton
import androidx.compose.runtime.Composable
import androidx.compose.runtime.DisposableEffect
import androidx.compose.runtime.LaunchedEffect
import androidx.compose.runtime.collectAsState
import androidx.compose.runtime.getValue
import androidx.compose.runtime.mutableStateListOf
import androidx.compose.runtime.mutableStateOf
import androidx.compose.runtime.remember
import androidx.compose.runtime.rememberCoroutineScope
import androidx.compose.runtime.setValue
import androidx.compose.ui.Alignment
import androidx.compose.ui.Modifier
import androidx.compose.ui.graphics.Color
import androidx.compose.ui.graphics.Path
import androidx.compose.ui.graphics.drawscope.Stroke
import androidx.compose.ui.platform.LocalContext
import androidx.compose.ui.platform.LocalView
import androidx.compose.ui.text.font.FontWeight
import androidx.compose.ui.text.style.TextAlign
import androidx.compose.ui.unit.dp
import androidx.compose.ui.unit.sp
import androidx.health.connect.client.HealthConnectClient
import androidx.health.connect.client.PermissionController
import androidx.health.connect.client.permission.HealthPermission
import androidx.health.connect.client.records.HeartRateRecord
import androidx.health.connect.client.records.StepsRecord
import io.ktor.client.HttpClient
import io.ktor.client.engine.android.Android
import io.ktor.client.plugins.contentnegotiation.ContentNegotiation
import io.ktor.serialization.kotlinx.json.json
import kotlinx.coroutines.delay
import kotlinx.coroutines.launch
import net.aurboda.appJson
import net.aurboda.ble.AutoReconnectPrefs
import net.aurboda.ble.BleScanState
import net.aurboda.ble.ChartDataPoint
import net.aurboda.ble.DeviceState
import net.aurboda.ble.DiscoveredDevice
import net.aurboda.ble.SCREEN_HOLD_AFTER_DROPOUT_MS
import net.aurboda.ble.ScreenHold
import net.aurboda.ble.SensorService
import net.aurboda.ble.SensorType
import net.aurboda.ble.TreadmillAutoLogPrefs
import net.aurboda.ble.TreadmillReading
import net.aurboda.ble.TreadmillSessionOutcome
import net.aurboda.ble.autoLogCaption
import net.aurboda.ble.autoLogOutcomeText
import net.aurboda.ble.hasBlePermissions
import net.aurboda.ble.isBleEnabled
import net.aurboda.ble.isBleSupported
import net.aurboda.ble.outcomesAfterLogging
import net.aurboda.ble.paceMinPerKm
import net.aurboda.ble.queueTreadmillActivity
import net.aurboda.ble.scanForSensors
import net.aurboda.ble.screenHold
import net.aurboda.ble.sendQueuedTreadmillActivity
import net.aurboda.ble.shownOutcomes
import java.time.Duration
import java.time.Instant
import java.time.ZoneId
import java.util.Locale

@Composable
fun LiveScreen(modifier: Modifier = Modifier) {
  val context = LocalContext.current
  var hasPermissions by remember { mutableStateOf(hasBlePermissions(context)) }
  var bleEnabled by remember { mutableStateOf(isBleEnabled(context)) }
  val bleSupported = remember { isBleSupported(context) }
  var autoLogEnabled by remember { mutableStateOf(TreadmillAutoLogPrefs.isEnabled(context)) }
  var outcomes by remember { mutableStateOf(TreadmillAutoLogPrefs.outcomes(context)) }
  val scope = rememberCoroutineScope()
  val httpClient =
    remember {
      lazy {
        HttpClient(Android) {
          install(ContentNegotiation) { json(appJson) }
        }
      }
    }

  DisposableEffect(context) {
    outcomes = TreadmillAutoLogPrefs.pruneOutcomes(context, System.currentTimeMillis())
    val stop = TreadmillAutoLogPrefs.observeOutcomes(context) { outcomes = TreadmillAutoLogPrefs.outcomes(context) }
    onDispose { stop() }
  }

  DisposableEffect(httpClient) {
    onDispose { if (httpClient.isInitialized()) httpClient.value.close() }
  }

  // Activity recognition permission for phone step counter (Android 10+)
  var hasActivityRecognitionPermission by remember {
    mutableStateOf(
      androidx.core.content.ContextCompat.checkSelfPermission(
        context,
        Manifest.permission.ACTIVITY_RECOGNITION,
      ) == android.content.pm.PackageManager.PERMISSION_GRANTED,
    )
  }
  val activityRecognitionPermissionLauncher =
    rememberLauncherForActivityResult(
      contract = ActivityResultContracts.RequestPermission(),
    ) { granted ->
      hasActivityRecognitionPermission = granted
      if (granted) {
        SensorService.startPhoneStepCounter(context)
      }
    }

  val healthConnectClient = remember { HealthConnectClient.getOrCreate(context) }
  var hasHrWritePermission by remember { mutableStateOf<Boolean?>(null) }
  var hasStepsWritePermission by remember { mutableStateOf<Boolean?>(null) }
  var pendingDeviceToConnect by remember { mutableStateOf<DiscoveredDevice?>(null) }

  val hrWritePermission =
    remember {
      HealthPermission.getWritePermission(HeartRateRecord::class)
    }
  val stepsWritePermission =
    remember {
      HealthPermission.getWritePermission(StepsRecord::class)
    }

  val healthConnectPermissionLauncher =
    rememberLauncherForActivityResult(
      contract = PermissionController.createRequestPermissionResultContract(),
    ) { granted: Set<String> ->
      // Only update permission state if we actually asked for that permission
      // (don't set to false if we didn't ask for it)
      if (granted.contains(hrWritePermission)) {
        hasHrWritePermission = true
      }
      if (granted.contains(stepsWritePermission)) {
        hasStepsWritePermission = true
      }
      Log.d("LiveScreen", "Health Connect permission granted: $granted")

      // Connect to device regardless of permission result - data still syncs to backend,
      // and SensorService gracefully handles missing Health Connect write permission
      pendingDeviceToConnect?.let { device ->
        SensorService.connect(context, device.address)
        pendingDeviceToConnect = null
      }
    }

  // Only set to true if granted; leave as null if not granted (so we ask on first connect)
  LaunchedEffect(Unit) {
    val granted = healthConnectClient.permissionController.getGrantedPermissions()
    val hrGranted = granted.contains(hrWritePermission)
    val stepsGranted = granted.contains(stepsWritePermission)
    if (hrGranted) hasHrWritePermission = true
    if (stepsGranted) hasStepsWritePermission = true
    Log.d("LiveScreen", "Initial Health Connect permissions: hr=$hrGranted, steps=$stepsGranted")
  }

  val serviceState by SensorService.serviceState.collectAsState()
  val connectedDevices = serviceState.connectedDevices
  val connectingDevices = serviceState.connectingDevices

  val view = LocalView.current
  var holdScreen by remember { mutableStateOf(false) }
  LaunchedEffect(serviceState.hasConnectedDevices, serviceState.isRunning) {
    when (screenHold(serviceState, holdScreen)) {
      ScreenHold.HOLD -> holdScreen = true
      ScreenHold.RELEASE_AFTER_GRACE -> {
        delay(SCREEN_HOLD_AFTER_DROPOUT_MS)
        holdScreen = false
      }
      ScreenHold.RELEASE -> holdScreen = false
    }
  }
  DisposableEffect(view, holdScreen) {
    view.keepScreenOn = holdScreen
    onDispose { view.keepScreenOn = false }
  }

  var isScanning by remember { mutableStateOf(false) }
  var scanError by remember { mutableStateOf<String?>(null) }
  val discoveredDevices = remember { mutableStateListOf<DiscoveredDevice>() }

  val availableDevices =
    discoveredDevices.filter { device ->
      !connectedDevices.containsKey(device.address) && !connectingDevices.contains(device.address)
    }

  val permissionLauncher =
    rememberLauncherForActivityResult(
      contract = ActivityResultContracts.RequestMultiplePermissions(),
    ) { permissions ->
      hasPermissions = permissions.values.all { it }
    }

  LaunchedEffect(isScanning) {
    if (isScanning && hasPermissions && bleEnabled) {
      scanError = null
      discoveredDevices.clear()
      scanForSensors(context).collect { state ->
        when (state) {
          is BleScanState.Scanning -> { /* Already handled by isScanning flag */ }
          is BleScanState.DeviceFound -> {
            if (discoveredDevices.none { it.address == state.device.address }) {
              discoveredDevices.add(state.device)
            }
          }
          is BleScanState.Error -> {
            scanError = state.message
            isScanning = false
          }
          is BleScanState.ScanComplete -> {
            isScanning = false
          }
          is BleScanState.Idle -> { /* Initial state */ }
        }
      }
    }
  }

  Column(
    modifier =
      modifier
        .fillMaxSize()
        .verticalScroll(rememberScrollState())
        .padding(16.dp),
    horizontalAlignment = Alignment.CenterHorizontally,
  ) {
    Text(
      text = "Live Sensors",
      style = MaterialTheme.typography.headlineMedium,
      modifier = Modifier.padding(bottom = 16.dp),
    )

    shownOutcomes(outcomes, System.currentTimeMillis()).forEach { outcome ->
      TreadmillOutcomeCard(
        outcome = outcome,
        onLog = {
          // Queued inside the coroutine: a claim taken before it would never be released if it is cancelled unstarted.
          // The stored outcomes, not the shown ones, so a second tap finds it logged.
          scope.launch {
            val client = httpClient.value
            val (updated, payload) = outcomesAfterLogging(TreadmillAutoLogPrefs.outcomes(context), outcome) ?: return@launch
            TreadmillAutoLogPrefs.saveOutcomes(context, updated)
            val entry = queueTreadmillActivity(context, payload, account = null)
            sendQueuedTreadmillActivity(context.applicationContext, client, entry)
          }
        },
        onDismiss = { TreadmillAutoLogPrefs.saveOutcomes(context, TreadmillAutoLogPrefs.outcomes(context) - outcome) },
      )
      Spacer(modifier = Modifier.height(12.dp))
    }

    if (!bleSupported) {
      Text(
        text = "Bluetooth Low Energy is not supported on this device",
        color = MaterialTheme.colorScheme.error,
        textAlign = TextAlign.Center,
      )
      return@Column
    }

    if (!hasPermissions) {
      Column(
        horizontalAlignment = Alignment.CenterHorizontally,
        verticalArrangement = Arrangement.spacedBy(8.dp),
      ) {
        Text(
          text = "Bluetooth permissions are required to connect to heart rate monitors and step sensors.",
          textAlign = TextAlign.Center,
        )
        Button(
          onClick = {
            permissionLauncher.launch(
              arrayOf(
                Manifest.permission.BLUETOOTH_SCAN,
                Manifest.permission.BLUETOOTH_CONNECT,
                Manifest.permission.ACCESS_FINE_LOCATION,
              ),
            )
          },
        ) {
          Text("Grant Permissions")
        }
      }
      return@Column
    }

    if (!bleEnabled) {
      Column(
        horizontalAlignment = Alignment.CenterHorizontally,
        verticalArrangement = Arrangement.spacedBy(8.dp),
      ) {
        Text(
          text = "Bluetooth is disabled. Please enable it to connect to sensors.",
          textAlign = TextAlign.Center,
        )
        Button(
          onClick = {
            context.startActivity(Intent(Settings.ACTION_BLUETOOTH_SETTINGS))
          },
        ) {
          Text("Open Bluetooth Settings")
        }
        Button(
          onClick = { bleEnabled = isBleEnabled(context) },
        ) {
          Text("Refresh")
        }
      }
      return@Column
    }

    if (connectedDevices.isNotEmpty()) {
      connectedDevices.forEach { (address, deviceState) ->
        val healthConnectEnabled =
          when (deviceState.device.type) {
            SensorType.HEART_RATE -> hasHrWritePermission == true
            SensorType.RUNNING_SPEED_CADENCE -> hasStepsWritePermission == true
            SensorType.TREADMILL -> true
          }
        val requiredPermissions =
          when (deviceState.device.type) {
            SensorType.HEART_RATE -> setOf(hrWritePermission)
            SensorType.RUNNING_SPEED_CADENCE -> setOf(stepsWritePermission)
            SensorType.TREADMILL -> emptySet<String>()
          }
        val autoReconnectEnabled = AutoReconnectPrefs.isAutoReconnectEnabled(context, address)
        ConnectedDeviceCard(
          deviceState = deviceState,
          serviceRunning = serviceState.isRunning,
          pendingSamples =
            serviceState.pendingSamples + serviceState.pendingCadenceSamples + serviceState.pendingSpeedSamples,
          healthConnectEnabled = healthConnectEnabled,
          autoReconnectEnabled = autoReconnectEnabled,
          autoLogEnabled = autoLogEnabled,
          autoLogSince = serviceState.treadmillSessionStart,
          currentHrv = serviceState.currentHrv,
          hrvReliable = serviceState.hrvReliable,
          rrIntervalCount = serviceState.rrIntervalCount,
          hrChartData = serviceState.hrChartHistory,
          hrvChartData = serviceState.hrvChartHistory,
          onEnableHealthConnect = {
            healthConnectPermissionLauncher.launch(requiredPermissions)
          },
          onToggleAutoReconnect = { enabled ->
            SensorService.toggleAutoReconnect(context, address, enabled)
          },
          onToggleAutoLog = { enabled ->
            TreadmillAutoLogPrefs.setEnabled(context, enabled)
            autoLogEnabled = enabled
          },
          onDisconnect = { SensorService.disconnect(context, address) },
        )
        Spacer(modifier = Modifier.height(12.dp))
      }
    }

    if (connectingDevices.isNotEmpty()) {
      Card(
        modifier = Modifier.fillMaxWidth(),
        colors =
          CardDefaults.cardColors(
            containerColor = MaterialTheme.colorScheme.secondaryContainer,
          ),
      ) {
        Row(
          modifier =
            Modifier
              .fillMaxWidth()
              .padding(16.dp),
          verticalAlignment = Alignment.CenterVertically,
          horizontalArrangement = Arrangement.Center,
        ) {
          CircularProgressIndicator(modifier = Modifier.size(24.dp))
          Spacer(modifier = Modifier.width(12.dp))
          Text("Connecting to ${connectingDevices.size} device(s)...")
        }
      }
      Spacer(modifier = Modifier.height(12.dp))
    }

    if (connectedDevices.size > 1) {
      OutlinedButton(
        onClick = { SensorService.stop(context) },
        modifier = Modifier.fillMaxWidth(),
      ) {
        Text("Stop All Sensors")
      }
      Spacer(modifier = Modifier.height(16.dp))
    }

    PhoneStepCounterCard(
      isActive = serviceState.phoneStepCounterActive,
      stepCount = serviceState.phoneStepsSinceStart,
      lastUpdateTime = serviceState.phoneStepLastUpdateTime,
      onStart = {
        if (hasActivityRecognitionPermission) {
          SensorService.startPhoneStepCounter(context)
        } else {
          activityRecognitionPermissionLauncher.launch(Manifest.permission.ACTIVITY_RECOGNITION)
        }
      },
      onStop = { SensorService.stopPhoneStepCounter(context) },
    )
    Spacer(modifier = Modifier.height(16.dp))

    // Always visible, so more devices can be added while some are connected.
    ScannerSection(
      isScanning = isScanning,
      discoveredDevices = availableDevices,
      scanError = scanError,
      onStartScan = {
        isScanning = true
      },
      onStopScan = {
        isScanning = false
      },
      onConnectDevice = { device ->
        isScanning = false

        val hasPermission =
          when (device.sensorType) {
            SensorType.HEART_RATE -> hasHrWritePermission
            SensorType.RUNNING_SPEED_CADENCE -> hasStepsWritePermission
            SensorType.TREADMILL -> true
          }
        val requiredPermissions =
          when (device.sensorType) {
            SensorType.HEART_RATE -> setOf(hrWritePermission)
            SensorType.RUNNING_SPEED_CADENCE -> setOf(stepsWritePermission)
            SensorType.TREADMILL -> emptySet<String>()
          }

        when (hasPermission) {
          true -> {
            SensorService.connect(context, device.address)
          }
          false -> {
            // Permission was denied previously, connect anyway
            // (data still syncs to backend, just not to Health Connect)
            SensorService.connect(context, device.address)
          }
          null -> {
            // Haven't asked yet, request permission first
            pendingDeviceToConnect = device
            healthConnectPermissionLauncher.launch(requiredPermissions)
          }
        }
      },
    )
  }
}

@Composable
private fun TreadmillOutcomeCard(
  outcome: TreadmillSessionOutcome,
  onLog: () -> Unit,
  onDismiss: () -> Unit,
) {
  Card(
    modifier = Modifier.fillMaxWidth(),
    colors =
      CardDefaults.cardColors(
        containerColor = MaterialTheme.colorScheme.secondaryContainer,
      ),
  ) {
    Column(
      modifier =
        Modifier
          .fillMaxWidth()
          .padding(16.dp),
      verticalArrangement = Arrangement.spacedBy(8.dp),
    ) {
      Text(autoLogOutcomeText(outcome, ZoneId.systemDefault()))
      Row(horizontalArrangement = Arrangement.spacedBy(8.dp)) {
        if (!outcome.logged) {
          Button(onClick = onLog) {
            Text("Log it")
          }
        }
        TextButton(onClick = onDismiss) {
          Text("Dismiss")
        }
      }
    }
  }
}

@Composable
private fun ConnectedDeviceCard(
  deviceState: DeviceState,
  serviceRunning: Boolean,
  pendingSamples: Int,
  healthConnectEnabled: Boolean,
  autoReconnectEnabled: Boolean,
  autoLogEnabled: Boolean,
  autoLogSince: Instant?,
  currentHrv: Double?,
  hrvReliable: Boolean,
  rrIntervalCount: Int,
  hrChartData: List<ChartDataPoint>,
  hrvChartData: List<ChartDataPoint>,
  onEnableHealthConnect: () -> Unit,
  onToggleAutoReconnect: (Boolean) -> Unit,
  onToggleAutoLog: (Boolean) -> Unit,
  onDisconnect: () -> Unit,
) {
  val device = deviceState.device
  val heartRate = deviceState.currentHeartRate
  val cadence = deviceState.currentCadence
  val stepsSinceStart = deviceState.stepsSinceStart
  val batteryLevel = deviceState.batteryLevel

  Card(
    modifier = Modifier.fillMaxWidth(),
    colors =
      CardDefaults.cardColors(
        containerColor = MaterialTheme.colorScheme.primaryContainer,
      ),
  ) {
    Box(modifier = Modifier.fillMaxWidth()) {
      if (device.type == SensorType.HEART_RATE && (hrChartData.isNotEmpty() || hrvChartData.isNotEmpty())) {
        LiveDataChart(
          hrData = hrChartData,
          hrvData = hrvChartData,
          modifier =
            Modifier
              .matchParentSize()
              .padding(start = 8.dp, end = 8.dp, top = 32.dp, bottom = 48.dp),
        )
      }

      Column(
        modifier =
          Modifier
            .fillMaxWidth()
            .padding(16.dp),
        horizontalAlignment = Alignment.CenterHorizontally,
      ) {
        Row(
          verticalAlignment = Alignment.CenterVertically,
          horizontalArrangement = Arrangement.Center,
        ) {
          Icon(
            imageVector =
              when (device.type) {
                SensorType.HEART_RATE -> Icons.Default.Favorite
                SensorType.RUNNING_SPEED_CADENCE -> Icons.Default.PlayArrow
                SensorType.TREADMILL -> Icons.Default.PlayArrow
              },
            contentDescription = null,
            tint =
              when (device.type) {
                SensorType.HEART_RATE -> MaterialTheme.colorScheme.error
                SensorType.RUNNING_SPEED_CADENCE -> MaterialTheme.colorScheme.primary
                SensorType.TREADMILL -> MaterialTheme.colorScheme.primary
              },
          )
          Spacer(modifier = Modifier.width(8.dp))
          Text(
            text = device.name ?: "Unknown Device",
            style = MaterialTheme.typography.titleMedium,
          )
          if (batteryLevel != null) {
            Spacer(modifier = Modifier.width(8.dp))
            BatteryIndicator(level = batteryLevel)
          }
        }

        ConnectionHealthIndicator(
          rssi = deviceState.rssi,
          lastDataReceivedTime = deviceState.lastDataReceivedTime,
        )

        Spacer(modifier = Modifier.height(12.dp))

        when (device.type) {
          SensorType.HEART_RATE -> {
            Row(
              verticalAlignment = Alignment.CenterVertically,
              horizontalArrangement = Arrangement.Center,
            ) {
              Column(horizontalAlignment = Alignment.CenterHorizontally) {
                Text(
                  text = heartRate?.toString() ?: "--",
                  fontSize = 48.sp,
                  fontWeight = FontWeight.Bold,
                  color = MaterialTheme.colorScheme.onPrimaryContainer,
                )
                Text(
                  text = "BPM",
                  style = MaterialTheme.typography.bodySmall,
                  color = MaterialTheme.colorScheme.onPrimaryContainer.copy(alpha = 0.7f),
                )
              }
              Spacer(modifier = Modifier.width(24.dp))
              Column(horizontalAlignment = Alignment.CenterHorizontally) {
                Text(
                  text = currentHrv?.let { String.format("%.0f", it) } ?: "--",
                  fontSize = 32.sp,
                  fontWeight = FontWeight.Bold,
                  color =
                    if (hrvReliable) {
                      MaterialTheme.colorScheme.onPrimaryContainer
                    } else {
                      MaterialTheme.colorScheme.onPrimaryContainer.copy(alpha = 0.5f)
                    },
                )
                Text(
                  text = if (rrIntervalCount < 30) "HRV ($rrIntervalCount/30)" else "HRV",
                  style = MaterialTheme.typography.bodySmall,
                  color = MaterialTheme.colorScheme.onPrimaryContainer.copy(alpha = 0.7f),
                )
              }
            }
          }
          SensorType.RUNNING_SPEED_CADENCE -> {
            Row(
              verticalAlignment = Alignment.CenterVertically,
              horizontalArrangement = Arrangement.Center,
            ) {
              Column(horizontalAlignment = Alignment.CenterHorizontally) {
                Text(
                  text = cadence?.toString() ?: "--",
                  fontSize = 48.sp,
                  fontWeight = FontWeight.Bold,
                  color = MaterialTheme.colorScheme.onPrimaryContainer,
                )
                Text(
                  text = "SPM",
                  style = MaterialTheme.typography.bodySmall,
                  color = MaterialTheme.colorScheme.onPrimaryContainer.copy(alpha = 0.7f),
                )
              }
              Spacer(modifier = Modifier.width(24.dp))
              Column(horizontalAlignment = Alignment.CenterHorizontally) {
                Text(
                  text = stepsSinceStart.toString(),
                  fontSize = 32.sp,
                  fontWeight = FontWeight.Bold,
                  color = MaterialTheme.colorScheme.onPrimaryContainer,
                )
                Text(
                  text = "steps",
                  style = MaterialTheme.typography.bodySmall,
                  color = MaterialTheme.colorScheme.onPrimaryContainer.copy(alpha = 0.7f),
                )
              }
            }
          }
          SensorType.TREADMILL -> TreadmillReadout(deviceState.currentTreadmill)
        }

        if (serviceRunning) {
          Spacer(modifier = Modifier.height(8.dp))
          val statusText =
            buildString {
              append(if (pendingSamples > 0) "Syncing ($pendingSamples pending)" else "Syncing")
              if (!healthConnectEnabled) {
                append(" • HC off")
              }
            }
          Text(
            text = statusText,
            style = MaterialTheme.typography.bodySmall,
            color =
              if (healthConnectEnabled) {
                MaterialTheme.colorScheme.onPrimaryContainer.copy(alpha = 0.7f)
              } else {
                MaterialTheme.colorScheme.error.copy(alpha = 0.8f)
              },
          )
        }

        Spacer(modifier = Modifier.height(8.dp))

        Row(
          verticalAlignment = Alignment.CenterVertically,
          horizontalArrangement = Arrangement.Center,
          modifier = Modifier.padding(vertical = 4.dp),
        ) {
          Text(
            text = "Auto-reconnect",
            style = MaterialTheme.typography.bodySmall,
            color = MaterialTheme.colorScheme.onPrimaryContainer.copy(alpha = 0.8f),
          )
          Spacer(modifier = Modifier.width(8.dp))
          Switch(
            checked = autoReconnectEnabled,
            onCheckedChange = onToggleAutoReconnect,
          )
        }

        if (device.type == SensorType.TREADMILL) {
          Row(
            verticalAlignment = Alignment.CenterVertically,
            horizontalArrangement = Arrangement.Center,
            modifier = Modifier.padding(vertical = 4.dp),
          ) {
            Text(
              text = "Log activity automatically",
              style = MaterialTheme.typography.bodySmall,
              color = MaterialTheme.colorScheme.onPrimaryContainer.copy(alpha = 0.8f),
            )
            Spacer(modifier = Modifier.width(8.dp))
            Switch(
              checked = autoLogEnabled,
              onCheckedChange = onToggleAutoLog,
            )
          }
          if (autoLogEnabled) {
            Text(
              text = autoLogCaption(autoLogSince, ZoneId.systemDefault()),
              style = MaterialTheme.typography.bodySmall,
              color = MaterialTheme.colorScheme.onPrimaryContainer.copy(alpha = 0.7f),
              textAlign = TextAlign.Center,
            )
          }
        }

        Row(
          horizontalArrangement = Arrangement.spacedBy(8.dp),
        ) {
          OutlinedButton(onClick = onDisconnect) {
            Text("Disconnect")
          }
          if (!healthConnectEnabled) {
            Button(onClick = onEnableHealthConnect) {
              Text("Enable HC")
            }
          }
        }
      }
    }
  }
}

@Composable
private fun TreadmillReadout(reading: TreadmillReading?) {
  val labelColor = MaterialTheme.colorScheme.onPrimaryContainer.copy(alpha = 0.7f)
  Column(horizontalAlignment = Alignment.CenterHorizontally) {
    Row(
      verticalAlignment = Alignment.CenterVertically,
      horizontalArrangement = Arrangement.Center,
    ) {
      Column(horizontalAlignment = Alignment.CenterHorizontally) {
        Text(
          text = reading?.speedKmh?.let { String.format(Locale.ROOT, "%.1f", it) } ?: "--",
          fontSize = 48.sp,
          fontWeight = FontWeight.Bold,
          color = MaterialTheme.colorScheme.onPrimaryContainer,
        )
        Text(
          text = "km/h",
          style = MaterialTheme.typography.bodySmall,
          color = labelColor,
        )
      }
      Spacer(modifier = Modifier.width(24.dp))
      Column(horizontalAlignment = Alignment.CenterHorizontally) {
        Text(
          text = paceMinPerKm(reading?.speedKmh) ?: "--",
          fontSize = 32.sp,
          fontWeight = FontWeight.Bold,
          color = MaterialTheme.colorScheme.onPrimaryContainer,
        )
        Text(
          text = "min/km",
          style = MaterialTheme.typography.bodySmall,
          color = labelColor,
        )
      }
    }
    val details =
      listOfNotNull(
        reading?.totalDistanceMeters?.let { String.format(Locale.ROOT, "%.2f km", it / 1000.0) },
        reading?.inclinationPercent?.let { String.format(Locale.ROOT, "%.1f %%", it) },
        reading?.elapsedTimeSeconds?.let { formatElapsed(it) },
      )
    if (details.isNotEmpty()) {
      Spacer(modifier = Modifier.height(4.dp))
      Text(
        text = details.joinToString(" • "),
        style = MaterialTheme.typography.bodyMedium,
        color = labelColor,
      )
    }
  }
}

private fun formatElapsed(totalSeconds: Int): String {
  val hours = totalSeconds / 3600
  val minutes = (totalSeconds % 3600) / 60
  val seconds = totalSeconds % 60
  return if (hours > 0) {
    String.format(Locale.ROOT, "%d:%02d:%02d", hours, minutes, seconds)
  } else {
    String.format(Locale.ROOT, "%d:%02d", minutes, seconds)
  }
}

@Composable
private fun PhoneStepCounterCard(
  isActive: Boolean,
  stepCount: Int,
  lastUpdateTime: Instant?,
  onStart: () -> Unit,
  onStop: () -> Unit,
) {
  Card(
    modifier = Modifier.fillMaxWidth(),
    colors =
      CardDefaults.cardColors(
        containerColor =
          if (isActive) {
            MaterialTheme.colorScheme.tertiaryContainer
          } else {
            MaterialTheme.colorScheme.surfaceVariant
          },
      ),
  ) {
    Column(
      modifier =
        Modifier
          .fillMaxWidth()
          .padding(16.dp),
      horizontalAlignment = Alignment.CenterHorizontally,
    ) {
      Row(
        verticalAlignment = Alignment.CenterVertically,
        horizontalArrangement = Arrangement.Center,
      ) {
        Icon(
          imageVector = Icons.Default.PlayArrow,
          contentDescription = null,
          tint = MaterialTheme.colorScheme.primary,
        )
        Spacer(modifier = Modifier.width(8.dp))
        Text(
          text = "Phone Step Counter",
          style = MaterialTheme.typography.titleMedium,
        )
      }

      if (isActive) {
        Spacer(modifier = Modifier.height(12.dp))

        Text(
          text = stepCount.toString(),
          fontSize = 48.sp,
          fontWeight = FontWeight.Bold,
          color = MaterialTheme.colorScheme.onTertiaryContainer,
        )
        Text(
          text = "steps",
          style = MaterialTheme.typography.bodySmall,
          color = MaterialTheme.colorScheme.onTertiaryContainer.copy(alpha = 0.7f),
        )

        if (lastUpdateTime != null) {
          Spacer(modifier = Modifier.height(4.dp))
          val now = remember { mutableStateOf(Instant.now()) }
          LaunchedEffect(Unit) {
            while (true) {
              now.value = Instant.now()
              kotlinx.coroutines.delay(1000)
            }
          }
          val staleness = Duration.between(lastUpdateTime, now.value).toMillis() / 1000.0
          val stalenessText =
            when {
              staleness < 1 -> "updating now"
              staleness < 60 -> "${staleness.toInt()}s ago"
              else -> "${(staleness / 60).toInt()}m ago"
            }
          Text(
            text = "Last update: $stalenessText",
            style = MaterialTheme.typography.labelSmall,
            color = MaterialTheme.colorScheme.onTertiaryContainer.copy(alpha = 0.6f),
          )
        }

        Spacer(modifier = Modifier.height(8.dp))
        OutlinedButton(onClick = onStop) {
          Text("Stop Counting")
        }
      } else {
        Spacer(modifier = Modifier.height(8.dp))
        Text(
          text = "Use your phone's built-in step sensor",
          style = MaterialTheme.typography.bodySmall,
          color = MaterialTheme.colorScheme.onSurfaceVariant.copy(alpha = 0.7f),
        )
        Spacer(modifier = Modifier.height(8.dp))
        Button(onClick = onStart) {
          Text("Start Counting")
        }
      }
    }
  }
}

@Composable
private fun ScannerSection(
  isScanning: Boolean,
  discoveredDevices: List<DiscoveredDevice>,
  scanError: String?,
  onStartScan: () -> Unit,
  onStopScan: () -> Unit,
  onConnectDevice: (DiscoveredDevice) -> Unit,
) {
  Column(
    modifier = Modifier.fillMaxWidth(),
    horizontalAlignment = Alignment.CenterHorizontally,
  ) {
    if (isScanning) {
      Row(
        verticalAlignment = Alignment.CenterVertically,
        horizontalArrangement = Arrangement.Center,
      ) {
        CircularProgressIndicator(modifier = Modifier.size(24.dp))
        Spacer(modifier = Modifier.width(12.dp))
        Text("Scanning for devices...")
      }
      Spacer(modifier = Modifier.height(8.dp))
      OutlinedButton(onClick = onStopScan) {
        Text("Stop Scan")
      }
    } else {
      Button(onClick = onStartScan) {
        Icon(
          imageVector = Icons.Default.Search,
          contentDescription = null,
        )
        Spacer(modifier = Modifier.width(8.dp))
        Text("Scan for Devices")
      }
    }

    if (scanError != null) {
      Spacer(modifier = Modifier.height(8.dp))
      Text(
        text = scanError,
        color = MaterialTheme.colorScheme.error,
      )
    }

    Spacer(modifier = Modifier.height(16.dp))

    if (discoveredDevices.isNotEmpty()) {
      Text(
        text = "Discovered Devices",
        style = MaterialTheme.typography.titleMedium,
        modifier = Modifier.padding(bottom = 8.dp),
      )

      Column(
        verticalArrangement = Arrangement.spacedBy(8.dp),
      ) {
        discoveredDevices.forEach { device ->
          DiscoveredDeviceItem(
            device = device,
            onConnect = { onConnectDevice(device) },
          )
        }
      }
    } else if (!isScanning && discoveredDevices.isEmpty()) {
      Text(
        text = "Tap 'Scan for Devices' to find nearby Bluetooth sensors.",
        textAlign = TextAlign.Center,
        color = MaterialTheme.colorScheme.onSurfaceVariant,
      )
      Spacer(modifier = Modifier.height(12.dp))
      Row(
        modifier = Modifier.fillMaxWidth(),
        horizontalArrangement = Arrangement.spacedBy(8.dp),
      ) {
        Card(
          modifier = Modifier.weight(1f),
          colors =
            CardDefaults.cardColors(
              containerColor = MaterialTheme.colorScheme.surfaceVariant,
            ),
        ) {
          Column(
            modifier = Modifier.padding(12.dp),
            horizontalAlignment = Alignment.CenterHorizontally,
          ) {
            Icon(
              imageVector = Icons.Default.Favorite,
              contentDescription = null,
              tint = MaterialTheme.colorScheme.error,
            )
            Spacer(modifier = Modifier.height(4.dp))
            Text(
              text = "Heart Rate Monitor",
              style = MaterialTheme.typography.labelMedium,
              fontWeight = FontWeight.Bold,
              textAlign = TextAlign.Center,
            )
            Text(
              text = "Tracks heart rate and HRV in real time",
              style = MaterialTheme.typography.bodySmall,
              textAlign = TextAlign.Center,
              color = MaterialTheme.colorScheme.onSurfaceVariant,
            )
          }
        }
        Card(
          modifier = Modifier.weight(1f),
          colors =
            CardDefaults.cardColors(
              containerColor = MaterialTheme.colorScheme.surfaceVariant,
            ),
        ) {
          Column(
            modifier = Modifier.padding(12.dp),
            horizontalAlignment = Alignment.CenterHorizontally,
          ) {
            Icon(
              imageVector = Icons.Default.PlayArrow,
              contentDescription = null,
              tint = MaterialTheme.colorScheme.primary,
            )
            Spacer(modifier = Modifier.height(4.dp))
            Text(
              text = "Step Sensor",
              style = MaterialTheme.typography.labelMedium,
              fontWeight = FontWeight.Bold,
              textAlign = TextAlign.Center,
            )
            Text(
              text = "Tracks cadence and steps from a footpod",
              style = MaterialTheme.typography.bodySmall,
              textAlign = TextAlign.Center,
              color = MaterialTheme.colorScheme.onSurfaceVariant,
            )
          }
        }
      }
    }
  }
}

@Composable
private fun DiscoveredDeviceItem(
  device: DiscoveredDevice,
  onConnect: () -> Unit,
) {
  Card(
    modifier = Modifier.fillMaxWidth(),
  ) {
    Row(
      modifier =
        Modifier
          .fillMaxWidth()
          .padding(12.dp),
      verticalAlignment = Alignment.CenterVertically,
    ) {
      Icon(
        imageVector =
          when (device.sensorType) {
            SensorType.HEART_RATE -> Icons.Default.Favorite
            SensorType.RUNNING_SPEED_CADENCE -> Icons.Default.PlayArrow
            SensorType.TREADMILL -> Icons.Default.PlayArrow
          },
        contentDescription = null,
        tint =
          when (device.sensorType) {
            SensorType.HEART_RATE -> MaterialTheme.colorScheme.error
            SensorType.RUNNING_SPEED_CADENCE -> MaterialTheme.colorScheme.primary
            SensorType.TREADMILL -> MaterialTheme.colorScheme.primary
          },
      )

      Spacer(modifier = Modifier.width(12.dp))

      Column(modifier = Modifier.weight(1f)) {
        Text(
          text = device.name ?: "Unknown Device",
          style = MaterialTheme.typography.bodyLarge,
          fontWeight = FontWeight.Medium,
        )
        Text(
          text =
            when (device.sensorType) {
              SensorType.HEART_RATE -> "Heart Rate Monitor"
              SensorType.RUNNING_SPEED_CADENCE -> "Step Sensor"
              SensorType.TREADMILL -> "Treadmill"
            },
          style = MaterialTheme.typography.bodySmall,
          color = MaterialTheme.colorScheme.onSurfaceVariant,
        )
        Text(
          text = "Signal: ${device.rssi} dBm",
          style = MaterialTheme.typography.bodySmall,
          color = MaterialTheme.colorScheme.onSurfaceVariant,
        )
      }

      Button(onClick = onConnect) {
        Text("Connect")
      }
    }
  }
}

private const val CHART_DURATION_MS = 5 * 60 * 1000L

/**
 * Draws a line chart with HR (red) and HRV (green) data as a background.
 * The chart auto-scales vertically to fit the data with some padding.
 */
@Composable
private fun LiveDataChart(
  hrData: List<ChartDataPoint>,
  hrvData: List<ChartDataPoint>,
  modifier: Modifier = Modifier,
) {
  val hrColor = Color(0xFFE57373) // Light red
  val hrvColor = Color(0xFF81C784) // Light green

  Canvas(modifier = modifier) {
    val width = size.width
    val height = size.height
    val now = System.currentTimeMillis()
    val startTime = now - CHART_DURATION_MS

    fun drawDataLine(
      data: List<ChartDataPoint>,
      color: Color,
      minValue: Float,
      maxValue: Float,
    ) {
      if (data.size < 2) return

      val valueRange = maxValue - minValue
      if (valueRange <= 0) return

      val path = Path()
      var started = false

      data.forEachIndexed { index, point ->
        val x = ((point.timestamp - startTime).toFloat() / CHART_DURATION_MS) * width
        val normalizedY = (point.value - minValue) / valueRange
        val y = height - (normalizedY * height)

        if (!started) {
          path.moveTo(x, y)
          started = true
        } else {
          path.lineTo(x, y)
        }
      }

      drawPath(
        path = path,
        color = color,
        style = Stroke(width = 2f),
      )
    }

    if (hrData.isNotEmpty()) {
      val hrValues = hrData.map { it.value }
      val hrMin = hrValues.minOrNull() ?: 60f
      val hrMax = hrValues.maxOrNull() ?: 100f
      drawDataLine(hrData, hrColor, hrMin, hrMax)
    }

    if (hrvData.isNotEmpty()) {
      val hrvValues = hrvData.map { it.value }
      val hrvMin = hrvValues.minOrNull() ?: 20f
      val hrvMax = hrvValues.maxOrNull() ?: 80f
      drawDataLine(hrvData, hrvColor, hrvMin, hrvMax)
    }
  }
}

@Composable
private fun BatteryIndicator(level: Int) {
  val color =
    when {
      level <= 20 -> MaterialTheme.colorScheme.error
      level <= 50 -> MaterialTheme.colorScheme.tertiary
      else -> MaterialTheme.colorScheme.primary
    }

  Row(
    verticalAlignment = Alignment.CenterVertically,
    modifier = Modifier.padding(horizontal = 4.dp),
  ) {
    // Battery body
    Box(
      modifier =
        Modifier
          .size(width = 20.dp, height = 10.dp)
          .border(1.dp, color, shape = MaterialTheme.shapes.extraSmall)
          .padding(1.dp),
    ) {
      // Battery fill level
      Box(
        modifier =
          Modifier
            .fillMaxHeight()
            .fillMaxWidth(level / 100f)
            .background(color, shape = MaterialTheme.shapes.extraSmall),
      )
    }
    // Battery tip
    Box(
      modifier =
        Modifier
          .size(width = 2.dp, height = 5.dp)
          .background(color, shape = MaterialTheme.shapes.extraSmall),
    )
    Spacer(modifier = Modifier.width(4.dp))
    Text(
      text = "$level%",
      style = MaterialTheme.typography.bodySmall,
      color = color,
    )
  }
}

@Composable
private fun ConnectionHealthIndicator(
  rssi: Int?,
  lastDataReceivedTime: Instant?,
) {
  val now = remember { mutableStateOf(Instant.now()) }

  // Update "now" every second to keep staleness indicator current
  LaunchedEffect(Unit) {
    while (true) {
      now.value = Instant.now()
      kotlinx.coroutines.delay(1000)
    }
  }

  val staleness =
    lastDataReceivedTime?.let {
      Duration.between(it, now.value).toMillis() / 1000.0
    }

  // RSSI signal strength interpretation:
  // > -50 dBm: Excellent
  // -50 to -70 dBm: Good
  // -70 to -80 dBm: Fair
  // < -80 dBm: Weak
  val signalStrength =
    rssi?.let {
      when {
        it > -50 -> "excellent"
        it > -70 -> "good"
        it > -80 -> "fair"
        else -> "weak"
      }
    }

  val signalColor =
    when (signalStrength) {
      "excellent" -> Color(0xFF4CAF50) // Green
      "good" -> Color(0xFF8BC34A) // Light green
      "fair" -> Color(0xFFFF9800) // Orange
      "weak" -> Color(0xFFF44336) // Red
      else -> Color.Gray
    }

  val stalenessColor =
    staleness?.let {
      when {
        it < 3 -> Color(0xFF4CAF50) // Green - fresh
        it < 10 -> Color(0xFFFF9800) // Orange - getting stale
        else -> Color(0xFFF44336) // Red - stale
      }
    } ?: Color.Gray

  Row(
    verticalAlignment = Alignment.CenterVertically,
    horizontalArrangement = Arrangement.Center,
    modifier = Modifier.padding(vertical = 4.dp),
  ) {
    Row(
      horizontalArrangement = Arrangement.spacedBy(1.dp),
      verticalAlignment = Alignment.Bottom,
      modifier = Modifier.height(14.dp),
    ) {
      val bars =
        when (signalStrength) {
          "excellent" -> 4
          "good" -> 3
          "fair" -> 2
          "weak" -> 1
          else -> 0
        }
      for (i in 1..4) {
        Box(
          modifier =
            Modifier
              .width(3.dp)
              .height((4 + i * 2).dp)
              .background(
                if (i <= bars) signalColor else signalColor.copy(alpha = 0.3f),
                shape = MaterialTheme.shapes.extraSmall,
              ),
        )
      }
    }

    Spacer(modifier = Modifier.width(4.dp))

    Text(
      text = rssi?.let { "${it}dBm" } ?: "--",
      style = MaterialTheme.typography.labelSmall,
      color = signalColor,
    )

    Spacer(modifier = Modifier.width(8.dp))

    val stalenessText =
      staleness?.let {
        when {
          it < 1 -> "now"
          it < 60 -> "${it.toInt()}s ago"
          else -> "${(it / 60).toInt()}m ago"
        }
      } ?: "no data"

    Text(
      text = stalenessText,
      style = MaterialTheme.typography.labelSmall,
      color = stalenessColor,
    )
  }
}
