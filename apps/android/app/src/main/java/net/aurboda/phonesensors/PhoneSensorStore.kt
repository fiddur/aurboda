package net.aurboda.phonesensors

import android.content.Context
import android.content.SharedPreferences
import android.util.Log
import kotlinx.coroutines.flow.MutableStateFlow
import kotlinx.coroutines.flow.update
import kotlinx.serialization.builtins.ListSerializer
import kotlinx.serialization.builtins.MapSerializer
import kotlinx.serialization.builtins.serializer
import net.aurboda.AccountName
import net.aurboda.accountOf
import net.aurboda.appJson
import net.aurboda.nameOf

private const val TAG = "PhoneSensorStore"
private const val PREFS_NAME = "PhoneSensors"
private const val SETTINGS_KEY = "settings"
private const val QUEUE_KEY = "queue"
private const val LATEST_KEY = "latest"

data class PhoneSensorSnapshot(
  val settings: PhoneSensorSettings = PhoneSensorSettings(),
  /** Whose [latest] and [queued] are. */
  val account: AccountName? = null,
  val latest: Map<String, PhoneSensorReading> = emptyMap(),
  val queued: Int = 0,
  val loaded: Boolean = false,
  val soundActive: Boolean = false,
)

/** Another account's readings are not shown, also in the moment before [refreshPhoneSensorState]. */
fun PhoneSensorSnapshot.of(account: AccountName): PhoneSensorSnapshot =
  if (this.account == account) this else copy(latest = emptyMap(), queued = 0)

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

/**
 * Each account's readings are under `<server>/<user>/<key>`. Under the key alone are those of nobody known yet, and an
 * older version's, until [movePhoneSensorReadings] gives them to an account.
 */
private fun keyOf(
  account: AccountName?,
  key: String,
): String = if (account == null) key else "${nameOf(account)}/$key"

fun loadPhoneSensorQueue(
  context: Context,
  account: AccountName?,
): List<PhoneSensorReading> =
  decodeOr(emptyList(), "queue") {
    prefs(context).getString(keyOf(account, QUEUE_KEY), null)?.let { appJson.decodeFromString(queueSerializer, it) }
  }

private fun loadLatestReadings(
  context: Context,
  account: AccountName?,
): Map<String, PhoneSensorReading> =
  decodeOr(emptyMap(), "latest readings") {
    prefs(context).getString(keyOf(account, LATEST_KEY), null)?.let { appJson.decodeFromString(latestSerializer, it) }
  }

private fun saveReadings(
  context: Context,
  account: AccountName?,
  queue: List<PhoneSensorReading>,
  latest: Map<String, PhoneSensorReading>,
  also: SharedPreferences.Editor.() -> Unit = {},
) {
  prefs(context)
    .edit()
    .putString(keyOf(account, QUEUE_KEY), appJson.encodeToString(queueSerializer, queue))
    .putString(keyOf(account, LATEST_KEY), appJson.encodeToString(latestSerializer, latest))
    .apply(also)
    .apply()
  phoneSensorState.update { if (it.account == account) it.copy(latest = latest, queued = queue.size) else it }
}

private fun SharedPreferences.Editor.removeReadings(account: AccountName?) {
  remove(keyOf(account, QUEUE_KEY))
  remove(keyOf(account, LATEST_KEY))
}

fun addPhoneSensorReadings(
  context: Context,
  account: AccountName?,
  readings: List<PhoneSensorReading>,
) = synchronized(queueLock) {
  val queue = appendCapped(loadPhoneSensorQueue(context, account), readings)
  saveReadings(context, account, queue, loadLatestReadings(context, account) + readings.associateBy { it.metric })
}

/** Finds them by what they are, not by their number: the queue may have changed while they were sent. */
fun removeSentPhoneSensorReadings(
  context: Context,
  account: AccountName,
  sent: Set<PhoneSensorReading>,
) = synchronized(queueLock) {
  saveReadings(context, account, loadPhoneSensorQueue(context, account) - sent, loadLatestReadings(context, account))
}

/** Gives [to] what is kept for [from] or, with null, what names no account. */
fun movePhoneSensorReadings(
  context: Context,
  from: AccountName?,
  to: AccountName,
) = synchronized(queueLock) {
  if (from != to && listOf(QUEUE_KEY, LATEST_KEY).any { prefs(context).contains(keyOf(from, it)) }) {
    val queue = loadPhoneSensorQueue(context, from) + loadPhoneSensorQueue(context, to)
    val latest = loadLatestReadings(context, from).values + loadLatestReadings(context, to).values
    saveReadings(
      context,
      to,
      appendCapped(emptyList(), queue.sortedBy { it.time }),
      latest.sortedBy { it.time }.associateBy { it.metric },
    ) { removeReadings(from) }
  }
}

fun removePhoneSensorReadings(
  context: Context,
  account: AccountName,
) = synchronized(queueLock) {
  prefs(context).edit().apply { removeReadings(account) }.apply()
}

/** How many readings wait to be sent, for each account that has any. */
fun waitingPhoneSensorReadings(context: Context): Map<AccountName, Int> =
  prefs(context)
    .all.keys
    .filter { it.endsWith("/$QUEUE_KEY") }
    .map { accountOf(it.removeSuffix("/$QUEUE_KEY")) }
    .associateWith { loadPhoneSensorQueue(context, it).size }
    .filterValues { it > 0 }

/** Reads the settings, and the readings of [account], which the state follows from then on. */
fun refreshPhoneSensorState(
  context: Context,
  account: AccountName,
) {
  synchronized(queueLock) {
    val settings = loadPhoneSensorSettings(context)
    val latest = loadLatestReadings(context, account)
    val queued = loadPhoneSensorQueue(context, account).size
    phoneSensorState.update { it.copy(settings = settings, account = account, latest = latest, queued = queued, loaded = true) }
  }
}

fun publishPhoneSoundActive(active: Boolean) {
  phoneSensorState.update { it.copy(soundActive = active) }
}
