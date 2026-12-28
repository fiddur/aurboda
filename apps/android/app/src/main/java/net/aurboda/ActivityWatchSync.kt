package net.aurboda

import android.content.Context
import android.content.SharedPreferences
import android.util.Log
import io.ktor.client.HttpClient
import io.ktor.client.engine.android.Android
import io.ktor.client.plugins.HttpTimeout
import io.ktor.client.request.get
import io.ktor.client.request.headers
import io.ktor.client.request.parameter
import io.ktor.client.request.post
import io.ktor.client.request.setBody
import io.ktor.client.statement.bodyAsText
import io.ktor.http.ContentType
import io.ktor.http.HttpHeaders
import io.ktor.http.HttpStatusCode
import io.ktor.http.contentType
import io.ktor.http.encodeURLPathPart
import java.net.Proxy
import java.time.Instant
import java.time.ZoneId
import java.time.format.DateTimeFormatter
import java.time.format.FormatStyle
import kotlinx.coroutines.CancellationException
import kotlinx.coroutines.Dispatchers
import kotlinx.coroutines.sync.Mutex
import kotlinx.coroutines.sync.withLock
import kotlinx.coroutines.withContext
import kotlinx.serialization.Serializable
import kotlinx.serialization.Transient
import kotlinx.serialization.json.JsonObject
import kotlinx.serialization.json.contentOrNull
import kotlinx.serialization.json.jsonPrimitive
import net.aurboda.api.models.BrowserSegment

private const val TAG = "ActivityWatchSync"
private const val PREFS_NAME = "AurbodaAppPrefs"
private const val AW_SYNC_ENABLED_KEY = "activityWatchSyncEnabled"
private const val AW_BROWSER_CAPTURE_KEY = "activityWatchBrowserCapture"
private val syncLock = Mutex()
private const val AW_URL = "http://localhost:5600"
private const val HISTORY_PAGES_PER_RUN = 8
private const val AW_TIMEOUT_MS = 2000L

fun isActivityWatchSyncEnabled(context: Context): Boolean {
  val prefs = context.getSharedPreferences(PREFS_NAME, Context.MODE_PRIVATE)
  return prefs.getBoolean(AW_SYNC_ENABLED_KEY, false)
}

fun setActivityWatchSyncEnabled(
  context: Context,
  enabled: Boolean,
) {
  val prefs = context.getSharedPreferences(PREFS_NAME, Context.MODE_PRIVATE)
  prefs.edit().putBoolean(AW_SYNC_ENABLED_KEY, enabled).apply()
}

fun isActivityWatchBrowserEnabled(context: Context): Boolean {
  val prefs = context.getSharedPreferences(PREFS_NAME, Context.MODE_PRIVATE)
  return prefs.getBoolean(AW_BROWSER_CAPTURE_KEY, false)
}

fun setActivityWatchBrowserEnabled(
  context: Context,
  enabled: Boolean,
) {
  val prefs = context.getSharedPreferences(PREFS_NAME, Context.MODE_PRIVATE)
  prefs.edit().putBoolean(AW_BROWSER_CAPTURE_KEY, enabled).apply()
}

@Serializable
data class AwEvent(
  val id: Long? = null,
  val timestamp: String,
  val duration: Double,
  val data: JsonObject,
)

@Serializable
data class AurbodaAwEvent(
  val app: String,
  val duration: Double,
  val timestamp: String,
  val title: String? = null,
  val browser_segments: List<BrowserSegment>? = null,
)

@Serializable
data class AurbodaAwSyncBody(
  val device_name: String,
  val events: List<AurbodaAwEvent>,
  val is_mobile: Boolean = true,
)

@Serializable
data class AurbodaAwSyncResponse(
  val success: Boolean,
  val result: AurbodaAwSyncResult? = null,
  val error: String? = null,
  @Transient val stop: SyncStop? = null,
)

@Serializable
data class AurbodaAwSyncResult(
  val status: String,
  val records_stored: Int,
  val device_name: String,
  val error: String? = null,
)

internal fun AurbodaAwSyncResponse.rejection(): String? =
  when {
    !success -> error ?: "ActivityWatch upload failed"
    result == null -> "Missing ActivityWatch import acknowledgement"
    result.status != "success" -> result.error ?: "ActivityWatch import returned ${result.status}"
    else -> null
  }

