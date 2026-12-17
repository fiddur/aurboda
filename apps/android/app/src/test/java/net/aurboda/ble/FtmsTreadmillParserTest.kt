package net.aurboda.ble

import org.junit.Assert.assertEquals
import org.junit.Assert.assertFalse
import org.junit.Assert.assertNotNull
import org.junit.Assert.assertNull
import org.junit.Assert.assertTrue
import net.aurboda.phonesensors.PhoneSensorReading
import org.junit.Test
import java.time.Instant

class FtmsTreadmillParserTest {
  private val now = Instant.parse("2026-12-15T10:00:00Z")

  private fun bytes(vararg values: Int) = ByteArray(values.size) { values[it].toByte() }

  private fun parse(vararg values: Int): TreadmillReading {
    val reading = parseTreadmillData(bytes(*values), now)
    assertNotNull(reading)
    return reading!!
  }

  @Test
  fun `speed only packet gives instantaneous speed in km per h`() {
    val reading = parse(0x00, 0x00, 0x1A, 0x04)

    assertEquals(10.5f, reading.speedKmh!!, 0.001f)
    assertEquals(now, reading.timestamp)
    assertNull(reading.averageSpeedKmh)
    assertNull(reading.totalDistanceMeters)
    assertNull(reading.inclinationPercent)
    assertNull(reading.heartRate)
    assertNull(reading.elapsedTimeSeconds)
  }

  @Test
  fun `more data bit set means no speed and the next field starts right after the flags`() {
    val reading = parse(0x05, 0x00, 0xD2, 0x04, 0x00)

    assertNull(reading.speedKmh)
    assertEquals(1234, reading.totalDistanceMeters)
  }

  @Test
  fun `all kept fields are read at the right offsets`() {
    val reading =
      parse(
        0x9C, 0x05, // flags: bits 2, 3, 4, 7, 8, 10
        0x1A, 0x04, // speed 10.50 km/h
        0x70, 0x11, 0x01, // distance 70000 m
        0xF1, 0xFF, // inclination -1.5 %
        0xEC, 0xFF, // ramp angle -2.0 deg
        0x7D, 0x00, // positive elevation 12.5 m
        0x0A, 0x00, // negative elevation 1.0 m
        0xFA, 0x00, // total energy 250 kcal
        0x58, 0x02, // energy per hour 600 kcal
        0x0A, // energy per minute 10 kcal
        0x96, // heart rate 150
        0x26, 0x07, // elapsed 1830 s
      )

    assertEquals(10.5f, reading.speedKmh!!, 0.001f)
    assertNull(reading.averageSpeedKmh)
    assertEquals(70000, reading.totalDistanceMeters)
    assertEquals(-1.5f, reading.inclinationPercent!!, 0.001f)
    assertEquals(12.5f, reading.positiveElevationGainMeters!!, 0.001f)
    assertEquals(250, reading.totalEnergyKcal)
    assertEquals(150, reading.heartRate)
    assertEquals(1830, reading.elapsedTimeSeconds)
  }

  @Test
  fun `average speed and pace fields advance the offset before elapsed time`() {
    val reading =
      parse(
        0x62, 0x04, // flags: bits 1, 5, 6, 10
        0x58, 0x02, // speed 6.00 km/h
        0x26, 0x02, // average speed 5.50 km/h
        0x64, // instantaneous pace
        0x64, // average pace
        0x5A, 0x00, // elapsed 90 s
      )

    assertEquals(6.0f, reading.speedKmh!!, 0.001f)
    assertEquals(5.5f, reading.averageSpeedKmh!!, 0.001f)
    assertEquals(90, reading.elapsedTimeSeconds)
  }

  @Test
  fun `not available values for inclination and total energy are null`() {
    val reading =
      parse(
        0x89, 0x00, // flags: bits 0, 3, 7
        0xFF, 0x7F, // inclination not available
        0x00, 0x00, // ramp angle
        0xFF, 0xFF, // total energy not available
        0xFF, 0xFF, // energy per hour
        0xFF, // energy per minute
      )

    assertNull(reading.speedKmh)
    assertNull(reading.inclinationPercent)
    assertNull(reading.totalEnergyKcal)
  }

  @Test
  fun `truncated packet stops at the first field that does not fit`() {
    // Distance needs 3 bytes and only 2 are left; heart rate would fit in 1 but comes after.
    val reading = parse(0x04, 0x01, 0x1A, 0x04, 0x70, 0x11)

    assertEquals(10.5f, reading.speedKmh!!, 0.001f)
    assertNull(reading.totalDistanceMeters)
    assertNull(reading.heartRate)
  }

  @Test
  fun `flags without the speed bytes gives a reading with no speed`() {
    val reading = parse(0x00, 0x00)

    assertNull(reading.speedKmh)
  }

  @Test
  fun `packet shorter than the flags is null`() {
    assertNull(parseTreadmillData(bytes(), now))
    assertNull(parseTreadmillData(bytes(0x00), now))
  }

