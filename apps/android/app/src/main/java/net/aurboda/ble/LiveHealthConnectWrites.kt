package net.aurboda.ble

import android.util.Log
import androidx.health.connect.client.permission.HealthPermission
import androidx.health.connect.client.records.HeartRateRecord
import androidx.health.connect.client.records.HeartRateVariabilityRmssdRecord
import androidx.health.connect.client.records.Record
import androidx.health.connect.client.records.StepsRecord
import androidx.health.connect.client.records.metadata.Device
import androidx.health.connect.client.records.metadata.Metadata
import kotlinx.coroutines.CancellationException
import net.aurboda.isRateLimited
import java.time.Duration
import java.time.Instant
import java.time.ZoneId
import java.time.temporal.ChronoUnit
import kotlin.reflect.KClass

private const val TAG = "LiveHealthConnectWrites"

/** One write covers at most this much of a backlog, so a long one drains an hour per minute. */
private val LIVE_WRITE_MAX_SPAN: Duration = Duration.ofMinutes(60)

/** Older buffered readings are dropped: they are on the Aurboda server, only their Health Connect copy is lost. */
val LIVE_BUFFER_MAX_AGE: Duration = Duration.ofHours(6)

data class HrvReading(
  val time: Instant,
  val rmssd: Double,
)

/** Live readings the backend has, waiting for the once-a-minute Health Connect write. */
data class LiveHealthConnectBuffer(
  val heartRate: List<HeartRateSample> = emptyList(),
  val hrv: List<HrvReading> = emptyList(),
  val steps: List<MinuteStepBucket> = emptyList(),
)

fun LiveHealthConnectBuffer.isEmpty(): Boolean = heartRate.isEmpty() && hrv.isEmpty() && steps.isEmpty()

fun LiveHealthConnectBuffer.size(): Int = heartRate.size + hrv.size + steps.size

fun LiveHealthConnectBuffer.summary(): String = "${heartRate.size} HR samples, ${hrv.size} HRV, ${steps.size} step minutes"

operator fun LiveHealthConnectBuffer.plus(other: LiveHealthConnectBuffer): LiveHealthConnectBuffer =
  LiveHealthConnectBuffer(
    heartRate = heartRate + other.heartRate,
    hrv = hrv + other.hrv,
    steps = steps + other.steps,
  )

fun LiveHealthConnectBuffer.oldest(): Instant? =
  (heartRate.map { it.timestamp } + hrv.map { it.time } + steps.map { it.minuteStart }).minOrNull()

fun LiveHealthConnectBuffer.dropBefore(cutoff: Instant): LiveHealthConnectBuffer = splitAt(cutoff).second

/** (before [cutoff], at or after it); a step bucket goes by its minute's start. */
fun LiveHealthConnectBuffer.splitAt(cutoff: Instant): Pair<LiveHealthConnectBuffer, LiveHealthConnectBuffer> {
  val (heartRateBefore, heartRateAfter) = heartRate.partition { it.timestamp < cutoff }
  val (hrvBefore, hrvAfter) = hrv.partition { it.time < cutoff }
  val (stepsBefore, stepsAfter) = steps.partition { it.minuteStart < cutoff }
  return LiveHealthConnectBuffer(heartRateBefore, hrvBefore, stepsBefore) to
    LiveHealthConnectBuffer(heartRateAfter, hrvAfter, stepsAfter)
}

/**
 * The end of the next write: the start of [now]'s clock minute, and at most [LIVE_WRITE_MAX_SPAN]
 * past the oldest buffered minute.
 */
fun nextWriteCutoff(
  buffer: LiveHealthConnectBuffer,
  now: Instant,
): Instant {
  val currentMinute = now.truncatedTo(ChronoUnit.MINUTES)
  val oldest = buffer.oldest() ?: return currentMinute
  return minOf(currentMinute, oldest.truncatedTo(ChronoUnit.MINUTES).plus(LIVE_WRITE_MAX_SPAN))
}

/**
 * One heart-rate record and one HRV record (the latest reading) per clock minute, and one steps
 * record per step minute. A type without write permission is left out, since it would fail the whole
 * call, and so is a value Health Connect refuses to construct.
 */
fun liveHealthConnectRecords(
  batch: LiveHealthConnectBuffer,
  grantedPermissions: Set<String>,
  zone: ZoneId,
): List<Record> {
  val heartRate: List<Record> =
    if (batch.heartRate.isNotEmpty() && canWrite(HeartRateRecord::class, grantedPermissions)) {
      heartRateRecords(batch.heartRate, zone)
    } else {
      emptyList()
    }
  val hrv: List<Record> =
    if (batch.hrv.isNotEmpty() && canWrite(HeartRateVariabilityRmssdRecord::class, grantedPermissions)) {
      hrvRecords(batch.hrv, zone)
    } else {
      emptyList()
    }
  val steps: List<Record> =
    if (batch.steps.isNotEmpty() && canWrite(StepsRecord::class, grantedPermissions)) {
      stepsRecords(batch.steps, zone)
    } else {
      emptyList()
    }
  return heartRate + hrv + steps
}

