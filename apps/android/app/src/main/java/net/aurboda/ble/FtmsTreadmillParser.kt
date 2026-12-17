package net.aurboda.ble

import net.aurboda.phonesensors.PhoneSensorReading
import java.time.Duration
import java.time.Instant
import java.time.temporal.ChronoUnit
import java.util.Locale
import kotlin.math.max
import kotlin.math.roundToInt

data class TreadmillReading(
  val timestamp: Instant,
  val speedKmh: Float? = null,
  val averageSpeedKmh: Float? = null,
  val totalDistanceMeters: Int? = null,
  val inclinationPercent: Float? = null,
  val positiveElevationGainMeters: Float? = null,
  val heartRate: Int? = null,
  val elapsedTimeSeconds: Int? = null,
  val totalEnergyKcal: Int? = null,
  val climbMeters: Double? = null,
)

private const val INCLINATION_NOT_AVAILABLE = 0x7FFF
private const val TOTAL_ENERGY_NOT_AVAILABLE = 0xFFFF
private const val MIN_PACE_SPEED_KMH = 0.5f
private const val MAX_CLIMB_STEP_SECONDS = 5.0
private const val MACHINE_GAIN_TRUST_METERS = 5.0

const val FTMS_SOURCE = "ftms"

/**
 * Parses the FTMS Treadmill Data characteristic (0x2ACD). Bit 0 of the flags is inverted
 * ("More Data"): Instantaneous Speed is present when it is 0. Fields are read in spec order and
 * parsing stops at the first one that does not fit, so a truncated packet never throws.
 */
fun parseTreadmillData(
  data: ByteArray,
  timestamp: Instant = Instant.now(),
): TreadmillReading? {
  if (data.size < 2) return null
  val flags = uint16(data, 0)
  fun has(bit: Int) = (flags and (1 shl bit)) != 0

  var offset = 2
  var truncated = false

  fun nextField(
    present: Boolean,
    size: Int,
  ): Int? {
    if (!present || truncated) return null
    if (offset + size > data.size) {
      truncated = true
      return null
    }
    return offset.also { offset += size }
  }

  val speedAt = nextField(!has(0), 2)
  val averageSpeedAt = nextField(has(1), 2)
  val distanceAt = nextField(has(2), 3)
  val inclinationAt = nextField(has(3), 2)
  nextField(has(3), 2) // ramp angle setting
  val positiveElevationAt = nextField(has(4), 2)
  nextField(has(4), 2) // negative elevation gain
  nextField(has(5), 1) // instantaneous pace
  nextField(has(6), 1) // average pace
  val totalEnergyAt = nextField(has(7), 2)
  nextField(has(7), 2) // energy per hour
  nextField(has(7), 1) // energy per minute
  val heartRateAt = nextField(has(8), 1)
  nextField(has(9), 1) // metabolic equivalent
  val elapsedTimeAt = nextField(has(10), 2)

  return TreadmillReading(
    timestamp = timestamp,
    speedKmh = speedAt?.let { uint16(data, it) / 100f },
    averageSpeedKmh = averageSpeedAt?.let { uint16(data, it) / 100f },
    totalDistanceMeters = distanceAt?.let { uint24(data, it) },
    inclinationPercent =
      inclinationAt
        ?.let { sint16(data, it) }
        ?.takeIf { it != INCLINATION_NOT_AVAILABLE }
        ?.let { it / 10f },
    positiveElevationGainMeters = positiveElevationAt?.let { uint16(data, it) / 10f },
    heartRate = heartRateAt?.let { data[it].toInt() and 0xFF },
    elapsedTimeSeconds = elapsedTimeAt?.let { uint16(data, it) },
    totalEnergyKcal = totalEnergyAt?.let { uint16(data, it) }?.takeIf { it != TOTAL_ENERGY_NOT_AVAILABLE },
  )
}

/** A treadmill may split one reading over several notifications, so absent fields keep their last value. */
fun TreadmillReading.mergedOnto(previous: TreadmillReading?): TreadmillReading =
  if (previous == null) {
    this
  } else {
    TreadmillReading(
      timestamp = timestamp,
      speedKmh = speedKmh ?: previous.speedKmh,
      averageSpeedKmh = averageSpeedKmh ?: previous.averageSpeedKmh,
      totalDistanceMeters = totalDistanceMeters ?: previous.totalDistanceMeters,
      inclinationPercent = inclinationPercent ?: previous.inclinationPercent,
      positiveElevationGainMeters = positiveElevationGainMeters ?: previous.positiveElevationGainMeters,
      heartRate = heartRate ?: previous.heartRate,
      elapsedTimeSeconds = elapsedTimeSeconds ?: previous.elapsedTimeSeconds,
      totalEnergyKcal = totalEnergyKcal ?: previous.totalEnergyKcal,
      climbMeters = climbMeters ?: previous.climbMeters,
    )
  }

/**
 * Cumulative climb in metres since the treadmill connected, fed one parsed packet at a time.
 * The climb is integrated from Total Distance × incline, or from speed over time × incline when the
 * machine sends no distance; sticking to distance once seen keeps a machine that sends distance and
 * speed in separate packets from counting the same metres twice. The machine's own Positive
 * Elevation Gain wins once seen, unless it stays at zero while the integrated climb passes
 * [MACHINE_GAIN_TRUST_METERS]: some consoles send the field without filling it in. The climb never
 * goes down, so a switch between the two cannot show up as a descent.
 */