  @Test
  fun `mergedOnto keeps absent fields from the previous reading and overrides present ones`() {
    val previous =
      TreadmillReading(
        timestamp = now,
        speedKmh = 8f,
        totalDistanceMeters = 500,
        inclinationPercent = 1f,
        elapsedTimeSeconds = 100,
      )
    val later = now.plusSeconds(1)
    val update = TreadmillReading(timestamp = later, speedKmh = 9f, totalDistanceMeters = 503)

    val merged = update.mergedOnto(previous)

    assertEquals(later, merged.timestamp)
    assertEquals(9f, merged.speedKmh!!, 0.001f)
    assertEquals(503, merged.totalDistanceMeters)
    assertEquals(1f, merged.inclinationPercent!!, 0.001f)
    assertEquals(100, merged.elapsedTimeSeconds)
    assertNull(merged.heartRate)
  }

  @Test
  fun `mergedOnto with no previous reading is the reading itself`() {
    val reading = TreadmillReading(timestamp = now, speedKmh = 5f)

    assertEquals(reading, reading.mergedOnto(null))
  }

  @Test
  fun `shouldRecordSpeed keeps moving samples and only the first zero after them`() {
    assertTrue(shouldRecordSpeed(null, 5f))
    assertTrue(shouldRecordSpeed(0f, 5f))
    assertTrue(shouldRecordSpeed(5f, 5f))
    assertTrue(shouldRecordSpeed(5f, 0f))
    assertFalse(shouldRecordSpeed(0f, 0f))
    assertFalse(shouldRecordSpeed(null, 0f))
  }

  @Test
  fun `kmhToMetersPerSecond divides by 3_6`() {
    assertEquals(10.0, kmhToMetersPerSecond(36f), 1e-9)
  }

  @Test
  fun `paceMinPerKm formats minutes and seconds per km`() {
    assertEquals("6:00", paceMinPerKm(10f))
    assertEquals("5:00", paceMinPerKm(12f))
    assertEquals("12:00", paceMinPerKm(5f))
    assertNull(paceMinPerKm(0f))
    assertNull(paceMinPerKm(0.5f))
    assertNull(paceMinPerKm(null))
  }

  private fun climbOf(vararg packets: TreadmillReading): Double =
    packets.fold(ClimbState()) { state, packet -> state.next(packet) }.climbMeters

  @Test
  fun `no incline gives no climb`() {
    val climb =
      climbOf(
        TreadmillReading(timestamp = now, totalDistanceMeters = 0, inclinationPercent = 0f),
        TreadmillReading(timestamp = now.plusSeconds(30), totalDistanceMeters = 100),
      )

    assertEquals(0.0, climb, 1e-9)
  }

  @Test
  fun `negative incline gives no climb`() {
    val climb =
      climbOf(
        TreadmillReading(timestamp = now, totalDistanceMeters = 0, inclinationPercent = -3f),
        TreadmillReading(timestamp = now.plusSeconds(30), totalDistanceMeters = 100),
      )

    assertEquals(0.0, climb, 1e-9)
  }

  @Test
  fun `ten percent over 100 m of total distance climbs 10 m`() {
    val climb =
      climbOf(
        TreadmillReading(timestamp = now, totalDistanceMeters = 1000, inclinationPercent = 10f),
        TreadmillReading(timestamp = now.plusSeconds(30), totalDistanceMeters = 1050),
        TreadmillReading(timestamp = now.plusSeconds(31), speedKmh = 12f),
        TreadmillReading(timestamp = now.plusSeconds(60), totalDistanceMeters = 1100),
      )

    assertEquals(10.0, climb, 1e-9)
  }

  @Test
  fun `distance going backwards adds nothing and restarts from the new value`() {
    val climb =
      climbOf(
        TreadmillReading(timestamp = now, totalDistanceMeters = 500, inclinationPercent = 10f),
        TreadmillReading(timestamp = now.plusSeconds(1), totalDistanceMeters = 0),
        TreadmillReading(timestamp = now.plusSeconds(2), totalDistanceMeters = 20),
      )

    assertEquals(2.0, climb, 1e-9)
  }

  @Test
  fun `speed only is integrated over time`() {
    val climb =
      climbOf(
        TreadmillReading(timestamp = now, speedKmh = 10f, inclinationPercent = 5f),
        TreadmillReading(timestamp = now.plusMillis(3600), speedKmh = 10f),
      )

    assertEquals(0.5, climb, 1e-9)
  }

  @Test
  fun `a speed gap over 5 s counts as 5 s`() {
    val climb =
      climbOf(
        TreadmillReading(timestamp = now, speedKmh = 36f, inclinationPercent = 10f),
        TreadmillReading(timestamp = now.plusSeconds(60), speedKmh = 36f),
      )

    assertEquals(5.0, climb, 1e-9)
  }

