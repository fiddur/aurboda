package net.aurboda.ble

import androidx.health.connect.client.permission.HealthPermission
import androidx.health.connect.client.records.HeartRateRecord
import androidx.health.connect.client.records.HeartRateVariabilityRmssdRecord
import androidx.health.connect.client.records.Record
import androidx.health.connect.client.records.StepsRecord
import kotlinx.coroutines.CancellationException
import kotlinx.coroutines.test.runTest
import org.junit.Assert.assertEquals
import org.junit.Assert.assertNull
import org.junit.Assert.assertSame
import org.junit.Assert.assertTrue
import org.junit.Test
import org.junit.runner.RunWith
import org.robolectric.RobolectricTestRunner
import org.robolectric.annotation.Config
import java.io.IOException
import java.time.Duration
import java.time.Instant
import java.time.ZoneId

private val testZone: ZoneId = ZoneId.of("Europe/Stockholm")

// The library refuses a record later than the real clock, so the fixed times are already past.
private val noon: Instant = Instant.parse("2026-03-10T12:00:00Z")

private fun allGranted(): Set<String> =
  setOf(
    HealthPermission.getWritePermission(HeartRateRecord::class),
    HealthPermission.getWritePermission(HeartRateVariabilityRmssdRecord::class),
    HealthPermission.getWritePermission(StepsRecord::class),
  )

private fun hrSample(
  secondsAfterNoon: Long,
  bpm: Int = 70,
) = HeartRateSample(timestamp = noon.plusSeconds(secondsAfterNoon), bpm = bpm)

private fun records(
  batch: LiveHealthConnectBuffer,
  granted: Set<String> = allGranted(),
): List<Record> = liveHealthConnectRecords(batch, granted, testZone)

@RunWith(RobolectricTestRunner::class)
@Config(sdk = [34], application = android.app.Application::class)
class LiveHealthConnectWritesTest {
  @Test
  fun `heart rate samples become one record per clock minute`() {
    val batch = LiveHealthConnectBuffer(heartRate = listOf(hrSample(10, 70), hrSample(50, 72), hrSample(5, 71), hrSample(65, 80)))

    val heartRateRecords = records(batch).filterIsInstance<HeartRateRecord>()

    assertEquals(listOf(3, 1), heartRateRecords.map { it.samples.size })
    assertEquals(listOf(71L, 70L, 72L), heartRateRecords[0].samples.map { it.beatsPerMinute })
    assertEquals(noon.plusSeconds(5), heartRateRecords[0].startTime)
    assertEquals(noon.plusSeconds(51), heartRateRecords[0].endTime)
    assertEquals(testZone.rules.getOffset(noon), heartRateRecords[0].startZoneOffset)
    assertEquals(noon.plusSeconds(65), heartRateRecords[1].startTime)
    assertEquals(noon.plusSeconds(66), heartRateRecords[1].endTime)
  }

  @Test
  fun `the latest HRV reading of a minute is its record`() {
    val readings =
      listOf(
        HrvReading(noon.plusSeconds(5), 40.0),
        HrvReading(noon.plusSeconds(45), 44.0),
        HrvReading(noon.plusSeconds(20), 42.0),
        HrvReading(noon.plusSeconds(70), 50.0),
      )

    val hrvRecords = records(LiveHealthConnectBuffer(hrv = readings)).filterIsInstance<HeartRateVariabilityRmssdRecord>()

    assertEquals(listOf(44.0, 50.0), hrvRecords.map { it.heartRateVariabilityMillis })
    assertEquals(listOf(noon.plusSeconds(45), noon.plusSeconds(70)), hrvRecords.map { it.time })
  }

  @Test
  fun `each step minute becomes one steps record`() {
    val buckets = listOf(MinuteStepBucket(noon, totalSteps = 90), MinuteStepBucket(noon.plusSeconds(60), totalSteps = 100))

    val stepsRecords = records(LiveHealthConnectBuffer(steps = buckets)).filterIsInstance<StepsRecord>()

    assertEquals(listOf(90L, 100L), stepsRecords.map { it.count })
    assertEquals(listOf(noon, noon.plusSeconds(60)), stepsRecords.map { it.startTime })
    assertEquals(noon.plusMillis(59_999), stepsRecords[0].endTime)
  }

  @Test
  fun `a type without write permission is left out`() {
    val batch =
      LiveHealthConnectBuffer(
        heartRate = listOf(hrSample(0)),
        hrv = listOf(HrvReading(noon, 40.0)),
        steps = listOf(MinuteStepBucket(noon, totalSteps = 90)),
      )

    val onlyHeartRate = records(batch, setOf(HealthPermission.getWritePermission(HeartRateRecord::class)))

    assertEquals(1, onlyHeartRate.size)
    assertTrue(onlyHeartRate.single() is HeartRateRecord)
    assertTrue(records(batch, emptySet()).isEmpty())
  }