data class ActivityWatchSyncResult(
  val available: Boolean = false,
  val bucketsFound: Int = 0,
  val historyThrough: Instant? = null,
  val lastConfirmed: Instant? = null,
  val eventsFetched: Int = 0,
  val eventsPushed: Int = 0,
  val error: String? = null,
  val stop: SyncStop? = null,
)

internal fun ActivityWatchSyncResult.progressMessage(): String = buildString {
  if (bucketsFound == 0) {
    append("No app-usage buckets found")
    return@buildString
  }
  append("$eventsPushed events acknowledged")
  historyThrough?.let { append(" · history checked through ${it.shortLocal()}") }
  lastConfirmed?.let { append(" · last upload ${it.shortLocal()}") }
}

private fun Instant.shortLocal(): String =
  DateTimeFormatter.ofLocalizedDateTime(FormatStyle.SHORT).withZone(ZoneId.systemDefault()).format(this)

private data class AwBucket(val id: String, val type: String, val hostname: String?)

private class AwLocalAuthException :
  IllegalStateException("Local ActivityWatch API key required or rejected. Check the key in ActivityWatch Sync.")

internal class AwLocalApi(private val client: HttpClient, private val key: String?) {
  suspend fun read(path: String, query: Map<String, String> = emptyMap()): String {
    val response = client.get("$AW_URL/api/0/$path") {
      if (!key.isNullOrBlank()) headers { append(HttpHeaders.Authorization, "Bearer $key") }
      for ((name, value) in query) parameter(name, value)
    }
    when (response.status) {
      HttpStatusCode.Unauthorized, HttpStatusCode.Forbidden -> throw AwLocalAuthException()
      HttpStatusCode.OK -> return response.bodyAsText()
      else -> error("ActivityWatch local API returned HTTP ${response.status.value}")
    }
  }
}

private suspend fun listBuckets(local: AwLocalApi): List<AwBucket> {
  val buckets = appJson.decodeFromString<Map<String, JsonObject>>(local.read("buckets/"))
  return buckets.map { (id, data) ->
    AwBucket(id, data["type"]?.jsonPrimitive?.contentOrNull.orEmpty(), data["hostname"]?.jsonPrimitive?.contentOrNull)
  }
    .filterNot { it.id.contains("-synced-from-") }
}

private suspend fun bucketPage(local: AwLocalApi, id: String, range: AwBisection): AwPage {
  val path = "buckets/${id.encodeURLPathPart()}/events"
  return readAwPage(range, fetch = { from, until, limit ->
    val query = buildMap {
      put("start", from.toString())
      put("end", until.toString())
      if (limit != null) put("limit", limit.toString())
    }
    appJson.decodeFromString<List<AwEvent>>(local.read(path, query))
  }, original = { eventId ->
    appJson.decodeFromString<AwEvent>(local.read("$path/$eventId"))
  })
}

suspend fun pushEventsToAurboda(
  httpClient: HttpClient,
  apiUrl: String,
  authToken: String,
  events: List<AurbodaAwEvent>,
  deviceName: String,
): AurbodaAwSyncResponse =
  try {
    val response =
      httpClient.post("$apiUrl/sync/activitywatch") {
        contentType(ContentType.Application.Json)
        headers { append(HttpHeaders.Authorization, "Bearer $authToken") }
        setBody(AurbodaAwSyncBody(device_name = deviceName, events = events))
      }
    if (response.status == HttpStatusCode.OK) {
      val body = response.bodyAsText()
      appJson.decodeFromString<AurbodaAwSyncResponse>(body)
    } else {
      val error = httpErrorOf(response)
      AurbodaAwSyncResponse(
        success = false,
        error = error.serverMessage ?: "HTTP ${response.status.value}",
        stop = error.syncStop(),
      )
    }
  } catch (e: CancellationException) {
    throw e
  } catch (e: Exception) {
    Log.e(TAG, "🚫 Error pushing AW events to Aurboda: ${e.message}")
    AurbodaAwSyncResponse(success = false, error = e.message)
  }

