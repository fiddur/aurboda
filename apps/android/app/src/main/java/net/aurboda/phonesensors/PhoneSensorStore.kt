package net.aurboda.phonesensors

import android.content.Context
import android.util.Log
import kotlinx.coroutines.flow.MutableStateFlow
import kotlinx.coroutines.flow.update
import kotlinx.serialization.builtins.ListSerializer
import kotlinx.serialization.builtins.MapSerializer
import kotlinx.serialization.builtins.serializer
import net.aurboda.appJson

private const val TAG = "PhoneSensorStore"
private const val PREFS_NAME = "PhoneSensors"
private const val SETTINGS_KEY = "settings"
private const val QUEUE_KEY = "queue"
private const val LATEST_KEY = "latest"

data class PhoneSensorSnapshot(
  val settings: PhoneSensorSettings = PhoneSensorSettings(),
  val latest: Map<String, PhoneSensorReading> = emptyMap(),
  val queued: Int = 0,
  val loaded: Boolean = false,
  val soundActive: Boolean = false,
)

val phoneSensorState: MutableStateFlow<PhoneSensorSnapshot> = MutableStateFlow(PhoneSensorSnapshot())

private val queueLock = Any()

private val queueSerializer = ListSerializer(PhoneSensorReading.serializer())

private val latestSerializer = MapSerializer(String.serializer(), PhoneSensorReading.serializer())

private fun prefs(context: Context) = context.applicationContext.getSharedPreferences(PREFS_NAME, Context.MODE_PRIVATE)

private inline fun <T> decodeOr(
  default: T,
  what: String,
  decode: () -> T?,
): T =
  try {
    decode() ?: default
  } catch (e: Exception) {
    Log.e(TAG, "Failed to decode $what", e)
    default
  }

fun loadPhoneSensorSettings(context: Context): PhoneSensorSettings =
  decodeOr(PhoneSensorSettings(), "settings") {
    prefs(context).getString(SETTINGS_KEY, null)?.let { appJson.decodeFromString(PhoneSensorSettings.serializer(), it) }
  }

fun savePhoneSensorSettings(
  context: Context,
  settings: PhoneSensorSettings,
) {
  prefs(context).edit().putString(SETTINGS_KEY, appJson.encodeToString(PhoneSensorSettings.serializer(), settings)).apply()
  phoneSensorState.update { it.copy(settings = settings) }
}

fun loadPhoneSensorQueue(context: Context): List<PhoneSensorReading> =
  decodeOr(emptyList(), "queue") {
    prefs(context).getString(QUEUE_KEY, null)?.let { appJson.decodeFromString(queueSerializer, it) }
  }

/** Read-modify-write of the queue under the one lock the service and the UI share. */
fun updatePhoneSensorQueue(
  context: Context,
  update: (List<PhoneSensorReading>) -> List<PhoneSensorReading>,
): List<PhoneSensorReading> =
  synchronized(queueLock) {
    val updated = update(loadPhoneSensorQueue(context))
    writeQueue(context, updated)
    updated
  }

private fun writeQueue(
  context: Context,
  queue: List<PhoneSensorReading>,
) {
  prefs(context).edit().putString(QUEUE_KEY, appJson.encodeToString(queueSerializer, queue)).apply()
  phoneSensorState.update { it.copy(queued = queue.size) }
}

fun loadLatestPhoneSensorReadings(context: Context): Map<String, PhoneSensorReading> =
  decodeOr(emptyMap(), "latest readings") {
    prefs(context).getString(LATEST_KEY, null)?.let { appJson.decodeFromString(latestSerializer, it) }
  }

fun saveLatestPhoneSensorReadings(
  context: Context,
  latest: Map<String, PhoneSensorReading>,
) {
  prefs(context).edit().putString(LATEST_KEY, appJson.encodeToString(latestSerializer, latest)).apply()
  phoneSensorState.update { it.copy(latest = latest) }
}

fun refreshPhoneSensorState(context: Context) {
  val settings = loadPhoneSensorSettings(context)
  val latest = loadLatestPhoneSensorReadings(context)
  val queued = loadPhoneSensorQueue(context).size
  phoneSensorState.update { it.copy(settings = settings, latest = latest, queued = queued, loaded = true) }
}

fun publishPhoneSoundActive(active: Boolean) {
  phoneSensorState.update { it.copy(soundActive = active) }
}
