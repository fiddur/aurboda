package net.aurboda

import android.content.Context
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
import kotlinx.coroutines.CancellationException
import kotlinx.serialization.Serializable
import kotlinx.serialization.Transient
import kotlinx.serialization.json.JsonObject
import kotlinx.serialization.json.contentOrNull
import kotlinx.serialization.json.jsonPrimitive
import java.net.Proxy

private const val TAG = "ActivityWatchSync"
private const val PREFS_NAME = "AurbodaAppPrefs"
private const val AW_SYNC_ENABLED_KEY = "activityWatchSyncEnabled"
private const val AW_LAST_SYNC_PREFIX = "aw_last_sync_"
private const val AW_URL = "http://localhost:5600"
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

private fun getLastSyncTime(
  context: Context,
  bucketId: String,
): String? {
  val prefs = context.getSharedPreferences(PREFS_NAME, Context.MODE_PRIVATE)
  return prefs.getString("$AW_LAST_SYNC_PREFIX$bucketId", null)
}

private fun setLastSyncTime(
  context: Context,
  bucketId: String,
  timestamp: String,
) {
  val prefs = context.getSharedPreferences(PREFS_NAME, Context.MODE_PRIVATE)
  prefs.edit().putString("$AW_LAST_SYNC_PREFIX$bucketId", timestamp).apply()
}

@Serializable
data class AwEvent(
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
  val eventsFetched: Int = 0,
  val eventsPushed: Int = 0,
  val error: String? = null,
  val stop: SyncStop? = null,
)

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

private suspend fun checkActivityWatchAvailable(local: AwLocalApi): Boolean =
  try {
    local.read("info")
    true
  } catch (e: AwLocalAuthException) {
    throw e
  } catch (e: CancellationException) {
    throw e
  } catch (_: Exception) {
    false
  }

/**
 * Desktop: type == "currentwindow" (aw-watcher-window)
 * Android: bucket ID starts with "aw-android-appevents"
 */
private suspend fun fetchAppEventBuckets(local: AwLocalApi): List<Pair<String, String>> =
  try {
    val buckets = appJson.decodeFromString<Map<String, JsonObject>>(local.read("buckets/"))

    buckets.entries
      .filter { (id, bucket) ->
        val type = bucket["type"]?.jsonPrimitive?.contentOrNull
        type == "currentwindow" || id.startsWith("aw-android-appevents")
      }.map { (id, bucket) ->
        val type = bucket["type"]?.jsonPrimitive?.contentOrNull ?: "unknown"
        id to type
      }
  } catch (e: AwLocalAuthException) {
    throw e
  } catch (e: CancellationException) {
    throw e
  } catch (e: Exception) {
    Log.e(TAG, "🚫 Error fetching AW buckets: ${e.message}")
    emptyList()
  }

private suspend fun fetchBucketEvents(
  local: AwLocalApi,
  bucketId: String,
  since: String?,
): List<AwEvent> =
  try {
    val query = buildMap {
      put("limit", "500")
      if (since != null) put("start", since)
    }
    appJson.decodeFromString<List<AwEvent>>(local.read("buckets/${bucketId.encodeURLPathPart()}/events", query))
  } catch (e: AwLocalAuthException) {
    throw e
  } catch (e: CancellationException) {
    throw e
  } catch (e: Exception) {
    Log.e(TAG, "🚫 Error fetching events from $bucketId: ${e.message}")
    emptyList()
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
  } catch (e: Exception) {
    Log.e(TAG, "🚫 Error pushing AW events to Aurboda: ${e.message}")
    AurbodaAwSyncResponse(success = false, error = e.message)
  }

suspend fun processActivityWatchSync(
  apiUrl: String,
  authToken: String,
  httpClient: HttpClient,
  context: Context,
): ActivityWatchSyncResult {
  // Keep the local key on loopback even if a system proxy is set or ActivityWatch redirects a request.
  val localClient = HttpClient(Android) {
    engine { proxy = Proxy.NO_PROXY }
    followRedirects = false
    install(HttpTimeout) {
      connectTimeoutMillis = AW_TIMEOUT_MS
      requestTimeoutMillis = 30_000
    }
  }
  return try {
    val local = AwLocalApi(localClient, CredentialsManager.getActivityWatchKey(context))
    syncActivityWatch(apiUrl, authToken, httpClient, local, context)
  } catch (e: AwLocalAuthException) {
    Log.w(TAG, e.message.orEmpty())
    ActivityWatchSyncResult(available = true, error = e.message)
  } finally {
    localClient.close()
  }
}

private suspend fun syncActivityWatch(
  apiUrl: String,
  authToken: String,
  httpClient: HttpClient,
  local: AwLocalApi,
  context: Context,
): ActivityWatchSyncResult {
  if (!checkActivityWatchAvailable(local)) {
    return ActivityWatchSyncResult(available = false)
  }
  Log.d(TAG, "📱 ActivityWatch detected, starting sync")

  val buckets = fetchAppEventBuckets(local)
  if (buckets.isEmpty()) {
    Log.d(TAG, "📱 No app-usage buckets found")
    return ActivityWatchSyncResult(available = true, bucketsFound = 0)
  }
  Log.d(TAG, "📱 Found ${buckets.size} app-usage bucket(s)")

  val deviceName = android.os.Build.MODEL
  var totalFetched = 0
  var totalPushed = 0

  for ((bucketId, _) in buckets) {
    val since = getLastSyncTime(context, bucketId)
    val events = fetchBucketEvents(local, bucketId, since)
    if (events.isEmpty()) {
      Log.d(TAG, "📱 No new events in $bucketId")
      continue
    }

    totalFetched += events.size
    Log.d(TAG, "📱 Fetched ${events.size} events from $bucketId")

    val aurbodaEvents =
      events.mapNotNull { event ->
        val app = event.data["app"]?.jsonPrimitive?.contentOrNull
        if (app == null) {
          Log.w(TAG, "⚠️ Skipping event without 'app' field: ${event.data.keys}")
          return@mapNotNull null
        }
        val title = event.data["title"]?.jsonPrimitive?.contentOrNull
        AurbodaAwEvent(
          app = app,
          duration = event.duration,
          timestamp = event.timestamp,
          title = title,
        )
      }

    if (aurbodaEvents.isEmpty()) continue

    // Push in chunks of 500 to avoid oversized payloads
    for (chunk in aurbodaEvents.chunked(500)) {
      val response = pushEventsToAurboda(httpClient, apiUrl, authToken, chunk, deviceName)
      val rejected = response.rejection()
      if (rejected == null) {
        totalPushed += chunk.size
        Log.d(TAG, "✅ Pushed ${chunk.size} events from $bucketId")
      } else {
        Log.e(TAG, "🚫 Failed to push events from $bucketId: ${rejected}")
        return ActivityWatchSyncResult(
          available = true,
          bucketsFound = buckets.size,
          eventsFetched = totalFetched,
          eventsPushed = totalPushed,
          error = rejected,
          stop = response.stop,
        )
      }
    }

    val latestTimestamp = events.maxByOrNull { it.timestamp }?.timestamp
    if (latestTimestamp != null) {
      setLastSyncTime(context, bucketId, latestTimestamp)
    }
  }

  if (totalFetched > 0) {
    Log.d(TAG, "✅ ActivityWatch sync complete: $totalPushed events pushed")
  }

  return ActivityWatchSyncResult(
    available = true,
    bucketsFound = buckets.size,
    eventsFetched = totalFetched,
    eventsPushed = totalPushed,
  )
}