  @Test
  fun `an out-of-range bpm is skipped and the rest of its minute stays`() {
    val batch = LiveHealthConnectBuffer(heartRate = listOf(hrSample(0, 70), hrSample(1, 400), hrSample(2, 72)))

    val heartRateRecords = records(batch).filterIsInstance<HeartRateRecord>()

    assertEquals(1, heartRateRecords.size)
    assertEquals(listOf(70L, 72L), heartRateRecords.single().samples.map { it.beatsPerMinute })
  }

  @Test
  fun `the current minute waits for the next write`() {
    val buffer =
      LiveHealthConnectBuffer(
        heartRate = listOf(hrSample(30), hrSample(75)),
        hrv = listOf(HrvReading(noon.plusSeconds(20), 40.0), HrvReading(noon.plusSeconds(80), 41.0)),
        steps = listOf(MinuteStepBucket(noon, totalSteps = 90), MinuteStepBucket(noon.plusSeconds(60), totalSteps = 100)),
      )

    val cutoff = nextWriteCutoff(buffer, noon.plusSeconds(90))
    val (due, rest) = buffer.splitAt(cutoff)

    assertEquals(noon.plusSeconds(60), cutoff)
    assertEquals(listOf(noon.plusSeconds(30)), due.heartRate.map { it.timestamp })
    assertEquals(listOf(noon.plusSeconds(20)), due.hrv.map { it.time })
    assertEquals(listOf(noon), due.steps.map { it.minuteStart })
    assertEquals(listOf(noon.plusSeconds(75)), rest.heartRate.map { it.timestamp })
    assertEquals(listOf(noon.plusSeconds(80)), rest.hrv.map { it.time })
    assertEquals(listOf(noon.plusSeconds(60)), rest.steps.map { it.minuteStart })
  }

  @Test
  fun `a three-hour backlog is written an hour at a time`() {
    val start = noon.minus(Duration.ofHours(3))
    val buffer = LiveHealthConnectBuffer(heartRate = (0L until 180L).map { HeartRateSample(start.plus(Duration.ofMinutes(it)).plusSeconds(15), 70) })

    val cutoff = nextWriteCutoff(buffer, noon)
    val (due, rest) = buffer.splitAt(cutoff)

    assertEquals(start.plus(Duration.ofHours(1)), cutoff)
    assertEquals(60, due.heartRate.size)
    assertEquals(120, rest.heartRate.size)
    assertEquals(cutoff, nextWriteCutoff(buffer, Instant.MAX))
  }

  @Test
  fun `an empty buffer is cut at the current minute`() {
    assertEquals(noon, nextWriteCutoff(LiveHealthConnectBuffer(), noon.plusSeconds(59)))
    assertNull(LiveHealthConnectBuffer().oldest())
  }

  @Test
  fun `dropBefore drops what is older than the cutoff`() {
    val buffer =
      LiveHealthConnectBuffer(
        heartRate = listOf(hrSample(-10, 70), hrSample(0, 71)),
        hrv = listOf(HrvReading(noon.minusSeconds(5), 40.0)),
        steps = listOf(MinuteStepBucket(noon.minusSeconds(60), totalSteps = 10), MinuteStepBucket(noon, totalSteps = 20)),
      )

    val kept = buffer.dropBefore(noon)

    assertEquals(
      LiveHealthConnectBuffer(heartRate = listOf(hrSample(0, 71)), steps = listOf(MinuteStepBucket(noon, totalSteps = 20))),
      kept,
    )
    assertEquals(3, buffer.size() - kept.size())
  }

  @Test
  fun `a batch put back goes in front of what came meanwhile`() {
    val batch = LiveHealthConnectBuffer(heartRate = listOf(hrSample(0)))
    val meanwhile = LiveHealthConnectBuffer(heartRate = listOf(hrSample(70)), hrv = listOf(HrvReading(noon.plusSeconds(70), 40.0)))

    val merged = batch + meanwhile

    assertEquals(listOf(noon, noon.plusSeconds(70)), merged.heartRate.map { it.timestamp })
    assertEquals(meanwhile.hrv, merged.hrv)
    assertEquals(noon, merged.oldest())
    assertTrue(LiveHealthConnectBuffer().isEmpty())
  }

  @Test
  fun `writeLiveRecords tells a write, a rate limit and a failure apart`() =
    runTest {
      val written = records(LiveHealthConnectBuffer(heartRate = listOf(hrSample(0))))
      val inserted = mutableListOf<Record>()
      val failure = IOException("Remote process died")

      assertEquals(LiveWriteOutcome.Written, writeLiveRecords(written) { inserted += it })
      assertEquals(written, inserted)
      assertEquals(
        LiveWriteOutcome.RateLimited,
        writeLiveRecords(written) { throw IllegalStateException("API call quota exceeded, try again later") },
      )
      assertEquals(LiveWriteOutcome.Failed(failure), writeLiveRecords(written) { throw failure })
    }

  @Test
  fun `writeLiveRecords rethrows a cancellation`() =
    runTest {
      val cancellation = CancellationException("stopped")

      val thrown =
        try {
          writeLiveRecords(emptyList()) { throw cancellation }
          null
        } catch (e: CancellationException) {
          e
        }

      assertSame(cancellation, thrown)
    }
}
