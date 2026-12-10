package net.aurboda.phonesensors

import android.content.Context
import android.content.pm.PackageManager
import android.hardware.Sensor
import android.hardware.SensorEvent
import android.hardware.SensorEventListener
import android.hardware.SensorManager
import kotlinx.coroutines.CompletableDeferred
import kotlinx.coroutines.withTimeoutOrNull
import java.util.concurrent.ConcurrentHashMap

fun availablePhoneSensors(sensorManager: SensorManager): Set<PhoneSensorKind> =
  PhoneSensorKind.entries.filter { kind -> kind.sensorType?.let { sensorManager.getDefaultSensor(it) } != null }.toSet()

fun availablePhoneSensorKinds(context: Context): Set<PhoneSensorKind> {
  val sensors = availablePhoneSensors(context.getSystemService(Context.SENSOR_SERVICE) as SensorManager)
  val hasMicrophone = context.packageManager.hasSystemFeature(PackageManager.FEATURE_MICROPHONE)
  return if (hasMicrophone) sensors + PhoneSensorKind.Sound else sensors
}

suspend fun samplePhoneSensors(
  sensorManager: SensorManager,
  kinds: Collection<PhoneSensorKind>,
  timeoutMs: Long = 3000,
): Map<PhoneSensorKind, Float> {
  val sensors = kinds.mapNotNull { kind -> kind.sensorType?.let { sensorManager.getDefaultSensor(it) }?.let { kind to it } }
  if (sensors.isEmpty()) return emptyMap()
  val kindByType = sensors.associate { (kind, sensor) -> sensor.type to kind }
  val latest = ConcurrentHashMap<PhoneSensorKind, Float>()
  val allReported = CompletableDeferred<Unit>()
  val listener =
    object : SensorEventListener {
      override fun onSensorChanged(event: SensorEvent) {
        val kind = kindByType[event.sensor.type] ?: return
        val value = event.values.firstOrNull() ?: return
        latest[kind] = value
        if (latest.size >= sensors.size) allReported.complete(Unit)
      }

      override fun onAccuracyChanged(
        sensor: Sensor,
        accuracy: Int,
      ) = Unit
    }
  try {
    sensors.forEach { (_, sensor) ->
      sensorManager.registerListener(listener, sensor, SensorManager.SENSOR_DELAY_NORMAL)
    }
    withTimeoutOrNull(timeoutMs) { allReported.await() }
  } finally {
    sensorManager.unregisterListener(listener)
  }
  return HashMap(latest)
}
