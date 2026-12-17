package net.aurboda.ble

import android.Manifest
import android.annotation.SuppressLint
import android.bluetooth.BluetoothManager
import android.bluetooth.le.BluetoothLeScanner
import android.bluetooth.le.ScanCallback
import android.bluetooth.le.ScanFilter
import android.bluetooth.le.ScanResult
import android.bluetooth.le.ScanSettings
import android.content.Context
import android.content.pm.PackageManager
import android.os.ParcelUuid
import android.util.Log
import androidx.core.content.ContextCompat
import kotlinx.coroutines.channels.awaitClose
import kotlinx.coroutines.flow.Flow
import kotlinx.coroutines.flow.callbackFlow
import java.util.UUID

private const val TAG = "BleScanner"

// Standard Bluetooth GATT Service UUIDs
val HEART_RATE_SERVICE_UUID: UUID = UUID.fromString("0000180d-0000-1000-8000-00805f9b34fb")
val RUNNING_SPEED_CADENCE_SERVICE_UUID: UUID = UUID.fromString("00001814-0000-1000-8000-00805f9b34fb")
val BATTERY_SERVICE_UUID: UUID = UUID.fromString("0000180f-0000-1000-8000-00805f9b34fb")
val FITNESS_MACHINE_SERVICE_UUID: UUID = UUID.fromString("00001826-0000-1000-8000-00805f9b34fb")

// Standard Bluetooth GATT Characteristic UUIDs
val HEART_RATE_MEASUREMENT_UUID: UUID = UUID.fromString("00002a37-0000-1000-8000-00805f9b34fb")
val RSC_MEASUREMENT_UUID: UUID = UUID.fromString("00002a53-0000-1000-8000-00805f9b34fb")
val BATTERY_LEVEL_UUID: UUID = UUID.fromString("00002a19-0000-1000-8000-00805f9b34fb")
val TREADMILL_DATA_UUID: UUID = UUID.fromString("00002acd-0000-1000-8000-00805f9b34fb")

// Client Characteristic Configuration Descriptor UUID (for enabling notifications)
val CLIENT_CHARACTERISTIC_CONFIG_UUID: UUID = UUID.fromString("00002902-0000-1000-8000-00805f9b34fb")

sealed class BleScanState {
    data object Idle : BleScanState()
    data object Scanning : BleScanState()
    data class DeviceFound(val device: DiscoveredDevice) : BleScanState()
    data class Error(val message: String) : BleScanState()
    data object ScanComplete : BleScanState()
}

fun hasBlePermissions(context: Context): Boolean {
    return ContextCompat.checkSelfPermission(context, Manifest.permission.BLUETOOTH_SCAN) == PackageManager.PERMISSION_GRANTED &&
           ContextCompat.checkSelfPermission(context, Manifest.permission.BLUETOOTH_CONNECT) == PackageManager.PERMISSION_GRANTED &&
           ContextCompat.checkSelfPermission(context, Manifest.permission.ACCESS_FINE_LOCATION) == PackageManager.PERMISSION_GRANTED
}

fun isBleSupported(context: Context): Boolean {
    val bluetoothManager = context.getSystemService(Context.BLUETOOTH_SERVICE) as? BluetoothManager
    return bluetoothManager?.adapter != null
}

fun isBleEnabled(context: Context): Boolean {
    val bluetoothManager = context.getSystemService(Context.BLUETOOTH_SERVICE) as? BluetoothManager
    return bluetoothManager?.adapter?.isEnabled == true
}

// Known FTMS treadmill name patterns (case-insensitive)
internal val TREADMILL_NAME_PATTERNS = listOf(
    "star trac", "startrac", "ftms"
)

// Known heart rate monitor name patterns (case-insensitive)
internal val HR_MONITOR_NAME_PATTERNS = listOf(
    "polar", "h10", "h9", "h7", "oh1", "verity",  // Polar
    "wahoo", "tickr",                              // Wahoo
    "garmin", "hrm",                               // Garmin
    "coospo", "csc",                               // Coospo
    "magene",                                      // Magene
    "heart rate", "hr sensor"                      // Generic
)

// Known step sensor / footpod name patterns (case-insensitive)
internal val STEP_SENSOR_NAME_PATTERNS = listOf(
    "stryd", "runpod", "zwift", "footpod",
    "milestone", "runn", "speed", "cadence"
)

internal fun detectSensorTypeFromName(name: String?): SensorType? {
    if (name == null) return null
    val lowerName = name.lowercase()

    return when {
        TREADMILL_NAME_PATTERNS.any { lowerName.contains(it) } -> SensorType.TREADMILL
        HR_MONITOR_NAME_PATTERNS.any { lowerName.contains(it) } -> SensorType.HEART_RATE
        STEP_SENSOR_NAME_PATTERNS.any { lowerName.contains(it) } -> SensorType.RUNNING_SPEED_CADENCE
        else -> null
    }
}