/** [username]: whose [authToken] it is, the account the run is for. */
suspend fun processActivityWatchSync(
  apiUrl: String,
  username: String,
  authToken: String,
  httpClient: HttpClient,
  context: Context,
): ActivityWatchSyncResult = withContext(Dispatchers.IO) {
  syncLock.withLock {
    // Keep the local key on loopback even if a system proxy is set or ActivityWatch redirects a request.
    val localClient = HttpClient(Android) {
      engine { proxy = Proxy.NO_PROXY }
      followRedirects = false
      install(HttpTimeout) {
        connectTimeoutMillis = AW_TIMEOUT_MS
        requestTimeoutMillis = 30_000
      }
    }
    try {
      val local = AwLocalApi(localClient, CredentialsManager.getActivityWatchKey(context))
      syncActivityWatch(apiUrl, username, authToken, httpClient, local, context)
    } catch (e: AwLocalAuthException) {
      Log.w(TAG, e.message.orEmpty())
      ActivityWatchSyncResult(available = true, error = e.message)
    } finally {
      localClient.close()
    }
  }
}

private class UploadFailure(val stop: SyncStop?, message: String) : Exception(message)

private class AwUpload(
  val httpClient: HttpClient,
  val apiUrl: String,
  val authToken: String,
  val local: AwLocalApi,
  val prefs: SharedPreferences,
  val confirmedKey: String,
  var confirmed: Instant?,
  val browser: Boolean,
) {
  var fetched = 0
  var pushed = 0
}

private class AwBucketUpload(
  val id: String,
  val webBucketIds: List<String>,
  val acknowledgedKey: String,
  var acknowledged: AwEventIdentity?,
) {
  var newestStart: Instant? = null
}

internal fun awUploadEvents(
  events: List<AwEvent>,
  tabs: List<AwEvent>,
  acknowledged: AwEventIdentity?,
  browser: Boolean,
): List<Pair<AwEvent, AurbodaAwEvent>> {
  if (!browser) {
    return events.filterNot { awAlreadyAcknowledged(it, acknowledged) }.mapNotNull { event ->
      val app = event.data["app"]?.jsonPrimitive?.contentOrNull ?: return@mapNotNull null
      event to AurbodaAwEvent(app, event.duration, event.timestamp, event.data["title"]?.jsonPrimitive?.contentOrNull)
    }
  }
  val tabsByApp = tabs.distinct().groupBy { it.field("browser") }
  return events.mapNotNull { event ->
    val enriched = enrichAwEvent(event, tabsByApp[event.packageName()].orEmpty()) ?: return@mapNotNull null
    // Tab details can arrive after the foreground event was acknowledged.
    if (enriched.browser_segments == null && awAlreadyAcknowledged(event, acknowledged)) return@mapNotNull null
    event to enriched
  }
}

private suspend fun sendAwPage(upload: AwUpload, bucket: AwBucketUpload, range: AwBisection): AwBisection {
  val page = bucketPage(upload.local, bucket.id, range)
  upload.fetched += page.events.size
  page.events.maxOfOrNull { it.startInstant() }?.let { newest ->
    bucket.newestStart = bucket.newestStart?.let { maxOf(it, newest) } ?: newest
  }
  val tabs = mutableListOf<AwEvent>()
  if (bucket.webBucketIds.isNotEmpty() && page.events.isNotEmpty()) {
    val from = page.events.minOf { it.startInstant() }
    val until = page.events.maxOf { it.endInstant() }
    for (watcherId in bucket.webBucketIds) {
      var remaining = awBisection(from, until)
      while (!remaining.done) {
        val next = bucketPage(upload.local, watcherId, remaining)
        tabs.addAll(next.events)
        remaining = next.rest
      }
    }
  }
  val events = awUploadEvents(page.events, tabs, bucket.acknowledged, upload.browser)
  for (chunk in events.chunked(500)) {
    val response = pushEventsToAurboda(
      upload.httpClient, upload.apiUrl, upload.authToken, chunk.map { it.second }, android.os.Build.MODEL,
    )
    val rejected = response.rejection()
    if (rejected != null) throw UploadFailure(response.stop, rejected)
    upload.pushed += chunk.size
    val now = Instant.now()
    upload.confirmed = now
    val newest = awNewestAcknowledged(bucket.acknowledged, chunk.map { it.first })
    bucket.acknowledged = newest
    upload.prefs.edit()
      .putString(upload.confirmedKey, now.toString())
      .putString(bucket.acknowledgedKey, newest?.encoded())
      .apply()
  }
  return page.rest
}