sealed class LiveWriteOutcome {
  data object Written : LiveWriteOutcome()

  data object RateLimited : LiveWriteOutcome()

  data class Failed(
    val error: Exception,
  ) : LiveWriteOutcome()
}

suspend fun writeLiveRecords(
  records: List<Record>,
  insert: suspend (List<Record>) -> Unit,
): LiveWriteOutcome =
  try {
    insert(records)
    LiveWriteOutcome.Written
  } catch (e: CancellationException) {
    throw e
  } catch (e: Exception) {
    if (isRateLimited(e)) LiveWriteOutcome.RateLimited else LiveWriteOutcome.Failed(e)
  }

private fun canWrite(
  type: KClass<out Record>,
  grantedPermissions: Set<String>,
): Boolean {
  val granted = HealthPermission.getWritePermission(type) in grantedPermissions
  if (!granted) {
    Log.w(TAG, "No Health Connect write permission for ${type.simpleName}, dropping its live readings")
  }
  return granted
}

private fun chestStrap(): Metadata = Metadata.autoRecorded(device = Device(type = Device.TYPE_CHEST_STRAP))

private fun heartRateRecords(
  samples: List<HeartRateSample>,
  zone: ZoneId,
): List<Record> =
  samples
    .sortedBy { it.timestamp }
    .groupBy { it.timestamp.truncatedTo(ChronoUnit.MINUTES) }
    .values
    .mapNotNull { minute -> heartRateRecord(minute, zone) }

private fun heartRateRecord(
  sortedSamples: List<HeartRateSample>,
  zone: ZoneId,
): HeartRateRecord? {
  val samples =
    sortedSamples.mapNotNull { sample ->
      runCatching { HeartRateRecord.Sample(time = sample.timestamp, beatsPerMinute = sample.bpm.toLong()) }
        .onFailure { Log.w(TAG, "Skipping heart rate sample of ${sample.bpm} bpm at ${sample.timestamp}", it) }
        .getOrNull()
    }
  if (samples.isEmpty()) return null
  val startTime = samples.first().time
  val endTime = samples.last().time.plusSeconds(1)
  return runCatching {
    HeartRateRecord(
      startTime = startTime,
      startZoneOffset = zone.rules.getOffset(startTime),
      endTime = endTime,
      endZoneOffset = zone.rules.getOffset(endTime),
      samples = samples,
      metadata = chestStrap(),
    )
  }.onFailure { Log.w(TAG, "Skipping the heart rate record at $startTime", it) }
    .getOrNull()
}

private fun hrvRecords(
  readings: List<HrvReading>,
  zone: ZoneId,
): List<Record> =
  readings
    .groupBy { it.time.truncatedTo(ChronoUnit.MINUTES) }
    .values
    .map { minute -> minute.maxBy { it.time } }
    .sortedBy { it.time }
    .mapNotNull { reading ->
      runCatching {
        HeartRateVariabilityRmssdRecord(
          time = reading.time,
          zoneOffset = zone.rules.getOffset(reading.time),
          heartRateVariabilityMillis = reading.rmssd,
          metadata = chestStrap(),
        )
      }.onFailure { Log.w(TAG, "Skipping the HRV reading of ${reading.rmssd} ms at ${reading.time}", it) }
        .getOrNull()
    }

/** Each bucket is one clock minute, 11:46:00.000 to 11:46:59.999. */
private fun stepsRecords(
  buckets: List<MinuteStepBucket>,
  zone: ZoneId,
): List<Record> =
  buckets
    .sortedBy { it.minuteStart }
    .mapNotNull { bucket ->
      val minuteEnd = bucket.minuteStart.plus(Duration.ofMinutes(1)).minusMillis(1)
      runCatching {
        StepsRecord(
          startTime = bucket.minuteStart,
          startZoneOffset = zone.rules.getOffset(bucket.minuteStart),
          endTime = minuteEnd,
          endZoneOffset = zone.rules.getOffset(minuteEnd),
          count = bucket.totalSteps,
          metadata = Metadata.autoRecorded(device = Device(type = Device.TYPE_WATCH)),
        )
      }.onFailure { Log.w(TAG, "Skipping the steps record of ${bucket.totalSteps} at ${bucket.minuteStart}", it) }
        .getOrNull()
    }
