package net.aurboda.phonesensors

import android.hardware.Sensor
import kotlinx.serialization.Serializable
import java.math.BigDecimal
import java.math.RoundingMode
import java.time.Duration
import java.time.Instant
import java.time.temporal.ChronoUnit
import kotlin.math.log10
import kotlin.math.max
import kotlin.math.round
import kotlin.math.sqrt

enum class PhoneSensorKind(
  val metric: String,
  val sensorType: Int?,
  val label: String,
  val unit: String,
) {
  Light("ambient_light", Sensor.TYPE_LIGHT, "Light", "lx"),
  Pressure("ambient_pressure", Sensor.TYPE_PRESSURE, "Air pressure", "hPa"),
  Temperature("ambient_temperature", Sensor.TYPE_AMBIENT_TEMPERATURE, "Temperature", "°C"),
  Humidity("ambient_humidity", Sensor.TYPE_RELATIVE_HUMIDITY, "Humidity", "%"),
  Sound("ambient_sound_level", null, "Sound level", "dB"),
}

val PHONE_SENSOR_INTERVALS = listOf(5, 15, 30, 60)
const val DEFAULT_PHONE_SENSOR_INTERVAL = 15
const val PHONE_SENSOR_SOURCE = "phone_sensors"
const val PHONE_SENSOR_QUEUE_CAP = 5000
val PHONE_SOUND_SECONDS = listOf(2, 5, 10)
const val DEFAULT_PHONE_SOUND_SECONDS = 5

/** The Android CDD's reference for the voice-recognition source: a 90 dB SPL 1 kHz tone gives this RMS. */
private const val SOUND_REFERENCE_RMS = 2500.0
private const val SOUND_REFERENCE_DB = 90.0

@Serializable
data class PhoneSensorSettings(
  val enabled: Boolean = false,
  val kinds: Set<String> = emptySet(),
  val interval_minutes: Int = DEFAULT_PHONE_SENSOR_INTERVAL,
  val sound_seconds: Int = DEFAULT_PHONE_SOUND_SECONDS,
)

@Serializable
data class PhoneSensorReading(
  val metric: String,
  val value: Double,
  val time: String,
)

fun intervalMinutesOf(settings: PhoneSensorSettings): Int =
  if (settings.interval_minutes in PHONE_SENSOR_INTERVALS) settings.interval_minutes else DEFAULT_PHONE_SENSOR_INTERVAL

fun soundSecondsOf(settings: PhoneSensorSettings): Int =
  if (settings.sound_seconds in PHONE_SOUND_SECONDS) settings.sound_seconds else DEFAULT_PHONE_SOUND_SECONDS

fun soundSecondsLabel(seconds: Int): String = "$seconds s"

fun soundLevelDb(
  sumOfSquares: Double,
  sampleCount: Long,
): Double? {
  // All-zero capture is a muted or busy microphone, not a quiet room: a live one never reads exactly zero for seconds.
  if (sampleCount <= 0 || sumOfSquares <= 0.0) return null
  val rms = max(sqrt(sumOfSquares / sampleCount), 1.0)
  return SOUND_REFERENCE_DB + 20 * log10(rms / SOUND_REFERENCE_RMS)
}

fun enabledKinds(
  settings: PhoneSensorSettings,
  available: Set<PhoneSensorKind>,
): List<PhoneSensorKind> = PhoneSensorKind.entries.filter { it.name in settings.kinds && it in available }

fun isRecording(
  settings: PhoneSensorSettings,
  available: Set<PhoneSensorKind>,
): Boolean = settings.enabled && enabledKinds(settings, available).isNotEmpty()

fun plausibleReading(
  kind: PhoneSensorKind,
  value: Float,
): Boolean {
  if (!value.isFinite()) return false
  val range =
    when (kind) {
      PhoneSensorKind.Light -> 0f..200_000f
      PhoneSensorKind.Pressure -> 300f..1100f
      PhoneSensorKind.Temperature -> -40f..85f
      PhoneSensorKind.Humidity -> 0f..100f
      PhoneSensorKind.Sound -> 0f..140f
    }
  return value in range
}

fun phoneSensorTime(at: Instant): String = at.truncatedTo(ChronoUnit.SECONDS).toString()

fun readingsOf(
  sampled: Map<PhoneSensorKind, Float>,
  at: Instant,
): List<PhoneSensorReading> {
  val time = phoneSensorTime(at)
  return PhoneSensorKind.entries.mapNotNull { kind ->
    val value = sampled[kind] ?: return@mapNotNull null
    if (!plausibleReading(kind, value)) return@mapNotNull null
    PhoneSensorReading(metric = kind.metric, value = round(value.toDouble() * 100) / 100, time = time)
  }
}

fun appendCapped(
  queue: List<PhoneSensorReading>,
  new: List<PhoneSensorReading>,
  cap: Int = PHONE_SENSOR_QUEUE_CAP,
): List<PhoneSensorReading> = (queue + new).takeLast(cap)

fun recordingSummary(
  kinds: List<PhoneSensorKind>,
  intervalMinutes: Int,
): String {
  val names = kinds.mapIndexed { i, kind -> if (i == 0) kind.label else kind.label.lowercase() }
  val what =
    when (names.size) {
      0 -> return "No sensors selected"
      1 -> names[0]
      else -> names.dropLast(1).joinToString(", ") + " and " + names.last()
    }
  val every = if (intervalMinutes == 60) "every hour" else "every $intervalMinutes minutes"
  return "$what, $every"
}

fun intervalLabel(minutes: Int): String = if (minutes == 60) "1 h" else "$minutes min"

fun readingAgeLabel(
  time: Instant,
  now: Instant,
): String {
  val minutes = Duration.between(time, now).toMinutes()
  return when {
    minutes < 1 -> "just now"
    minutes < 60 -> "$minutes min ago"
    minutes < 24 * 60 -> "${minutes / 60} h ago"
    else -> "${minutes / (24 * 60)} d ago"
  }
}

fun readingValueLabel(
  kind: PhoneSensorKind,
  value: Double,
): String {
  val number = BigDecimal.valueOf(value).setScale(2, RoundingMode.HALF_UP).stripTrailingZeros().toPlainString()
  return "$number ${kind.unit}"
}

fun latestReadingLabel(
  kind: PhoneSensorKind,
  reading: PhoneSensorReading,
  now: Instant,
): String {
  val at = runCatching { Instant.parse(reading.time) }.getOrNull() ?: return readingValueLabel(kind, reading.value)
  return "${readingValueLabel(kind, reading.value)}, ${readingAgeLabel(at, now)}"
}