private suspend fun syncAwBucket(
  upload: AwUpload,
  bucketId: String,
  webBucketIds: List<String>,
  prefix: String,
  recent: Instant,
  until: Instant,
): Instant {
  val acknowledgedKey = "${prefix}newest/$bucketId"
  val acknowledged = awEventIdentityOf(upload.prefs.getString(acknowledgedKey, null))
  val bucket = AwBucketUpload(bucketId, webBucketIds, acknowledgedKey, acknowledged)
  val key = "${prefix}cursor/$bucketId"
  val runStart = awStartCursor(upload.prefs.getString(key, null))
  // Refresh recent heartbeats even while an older import is catching up.
  var live = awBisection(recent, until)
  while (!live.done) live = sendAwPage(upload, bucket, live)
  var history = awBisection(runStart, recent)
  var pages = 0
  while (!history.done && pages++ < HISTORY_PAGES_PER_RUN) {
    history = sendAwPage(upload, bucket, history)
    upload.prefs.edit().putString(key, history.start.toString()).apply()
  }
  val cursor = awCursorAfterRun(history.start, recent, bucket.newestStart, runStart)
  upload.prefs.edit().putString(key, cursor.toString()).apply()
  return cursor
}

private suspend fun syncActivityWatch(
  apiUrl: String,
  username: String,
  authToken: String,
  httpClient: HttpClient,
  local: AwLocalApi,
  context: Context,
): ActivityWatchSyncResult {
  val prefs = context.getSharedPreferences(PREFS_NAME, Context.MODE_PRIVATE)
  val credentials = CredentialsManager.getCredentials(context)
  if (credentials == null || credentials.apiUrl != apiUrl || credentials.username != username) {
    return ActivityWatchSyncResult(error = "Sign-in changed. Run sync again for the current account.")
  }
  val browser = isActivityWatchBrowserEnabled(context)
  val prefix = "${awHistoryPrefix(browser)}$apiUrl/$username/"
  val confirmedKey = "${prefix}last_confirmed"
  val upload = AwUpload(
    httpClient, apiUrl, authToken, local, prefs, confirmedKey,
    confirmed = prefs.getString(confirmedKey, null)?.let(Instant::parse),
    browser = browser,
  )
  var bucketCount = 0
  var historyThrough: Instant? = null
  fun result(error: String? = null, stop: SyncStop? = null) = ActivityWatchSyncResult(
    available = true, bucketsFound = bucketCount, eventsFetched = upload.fetched, eventsPushed = upload.pushed,
    historyThrough = historyThrough, lastConfirmed = upload.confirmed, error = error, stop = stop,
  )

  try {
    local.read("info")
  } catch (e: AwLocalAuthException) {
    throw e
  } catch (e: CancellationException) {
    throw e
  } catch (_: Exception) {
    return ActivityWatchSyncResult(available = false)
  }

  try {
    val buckets = listBuckets(local)
    val apps = buckets.filter { it.type == "currentwindow" || it.id.startsWith("aw-android-appevents") }
    bucketCount = apps.size
    val until = Instant.now().minusSeconds(30)
    val recent = until.minusSeconds(30 * 60)
    for (bucket in apps) {
      val webBucketIds =
        if (browser) buckets.filter { it.type == "web.tab.current" && it.hostname == bucket.hostname }.map { it.id }
        else emptyList()
      val cursor = syncAwBucket(upload, bucket.id, webBucketIds, prefix, recent, until)
      historyThrough = historyThrough?.let { minOf(it, cursor) } ?: cursor
    }
    return result()
  } catch (e: CancellationException) {
    throw e
  } catch (e: AwLocalAuthException) {
    throw e
  } catch (e: UploadFailure) {
    return result(e.message, e.stop)
  } catch (e: java.net.ConnectException) {
    return result("Cannot connect to ActivityWatch on this phone. Start ActivityWatch and enable its local API.")
  } catch (e: Exception) {
    return result(e.message ?: "Unable to read ActivityWatch")
  }
}
