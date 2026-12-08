package net.aurboda

import java.time.Instant
import kotlinx.serialization.json.JsonObject
import kotlinx.serialization.json.JsonPrimitive
import org.junit.Assert.assertEquals
import org.junit.Assert.assertNull
import org.junit.Test

class ActivityWatchCaptureTest {
  private val time = Instant.parse("2025-04-01T11:00:00Z")
  private fun event(id: Long, start: Long, duration: Double, vararg attrs: Pair<String, String>) =
    AwEvent(id = id, timestamp = time.plusSeconds(start).toString(), duration = duration,
      data = JsonObject(attrs.associate { (k, v) -> k to JsonPrimitive(v) }))

  private val parent = event(1, 0, 60.0, "app" to "Chrome", "package" to "pkg", "title" to "Docs · https://docs.example/a?token=x")
  private val tabs = listOf(event(2, 0, 60.0, "browser" to "pkg", "url" to "https://docs.example/a"))

  @Test fun captureOffUploadsTheTitleAsReportedAndNoTabs() {
    val (_, sent) = awUploadEvents(listOf(parent), tabs, null, browser = false).single()
    assertEquals(AurbodaAwEvent("Chrome", 60.0, parent.timestamp, "Docs · https://docs.example/a?token=x"), sent)
    assertNull(sent.browser_segments)
  }

  @Test fun captureOffSkipsAnAcknowledgedEvent() {
    val acknowledged = awNewestAcknowledged(null, listOf(parent))
    assertEquals(emptyList<Pair<AwEvent, AurbodaAwEvent>>(), awUploadEvents(listOf(parent), tabs, acknowledged, browser = false))
  }

  @Test fun captureOnSendsWhatEnrichmentReturns() {
    val (_, sent) = awUploadEvents(listOf(parent), tabs, null, browser = true).single()
    assertEquals(enrichAwEvent(parent, tabs), sent)
  }
}
