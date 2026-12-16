package net.aurboda

import java.time.Instant
import kotlinx.serialization.json.JsonObject
import kotlinx.serialization.json.JsonPrimitive
import kotlinx.serialization.json.jsonArray
import kotlinx.serialization.json.jsonObject
import net.aurboda.api.models.BrowserSegment
import org.junit.Assert.assertEquals
import org.junit.Assert.assertFalse
import org.junit.Assert.assertNull
import org.junit.Assert.assertTrue
import org.junit.Test

class ActivityWatchBrowserTest {
  private val time = Instant.parse("2025-04-01T11:00:00Z")
  private fun event(start: Long, duration: Double, vararg attrs: Pair<String, String>) =
    AwEvent(timestamp = time.plusSeconds(start).toString(), duration = duration,
      data = JsonObject(attrs.associate { (k,v) -> k to JsonPrimitive(v) }))

  @Test fun twoTabsRemainInsideOneBrowserSession() {
    val parent = event(0, 600.0, "app" to "Chrome", "package" to "com.android.chrome")
    val tabs = listOf(
      event(-2, 362.0, "browser" to "com.android.chrome", "url" to "https://user:secret@git.example/org?q=secret#fragment"),
      event(360, 241.0, "browser" to "com.android.chrome", "url" to "video.example/watch?token=secret", "audible" to "false"),
      event(120, 35.0, "browser" to "com.other.browser", "url" to "other.example/"),
    )
    val enriched = requireNotNull(enrichAwEvent(parent, tabs))
    val segments = requireNotNull(enriched.browser_segments)
    assertEquals(600.0, enriched.duration, 0.0)
    assertEquals(listOf(360.0, 240.0), segments.map { it.durationSec })
    assertEquals(listOf(0.0, 360.0), segments.map { it.offsetSec })
    assertEquals(listOf("git.example", "video.example"), segments.map { it.hostname })
    assertEquals(listOf("/org", "/watch"), segments.map { it.path })
    assertNull(segments.last().audible)
    assertFalse(enriched.toString().contains("secret"))
  }

  @Test fun privateIntervalSuppressesNativeTitleAndFallbackEvenWithAnOverlappingPublicObservation() {
    val parent = event(0, 60.0, "app" to "Example", "package" to "pkg", "title" to "private name", "url" to "https://native.example/")
    val tabs = listOf(
      event(0, 60.0, "browser" to "pkg", "url" to "https://visible.example/"),
      event(10, 40.0, "browser" to "pkg", "url" to "https://hidden.example/", "incognito" to "true"),
    )
    val enriched = requireNotNull(enrichAwEvent(parent, tabs))
    assertNull(enriched.title)
    assertEquals(listOf(10.0, 10.0), enriched.browser_segments!!.map { it.durationSec })
    assertFalse(enriched.toString().contains("private"))
    assertFalse(enriched.toString().contains("hidden"))
  }

  @Test fun privateOnlyObservationClearsPreviouslyStoredContext() {
    val parent = event(0, 60.0, "app" to "Chrome", "package" to "pkg", "title" to "secret")
    val privateTab = event(0, 60.0, "browser" to "pkg", "incognito" to "true", "url" to "https://hidden.example/")
    val fromTab = requireNotNull(enrichAwEvent(parent, listOf(privateTab)))
    assertEquals(emptyList<BrowserSegment>(), fromTab.browser_segments)
    assertNull(fromTab.title)
    val native = event(0, 60.0, "app" to "Chrome", "incognito" to "true")
    assertEquals(emptyList<BrowserSegment>(), enrichAwEvent(native, emptyList())?.browser_segments)
  }

  @Test fun segmentsAreSentWithSnakeCaseKeysAndWithoutNulls() {
    val event = AurbodaAwEvent(
      "Chrome", 60.0, time.toString(),
      browser_segments = listOf(BrowserSegment(
        offsetSec = 0.0, durationSec = 60.0, hostname = "docs.example", tabGroupColor = "blue",
      )),
    )
    val json = appJson.parseToJsonElement(appJson.encodeToString(AurbodaAwEvent.serializer(), event))
    val segment = json.jsonObject.getValue("browser_segments").jsonArray.single().jsonObject
    assertEquals(setOf("offset_sec", "duration_sec", "hostname", "tab_group_color"), segment.keys)
    assertTrue("path" !in segment)
  }

  @Test fun malformedAndOversizeAddressesStillAllowTheForegroundEventToUpload() {
    val parent = event(0, 60.0, "app" to "Chrome", "package" to "pkg")
    fun tab(url: String) = event(0, 60.0, "browser" to "pkg", "url" to url)
    val invalid = requireNotNull(enrichAwEvent(parent, listOf(tab("https://bad%00host.example/"))))
    assertNull(invalid.browser_segments)
    assertEquals(60.0, invalid.duration, 0.0)
    val idn = requireNotNull(enrichAwEvent(parent, listOf(tab("https://bücher.example/" + "x".repeat(8193)))))
    val segment = requireNotNull(idn.browser_segments).single()
    assertEquals("xn--bcher-kva.example", segment.hostname)
    assertNull(segment.path)
  }

  @Test fun localAndIpv6AddressesInTitlesDoNotExposeCredentialsOrQueries() {
    val addresses = mapOf(
      "homeassistant:8123/lovelace?token=secret#fragment" to "homeassistant/lovelace",
      "u:secret@localhost:8080?token=secret" to "localhost/",
      "u:secret@nas/private" to "nas/private",
      "u:secret@lan.example" to "lan.example/",
      "nas/admin?token=secret" to "nas/admin",
      "nas?token=secret" to "nas/",
      "lan.example:9443/admin#secret" to "lan.example/admin",
      "192.168.1.23:8080?token=secret" to "192.168.1.23/",
      "[fd00::1]:8123/path?token=secret" to "[fd00::1]/path",
      "[::1]?token=secret" to "[::1]/",
    )
    for ((address, sanitized) in addresses) {
      assertEquals("Dashboard · $sanitized", safeAwTitle("Dashboard · $address"))
    }
    assertEquals("Open/Save · Why?", safeAwTitle("Open/Save · Why?"))
  }

  @Test fun searchParametersInUrlLikeTitlesAreStripped() {
    assertEquals("Docs · docs.example/path", safeAwTitle("Docs · name:pwd@docs.example/path?secret#secret"))
    assertEquals("Docs · docs.example/path", safeAwTitle("Docs · https://name:pwd@docs.example/path?secret#secret"))
  }
}