  @Test
  fun `the machine elevation gain is used, offset by its first value, and never goes down`() {
    val state =
      listOf(
        TreadmillReading(timestamp = now, positiveElevationGainMeters = 40f, totalDistanceMeters = 0, inclinationPercent = 10f),
        TreadmillReading(timestamp = now.plusSeconds(10), totalDistanceMeters = 20),
        TreadmillReading(timestamp = now.plusSeconds(20), positiveElevationGainMeters = 43.5f),
      ).fold(ClimbState()) { acc, packet -> acc.next(packet) }

    assertEquals(3.5, state.climbMeters, 1e-4)
    assertEquals(3.5, state.next(TreadmillReading(timestamp = now.plusSeconds(30), positiveElevationGainMeters = 41f)).climbMeters, 1e-4)
  }

  @Test
  fun `a machine elevation gain stuck at zero gives way to the incline once that has climbed 5 m`() {
    val climb =
      climbOf(
        TreadmillReading(timestamp = now, positiveElevationGainMeters = 0f, totalDistanceMeters = 0, inclinationPercent = 10f),
        TreadmillReading(timestamp = now.plusSeconds(10), positiveElevationGainMeters = 0f, totalDistanceMeters = 30),
        TreadmillReading(timestamp = now.plusSeconds(20), positiveElevationGainMeters = 0f, totalDistanceMeters = 100),
      )

    assertEquals(10.0, climb, 1e-9)
  }

  @Test
  fun `a reconnect to the same treadmill carries its climb on`() {
    val state =
      listOf(
        TreadmillReading(timestamp = now, totalDistanceMeters = 0, inclinationPercent = 10f),
        TreadmillReading(timestamp = now.plusSeconds(30), totalDistanceMeters = 50),
      ).fold(ClimbState()) { acc, packet -> acc.next(packet) }
    val carried = climbToCarry("AA", state, willReconnect = true)

    val resumed =
      climbOnConnect(carried, "AA").next(TreadmillReading(timestamp = now.plusSeconds(60), totalDistanceMeters = 100))

    assertEquals(5.0, state.climbMeters, 1e-9)
    assertEquals(10.0, resumed.climbMeters, 1e-9)
  }

  @Test
  fun `another treadmill or no carried climb starts from zero`() {
    val state = ClimbState(climbMeters = 7.0)

    assertEquals(ClimbState(), climbOnConnect(CarriedClimb("AA", state), "BB"))
    assertEquals(ClimbState(), climbOnConnect(null, "AA"))
  }

  @Test
  fun `a drop without a reconnect carries nothing`() {
    assertNull(climbToCarry("AA", ClimbState(climbMeters = 7.0), willReconnect = false))
    assertEquals(CarriedClimb("AA", ClimbState(climbMeters = 7.0)), climbToCarry("AA", ClimbState(climbMeters = 7.0), willReconnect = true))
  }

  @Test
  fun `fitness machine type names the machine from the service data`() {
    assertEquals("Treadmill", fitnessMachineLabel(bytes(0x01, 0x01, 0x00)))
    assertEquals("Cross trainer", fitnessMachineLabel(bytes(0x01, 0x02, 0x00)))
    assertEquals("Step climber", fitnessMachineLabel(bytes(0x01, 0x04, 0x00)))
    assertEquals("Stair climber", fitnessMachineLabel(bytes(0x01, 0x08, 0x00)))
    assertEquals("Rower", fitnessMachineLabel(bytes(0x01, 0x10, 0x00)))
    assertEquals("Indoor bike", fitnessMachineLabel(bytes(0x01, 0x20, 0x00)))
  }

  @Test
  fun `the treadmill bit wins over the others`() {
    assertEquals("Treadmill", fitnessMachineLabel(bytes(0x01, 0x21, 0x00)))
    assertTrue(isTreadmillAdvertisement(bytes(0x01, 0x21, 0x00)))
  }

  @Test
  fun `missing, short or typeless service data reads as a treadmill`() {
    assertTrue(isTreadmillAdvertisement(null))
    assertTrue(isTreadmillAdvertisement(bytes()))
    assertTrue(isTreadmillAdvertisement(bytes(0x01)))
    assertTrue(isTreadmillAdvertisement(bytes(0x01, 0x00, 0x00)))
  }

  @Test
  fun `an indoor bike is not a treadmill`() {
    assertFalse(isTreadmillAdvertisement(bytes(0x01, 0x20, 0x00)))
  }

  @Test
  fun `each sample becomes a speed and an elevation reading at the same time`() {
    val readings =
      treadmillMetricReadings(
        listOf(SpeedSample(timestamp = Instant.parse("2026-12-15T10:00:00.123456Z"), kmh = 36f, climbMeters = 1.25)),
      )

    assertEquals(
      listOf(
        PhoneSensorReading(metric = "speed", value = 10.0, time = "2026-12-15T10:00:00.123Z"),
        PhoneSensorReading(metric = "elevation", value = 1.25, time = "2026-12-15T10:00:00.123Z"),
      ),
      readings,
    )
  }
}
