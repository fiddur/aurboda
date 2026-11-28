package net.aurboda

import java.net.IDN
import java.net.URI
import java.time.Duration
import java.time.Instant
import java.util.Locale
import kotlinx.serialization.Serializable
import kotlinx.serialization.json.contentOrNull
import kotlinx.serialization.json.jsonPrimitive

@Serializable
data class AwBrowserSegment(
  val offset_sec: Double,
  val duration_sec: Double,
  val hostname: String,
  val path: String? = null,
  val title: String? = null,
  val tab_group: String? = null,
  val tab_group_color: String? = null,
  val audible: Boolean? = null,
)

private data class Site(val host: String, val path: String?)
private val scheme = Regex("^[a-z][a-z0-9+.-]*://", RegexOption.IGNORE_CASE)
private val validHost = Regex("""[a-z0-9.\[\]:_-]{1,255}""")
private const val localName = """[\p{L}\p{N}_-]+"""
private const val hostName = """(?:\[[^\]\s/]+\]|[\p{L}\p{N}_.-]+)"""
private const val visibleHost = """(?:\[[^\]\s/]+\]|localhost|[\p{L}\p{N}_.-]+\.[\p{L}\p{N}_-]+)"""
private val addressInTitle = Regex(
  """(?<![\p{L}\p{N}_.-])(?:[a-z][a-z0-9+.\-]*://\S+|""" +
    """[^\s/:@]+:[^\s/@]*@$hostName(?::\d+)?(?:[/?#]\S*)?|""" +
    """(?:[^\s/@]+@)?(?:$hostName:\d+(?:[/?#]\S*)?|$visibleHost[/?#]\S*|$localName(?:/[^\s?#]*)?[?#]\S+))""",
  RegexOption.IGNORE_CASE,
)

private fun site(value: String?): Site? {
  val address = value?.trim()?.takeIf { it.isNotEmpty() } ?: return null
  val explicit = scheme.containsMatchIn(address)
  val uri = runCatching { URI(if (explicit) address else "https://$address") }.getOrNull() ?: return null
  if (uri.scheme.lowercase(Locale.ROOT) !in setOf("https", "http")) return null
  val authority = uri.rawAuthority?.substringAfterLast('@') ?: return null
  val host = uri.host?.lowercase(Locale.ROOT) ?: runCatching {
    val port = authority.substringAfter(':', "")
    if (':' in authority && port.toIntOrNull() !in 0..65535) return null
    IDN.toASCII(authority.substringBefore(':'), IDN.USE_STD3_ASCII_RULES).lowercase(Locale.ROOT)
  }.getOrNull() ?: return null
  if (!validHost.matches(host) || (!explicit && !host.contains('.') && !host.startsWith('[') && host != "localhost")) return null
  val path = uri.rawPath.orEmpty().ifEmpty { "/" }.takeIf { it.length <= 8192 && it.none(Char::isWhitespace) }
  return Site(host, path)
}

internal fun safeAwTitle(title: String?): String? = title?.let {
  addressInTitle.replace(it) { match ->
    val value = match.value
    val address = if (scheme.containsMatchIn(value)) value else "https://$value"
    site(address)?.let { parsed -> parsed.host + parsed.path.orEmpty() }.orEmpty()
  }.trim().ifEmpty { null }
}

internal fun AwEvent.field(name: String): String? = data[name]?.jsonPrimitive?.contentOrNull
private fun AwEvent.privateTab() = field("incognito") == "true"
internal fun AwEvent.packageName() = field("package") ?: field("app")
private fun secBetween(start: Instant, end: Instant): Double = Duration.between(start, end).toNanos() / 1e9

/** Only overlapping tab observations from this foreground package can describe its screen time. */
internal fun enrichAwEvent(parent: AwEvent, tabs: List<AwEvent>): AurbodaAwEvent? {
  val app = parent.field("app") ?: return null
  val start = parent.startInstant()
  val end = parent.endInstant()
  val sameApp = tabs.filter {
    it.field("browser") == parent.packageName() && it.startInstant() < end && it.endInstant() > start
  }
  val privateParent = parent.privateTab()
  val suppressTitle = privateParent || sameApp.any { it.privateTab() }
  val basic = AurbodaAwEvent(app, parent.duration, parent.timestamp, if (suppressTitle) null else safeAwTitle(parent.field("title")))
  if (privateParent) return basic.copy(browser_segments = emptyList())
  if (end <= start) return basic

  val boundaries = sortedSetOf(start, end)
  for (tab in sameApp) {
    boundaries.add(maxOf(start, tab.startInstant()))
    boundaries.add(minOf(end, tab.endInstant()))
  }
  val segments = mutableListOf<AwBrowserSegment>()
  for ((from, until) in boundaries.zipWithNext()) {
    val active = sameApp.filter { it.startInstant() < until && it.endInstant() > from }
    if (active.any { it.privateTab() }) continue
    val tab = active.maxWithOrNull(compareBy<AwEvent> { it.startInstant() }.thenBy { it.id ?: -1 })
    val location = if (tab == null) site(parent.field("url")) else site(tab.field("url"))
    if (location == null) continue
    segments.add(AwBrowserSegment(
      offset_sec = secBetween(start, from),
      duration_sec = secBetween(from, until),
      hostname = location.host,
      path = location.path,
      title = safeAwTitle(tab?.field("title")) ?: basic.title,
      tab_group = safeAwTitle(tab?.field("tab_group")),
      tab_group_color = tab?.field("tab_group_color"),
      // aw-android currently hardcodes false for audible. A true reading is meaningful.
      audible = true.takeIf { tab?.field("audible") == "true" },
    ))
  }
  return basic.copy(browser_segments = segments.takeIf { it.isNotEmpty() || suppressTitle })
}
