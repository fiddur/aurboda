package net.aurboda.phonesensors

import net.aurboda.appJson
import org.junit.Assert.assertEquals
import org.junit.Assert.assertFalse
import org.junit.Assert.assertTrue
import org.junit.Test
import java.time.Instant

class PhoneSensorModelTest {
  private val at = Instant.parse("2026-12-09T10:15:30.123Z")

  private fun reading(
    metric: String,
    value: Double = 1.0,
  ) = PhoneSensorReading(metric = metric, value = value, time = "2026-12-09T10:15:30Z")

  @Test
  fun `plausibility bounds per kind`() {
    assertTrue(plausibleReading(PhoneSensorKind.Light, 0f))
    assertTrue(plausibleReading(PhoneSensorKind.Light, 200_000f))
    assertFalse(plausibleReading(PhoneSensorKind.Light, -1f))
    assertFalse(plausibleReading(PhoneSensorKind.Light, 200_001f))
    assertTrue(plausibleReading(PhoneSensorKind.Pressure, 1013.25f))
    assertFalse(plausibleReading(PhoneSensorKind.Pressure, 299f))
    assertFalse(plausibleReading(PhoneSensorKind.Pressure, 1101f))
    assertTrue(plausibleReading(PhoneSensorKind.Temperature, -40f))
    assertFalse(plausibleReading(PhoneSensorKind.Temperature, 86f))
    assertTrue(plausibleReading(PhoneSensorKind.Humidity, 100f))
    assertFalse(plausibleReading(PhoneSensorKind.Humidity, 100.5f))
    assertFalse(plausibleReading(PhoneSensorKind.Light, Float.NaN))
    assertFalse(plausibleReading(PhoneSensorKind.Pressure, Float.POSITIVE_INFINITY))
  }

  @Test
  fun `readingsOf drops implausible values and rounds to two decimals`() {
    val readings =
      readingsOf(
        mapOf(
          PhoneSensorKind.Pressure to 1013.2567f,
          PhoneSensorKind.Light to 12.3f,
          PhoneSensorKind.Humidity to 140f,
        ),
        at,
      )
    assertEquals(
      listOf(
        PhoneSensorReading("ambient_light", 12.3, "2026-12-09T10:15:30Z"),
        PhoneSensorReading("ambient_pressure", 1013.26, "2026-12-09T10:15:30Z"),
      ),
      readings,
    )
  }

  @Test
  fun `appendCapped drops the oldest beyond the cap`() {
    val queue = listOf(reading("a"), reading("b"))
    assertEquals(listOf("b", "c", "d"), appendCapped(queue, listOf(reading("c"), reading("d")), cap = 3).map { it.metric })
    assertEquals(listOf("a", "b", "c"), appendCapped(queue, listOf(reading("c")), cap = 3).map { it.metric })
  }

  @Test
  fun `enabledKinds ignores unknown names and sensors the phone lacks`() {
    val settings = PhoneSensorSettings(enabled = true, kinds = setOf("Humidity", "Light", "Sound"))
    assertEquals(listOf(PhoneSensorKind.Light), enabledKinds(settings, setOf(PhoneSensorKind.Light, PhoneSensorKind.Pressure)))
  }

  @Test
  fun `an unknown interval reads as 15`() {
    assertEquals(15, intervalMinutesOf(PhoneSensorSettings(interval_minutes = 7)))
    assertEquals(30, intervalMinutesOf(PhoneSensorSettings(interval_minutes = 30)))
  }

  @Test
  fun `settings decode from an empty object`() {
    assertEquals(PhoneSensorSettings(enabled = false, kinds = emptySet(), interval_minutes = 15), appJson.decodeFromString(PhoneSensorSettings.serializer(), "{}"))
  }

  @Test
  fun `recordingSummary names the kinds and the interval`() {
    assertEquals("Light, every 5 minutes", recordingSummary(listOf(PhoneSensorKind.Light), 5))
    assertEquals(
      "Light and air pressure, every 15 minutes",
      recordingSummary(listOf(PhoneSensorKind.Light, PhoneSensorKind.Pressure), 15),
    )
    assertEquals(
      "Light, air pressure and humidity, every hour",
      recordingSummary(listOf(PhoneSensorKind.Light, PhoneSensorKind.Pressure, PhoneSensorKind.Humidity), 60),
    )
  }

  @Test
  fun `interval labels`() {
    assertEquals(listOf("5 min", "15 min", "30 min", "1 h"), PHONE_SENSOR_INTERVALS.map { intervalLabel(it) })
  }

  @Test
  fun `the age of a reading`() {
    val now = Instant.parse("2026-12-09T12:00:00Z")
    assertEquals("just now", readingAgeLabel(now.minusSeconds(30), now))
    assertEquals("3 min ago", readingAgeLabel(now.minusSeconds(3 * 60), now))
    assertEquals("2 h ago", readingAgeLabel(now.minusSeconds(2 * 3600 + 120), now))
    assertEquals("1 d ago", readingAgeLabel(now.minusSeconds(26 * 3600), now))
  }

  @Test
  fun `the latest reading with its age`() {
    val now = Instant.parse("2026-12-09T10:18:30Z")
    assertEquals("12 lx, 3 min ago", latestReadingLabel(PhoneSensorKind.Light, reading("ambient_light", 12.0), now))
    assertEquals("1013.26 hPa, 3 min ago", latestReadingLabel(PhoneSensorKind.Pressure, reading("ambient_pressure", 1013.26), now))
  }
}