/** A fitness machine that advertises itself as something other than a treadmill is not offered as one. */
internal fun detectSensorType(
    serviceUuids: List<UUID>,
    fitnessMachineData: ByteArray?,
    name: String?,
): SensorType? {
    val ftms = FITNESS_MACHINE_SERVICE_UUID in serviceUuids
    val treadmill = ftms && isTreadmillAdvertisement(fitnessMachineData)
    val otherMachine = ftms && !treadmill
    return when {
        treadmill -> SensorType.TREADMILL
        HEART_RATE_SERVICE_UUID in serviceUuids -> SensorType.HEART_RATE
        RUNNING_SPEED_CADENCE_SERVICE_UUID in serviceUuids -> SensorType.RUNNING_SPEED_CADENCE
        else -> detectSensorTypeFromName(name)?.takeUnless { otherMachine && it == SensorType.TREADMILL }
    }
}

@SuppressLint("MissingPermission")
fun scanForSensors(context: Context, scanDurationMs: Long = 10000): Flow<BleScanState> = callbackFlow {
    val bluetoothManager = context.getSystemService(Context.BLUETOOTH_SERVICE) as? BluetoothManager
    val bluetoothAdapter = bluetoothManager?.adapter
    val scanner: BluetoothLeScanner? = bluetoothAdapter?.bluetoothLeScanner

    if (scanner == null) {
        trySend(BleScanState.Error("Bluetooth not available"))
        close()
        return@callbackFlow
    }

    if (!hasBlePermissions(context)) {
        trySend(BleScanState.Error("Bluetooth permissions not granted"))
        close()
        return@callbackFlow
    }

    if (!isBleEnabled(context)) {
        trySend(BleScanState.Error("Bluetooth is not enabled"))
        close()
        return@callbackFlow
    }

    val discoveredAddresses = mutableSetOf<String>()

    val scanCallback = object : ScanCallback() {
        override fun onScanResult(callbackType: Int, result: ScanResult) {
            val device = result.device
            val address = device.address

            if (address in discoveredAddresses) return

            val serviceUuids =
                (result.scanRecord?.serviceUuids?.map { it.uuid } ?: emptyList()) +
                    (result.scanRecord?.serviceData?.keys?.map { it.uuid } ?: emptyList())
            val scanRecordName = result.scanRecord?.deviceName
            val deviceName = scanRecordName ?: device.name

            if (deviceName != null || serviceUuids.isNotEmpty()) {
                Log.d(TAG, "BLE device found: name='$deviceName' (scanRecord='$scanRecordName', device='${device.name}'), address=$address, services=$serviceUuids, rssi=${result.rssi}")
            }

            val fitnessMachineData = result.scanRecord?.getServiceData(ParcelUuid(FITNESS_MACHINE_SERVICE_UUID))
            val sensorType = detectSensorType(serviceUuids, fitnessMachineData, deviceName)
            if (sensorType == null && FITNESS_MACHINE_SERVICE_UUID in serviceUuids) {
                discoveredAddresses.add(address)
                Log.i(TAG, "Skipping ${fitnessMachineLabel(fitnessMachineData)} ${deviceName ?: "Unknown"} ($address): only treadmills are supported")
            }

            if (sensorType != null) {
                discoveredAddresses.add(address)
                val discovered = DiscoveredDevice(
                    address = address,
                    name = deviceName,
                    rssi = result.rssi,
                    sensorType = sensorType
                )
                Log.i(TAG, "Matched $sensorType device: ${deviceName ?: "Unknown"} ($address)")
                trySend(BleScanState.DeviceFound(discovered))
            }
        }

        override fun onScanFailed(errorCode: Int) {
            val errorMessage = when (errorCode) {
                SCAN_FAILED_ALREADY_STARTED -> "Scan already started"
                SCAN_FAILED_APPLICATION_REGISTRATION_FAILED -> "App registration failed"
                SCAN_FAILED_FEATURE_UNSUPPORTED -> "BLE scan not supported"
                SCAN_FAILED_INTERNAL_ERROR -> "Internal error"
                else -> "Unknown error: $errorCode"
            }
            Log.e(TAG, "Scan failed: $errorMessage")
            trySend(BleScanState.Error(errorMessage))
        }
    }

    // Scan without filters to catch devices that don't advertise service UUIDs
    // We'll filter by name patterns and service UUIDs in onScanResult
    val settings = ScanSettings.Builder()
        .setScanMode(ScanSettings.SCAN_MODE_LOW_LATENCY)
        .build()

    Log.d(TAG, "Starting BLE scan for treadmill, HR and RSC sensors")
    trySend(BleScanState.Scanning)

    try {
        scanner.startScan(null, settings, scanCallback)
    } catch (e: SecurityException) {
        Log.e(TAG, "Security exception starting scan", e)
        trySend(BleScanState.Error("Permission denied"))
        close()
        return@callbackFlow
    }

    val handler = android.os.Handler(android.os.Looper.getMainLooper())
    val stopRunnable = Runnable {
        try {
            scanner.stopScan(scanCallback)
            Log.d(TAG, "Scan stopped after timeout")
        } catch (e: SecurityException) {
            Log.e(TAG, "Security exception stopping scan", e)
        }
        trySend(BleScanState.ScanComplete)
        close()
    }
    handler.postDelayed(stopRunnable, scanDurationMs)

    awaitClose {
        handler.removeCallbacks(stopRunnable)
        try {
            scanner.stopScan(scanCallback)
            Log.d(TAG, "Scan stopped (flow closed)")
        } catch (e: SecurityException) {
            Log.e(TAG, "Security exception stopping scan on close", e)
        }
    }
}