data class ClimbState(
  val climbMeters: Double = 0.0,
  val integratedMeters: Double = 0.0,
  val machineGainMeters: Double = 0.0,
  val firstMachineGainMeters: Float? = null,
  val lastDistanceMeters: Int? = null,
  val lastSpeedTime: Instant? = null,
  val inclinationPercent: Float? = null,
)

fun ClimbState.next(packet: TreadmillReading): ClimbState {
  val incline = packet.inclinationPercent ?: inclinationPercent
  val grade = max(incline ?: 0f, 0f) / 100.0

  val reportedGain = packet.positiveElevationGainMeters
  val firstGain = firstMachineGainMeters ?: reportedGain
  val machine =
    if (reportedGain != null && firstGain != null) {
      max(machineGainMeters, (reportedGain - firstGain).toDouble())
    } else {
      machineGainMeters
    }

  val distance = packet.totalDistanceMeters
  val speedKmh = packet.speedKmh
  var integrated = integratedMeters
  var lastDistance = lastDistanceMeters
  var lastSpeed = lastSpeedTime
  if (distance != null) {
    integrated += (lastDistance?.let { (distance - it).coerceAtLeast(0) } ?: 0) * grade
    lastDistance = distance
  } else if (lastDistance == null && speedKmh != null) {
    val seconds =
      lastSpeed
        ?.let { Duration.between(it, packet.timestamp).toMillis() / 1000.0 }
        ?.coerceIn(0.0, MAX_CLIMB_STEP_SECONDS)
        ?: 0.0
    integrated += kmhToMetersPerSecond(speedKmh) * seconds * grade
    lastSpeed = packet.timestamp
  }

  val trustMachine = firstGain != null && (machine > 0.0 || integrated < MACHINE_GAIN_TRUST_METERS)
  return ClimbState(
    climbMeters = max(climbMeters, if (trustMachine) machine else integrated),
    integratedMeters = integrated,
    machineGainMeters = machine,
    firstMachineGainMeters = firstGain,
    lastDistanceMeters = lastDistance,
    lastSpeedTime = lastSpeed,
    inclinationPercent = incline,
  )
}

/** The climb kept from a treadmill that dropped while auto-reconnect was on, for the reconnect to the same one. */
data class CarriedClimb(
  val address: String,
  val state: ClimbState,
)

fun climbOnConnect(
  carried: CarriedClimb?,
  address: String,
): ClimbState = carried?.takeIf { it.address == address }?.state ?: ClimbState()

fun climbToCarry(
  address: String,
  state: ClimbState,
  willReconnect: Boolean,
): CarriedClimb? = if (willReconnect) CarriedClimb(address, state) else null

const val TREADMILL_LABEL = "Treadmill"

private val FITNESS_MACHINE_TYPE_LABELS =
  listOf(
    TREADMILL_LABEL,
    "Cross trainer",
    "Step climber",
    "Stair climber",
    "Rower",
    "Indoor bike",
  )

/**
 * Names the machine from the FTMS advertisement's Service Data: a flags byte, then the Fitness
 * Machine Type bitfield (little-endian, bit 0 treadmill). The treadmill bit wins when several are
 * set, and missing or empty data reads as a treadmill, since that is what a bare FTMS service was
 * taken for before the data was read.
 */
fun fitnessMachineLabel(serviceData: ByteArray?): String {
  if (serviceData == null || serviceData.size < 2) return TREADMILL_LABEL
  val types = serviceData[1].toInt() and 0xFF
  return FITNESS_MACHINE_TYPE_LABELS.indices
    .firstOrNull { (types and (1 shl it)) != 0 }
    ?.let { FITNESS_MACHINE_TYPE_LABELS[it] }
    ?: TREADMILL_LABEL
}

fun isTreadmillAdvertisement(serviceData: ByteArray?): Boolean = fitnessMachineLabel(serviceData) == TREADMILL_LABEL

/** Every moving sample is kept, and the first zero after one marks the stop; an idle belt's zeros are dropped. */
fun shouldRecordSpeed(
  previousRecordedKmh: Float?,
  currentKmh: Float,
): Boolean = currentKmh > 0f || (previousRecordedKmh != null && previousRecordedKmh > 0f)

/** Each recorded sample becomes a `speed` (m/s) and an `elevation` (cumulative climb, m) metric at the same time. */
fun treadmillMetricReadings(samples: List<SpeedSample>): List<PhoneSensorReading> =
  samples.flatMap { sample ->
    val time = sample.timestamp.truncatedTo(ChronoUnit.MILLIS).toString()
    listOf(
      PhoneSensorReading(metric = "speed", value = kmhToMetersPerSecond(sample.kmh), time = time),
      PhoneSensorReading(metric = "elevation", value = sample.climbMeters, time = time),
    )
  }

fun kmhToMetersPerSecond(kmh: Float): Double = kmh.toDouble() / 3.6

fun paceMinPerKm(speedKmh: Float?): String? {
  if (speedKmh == null || speedKmh <= MIN_PACE_SPEED_KMH) return null
  val totalSeconds = (3600f / speedKmh).roundToInt()
  return String.format(Locale.ROOT, "%d:%02d", totalSeconds / 60, totalSeconds % 60)
}

private fun uint16(
  data: ByteArray,
  at: Int,
): Int = (data[at].toInt() and 0xFF) or ((data[at + 1].toInt() and 0xFF) shl 8)

private fun sint16(
  data: ByteArray,
  at: Int,
): Int = uint16(data, at).toShort().toInt()

private fun uint24(
  data: ByteArray,
  at: Int,
): Int = uint16(data, at) or ((data[at + 2].toInt() and 0xFF) shl 16)
