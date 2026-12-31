package net.aurboda

import android.content.Context
import android.content.SharedPreferences
import android.util.Log
import kotlinx.serialization.Serializable
import kotlinx.serialization.encodeToString
import kotlinx.serialization.json.JsonObject
import java.util.UUID

private const val TAG = "PendingDataStore"
private const val PREFS_NAME = "PendingDataStore"
private const val ENTRIES_KEY = "pending_entries"

@Serializable
data class PendingActivityPayload(
    val activity_type: String,
    val start_time: String,
    val end_time: String? = null,
    val title: String? = null,
    val notes: String? = null,
    val data: JsonObject? = null,
    val people: List<String>? = null,
    val comment: String? = null,
    val created_activity_id: String? = null,
)

@Serializable
data class PendingMetricPayload(
    val metric: String,
    val value: Double,
    val time: String,
    val unit: String? = null,
)

@Serializable
sealed class PendingPayload {
    @Serializable
    @kotlinx.serialization.SerialName("activity")
    data class Activity(val payload: PendingActivityPayload) : PendingPayload()

    @Serializable
    @kotlinx.serialization.SerialName("metric")
    data class Metric(val payload: PendingMetricPayload) : PendingPayload()
}

@Serializable
data class PendingEntry(
    val id: String = UUID.randomUUID().toString(),
    val data: PendingPayload,
    val created_at: String,
    val fail_count: Int = 0,
    val last_error: String? = null,
    /** The server refused the entry itself (see [isPermanentRefusal]): a sync no longer sends it until it is edited. */
    val refused: Boolean = false,
    /** The only account it is shown to and sent for. Null in one an older version queued, until [claimUnnamedEntries]. */
    val account: AccountName?,
)

/** Guards every read-modify-write of the queue, and [claimedEntryIds]: the UI, the sync worker and the sensor service all write. */
private val queueLock = Any()

/** The entries being sent right now, so that no two senders send one entry at once. */
private val claimedEntryIds = mutableSetOf<String>()

private fun changePendingEntries(
    context: Context,
    change: (List<PendingEntry>) -> List<PendingEntry>,
): List<PendingEntry> =
    synchronized(queueLock) {
        change(getPendingEntries(context)).also { savePendingEntries(context, it) }
    }

/** False when another sender holds the entry. */
fun claimPendingEntry(id: String): Boolean = synchronized(queueLock) { claimedEntryIds.add(id) }

fun releasePendingEntry(id: String) {
    synchronized(queueLock) { claimedEntryIds.remove(id) }
}

/**
 * Runs [send] on the entry as it is queued once claimed, since the sender that held it before may
 * have sent, removed or changed it. Null, with nothing sent, when it is claimed or gone.
 */
suspend inline fun <T> sendingPendingEntry(context: Context, id: String, send: (PendingEntry) -> T): T? {
    if (!claimPendingEntry(id)) return null
    try {
        return getPendingEntries(context).find { it.id == id }?.let { send(it) }
    } finally {
        releasePendingEntry(id)
    }
}

/** With [claim] the caller sends the entry itself, and must release it. */
fun addPendingEntry(context: Context, entry: PendingEntry, claim: Boolean = false) {
    val entries = synchronized(queueLock) {
        if (claim) claimPendingEntry(entry.id)
        changePendingEntries(context) { it + entry }
    }
    Log.d(TAG, "Added pending entry ${entry.id}, total: ${entries.size}")
}

fun getPendingEntries(context: Context): List<PendingEntry> {
    val prefs = context.getSharedPreferences(PREFS_NAME, Context.MODE_PRIVATE)
    val json = prefs.getString(ENTRIES_KEY, null) ?: return emptyList()
    return try {
        appJson.decodeFromString<List<PendingEntry>>(json)
    } catch (e: Exception) {
        Log.e(TAG, "Failed to decode pending entries", e)
        emptyList()
    }
}

fun getPendingEntries(context: Context, account: AccountName): List<PendingEntry> =
    getPendingEntries(context).filter { it.account == account }

/** Gives the entries of a version that did not name the account to [account], which is asked for only when there are any. */
fun claimUnnamedEntries(context: Context, account: () -> AccountName?) {
    if (getPendingEntries(context).none { it.account == null }) return
    val owner = account() ?: return
    changePendingEntries(context) { queued -> queued.map { if (it.account == null) it.copy(account = owner) else it } }
}

/**
 * Calls [onChange] on the main thread whenever the queue is written (a submit, Retry, a sync in
 * this process); returns the call that stops it. The returned lambda holds the listener:
 * SharedPreferences keeps listeners only weakly.
 */
fun observePendingEntries(context: Context, onChange: () -> Unit): () -> Unit {
    val prefs = context.getSharedPreferences(PREFS_NAME, Context.MODE_PRIVATE)
    val listener = SharedPreferences.OnSharedPreferenceChangeListener { _, key -> if (key == ENTRIES_KEY) onChange() }
    prefs.registerOnSharedPreferenceChangeListener(listener)
    return { prefs.unregisterOnSharedPreferenceChangeListener(listener) }
}

fun removePendingEntry(context: Context, id: String) {
    val entries = changePendingEntries(context) { queued -> queued.filter { it.id != id } }
    Log.d(TAG, "Removed pending entry $id, remaining: ${entries.size}")
}

/**
 * What waits on this phone for an account that is not signed in; [count] is of the Add tab's entries and the timers. With
 * nothing that waits there are only settings of home-screen widgets.
 */
data class WaitingEntries(val account: AccountName, val count: Int, val sensorReadings: Int = 0) {
    val total: Int get() = count + sensorReadings
}

/** [timers] names an account for each timer that waits. */
fun waitingForOthers(
    entries: List<PendingEntry>,
    timers: List<AccountName>,
    sensorReadings: Map<AccountName, Int>,
    account: AccountName,
): List<WaitingEntries> {
    val counts = (entries.mapNotNull { it.account } + timers).groupingBy { it }.eachCount()
    return (counts.keys + sensorReadings.keys - account).map { WaitingEntries(it, counts[it] ?: 0, sensorReadings[it] ?: 0) }
}

fun waitingEntriesText(waiting: WaitingEntries): String {
    val username = waiting.account.username
    val owner = "$username on ${waiting.account.server_url.removePrefix("https://")}"
    val what = listOfNotNull(
        countText(waiting.count, "entry", "entries"),
        countText(waiting.sensorReadings, "sensor reading", "sensor readings"),
    ).joinToString(" and ")
    return when (waiting.total) {
        0 -> "The widget settings of $owner are still on this phone."
        1 -> "$what waits for $owner. It can be sent once $username signs in there on this phone."
        else -> "$what wait for $owner. They can be sent once $username signs in there on this phone."
    }
}

private fun countText(count: Int, one: String, many: String): String? =
    when (count) {
        0 -> null
        1 -> "1 $one"
        else -> "$count $many"
    }

/** For an account whose server got another address. One being sent stays with the account it is sent for. */
fun movePendingEntries(context: Context, from: AccountName, to: AccountName) {
    changePendingEntries(context) { queued ->
        queued.map { if (it.account == from && it.id !in claimedEntryIds) it.copy(account = to) else it }
    }
}

fun removePendingEntriesOf(context: Context, account: AccountName) {
    changePendingEntries(context) { queued -> queued.filter { it.account != account } }
}

fun PendingEntry.hasCreatedActivity(): Boolean =
    (data as? PendingPayload.Activity)?.payload?.created_activity_id != null

/**
 * An edited entry is a new create to the server, so it gets a new id: the old one may name an
 * activity whose answer was lost, or one deleted since, and a create with it would not carry the
 * edit. False, with nothing changed, for an entry that is being sent, whose activity exists, or
 * that is gone.
 */
fun editPendingEntry(context: Context, id: String, edit: (PendingEntry) -> PendingEntry): Boolean {
    val edited = synchronized(queueLock) {
        val editable = id !in claimedEntryIds &&
            getPendingEntries(context).any { it.id == id && !it.hasCreatedActivity() }
        if (editable) {
            changePendingEntries(context) { queued ->
                queued.map { if (it.id == id) edit(it).copy(id = UUID.randomUUID().toString()) else it }
            }
        }
        editable
    }
    if (edited) Log.d(TAG, "Edited pending entry $id")
    return edited
}

fun PendingEntry.withCreatedActivityId(activityId: String): PendingEntry =
    when (val payload = data) {
        is PendingPayload.Activity ->
            copy(data = PendingPayload.Activity(payload.payload.copy(created_activity_id = activityId)))
        is PendingPayload.Metric -> this
    }

/** Kept before the comment is posted, so a retry after any failure posts only the comment. */
fun recordCreatedActivity(context: Context, id: String, activityId: String) {
    changePendingEntries(context) { queued ->
        queued.map { if (it.id == id) it.withCreatedActivityId(activityId) else it }
    }
}

/**
 * A failed attempt without a status (offline) says nothing about the entry, so one the server
 * refused before keeps that verdict and its reason.
 */
fun PendingEntry.failedWith(error: String, statusCode: Int?): PendingEntry =
    if (refused && statusCode == null) {
        copy(fail_count = fail_count + 1)
    } else {
        copy(fail_count = fail_count + 1, last_error = error, refused = isPermanentRefusal(statusCode))
    }

fun markPendingEntryFailed(context: Context, id: String, error: String, statusCode: Int? = null) {
    changePendingEntries(context) { queued ->
        queued.map { if (it.id == id) it.failedWith(error, statusCode) else it }
    }
    Log.d(TAG, "Marked pending entry $id as failed (error: $error, status: $statusCode)")
}

/** The entries a sync sends, and how many it leaves for the user because the server refused them. */
data class PendingQueue(val toSend: List<PendingEntry>, val refused: Int)

fun pendingQueueOf(entries: List<PendingEntry>): PendingQueue {
    val (refused, toSend) = entries.partition { it.refused }
    return PendingQueue(toSend = toSend, refused = refused.size)
}

/** The pending-data stage's message when a sync has nothing to send. */
fun idlePendingDataMessage(refused: Int): String =
    when (refused) {
        0 -> "No queued entries"
        1 -> "1 entry needs attention"
        else -> "$refused entries need attention"
    }

private fun savePendingEntries(context: Context, entries: List<PendingEntry>) {
    val prefs = context.getSharedPreferences(PREFS_NAME, Context.MODE_PRIVATE)
    prefs.edit().putString(ENTRIES_KEY, appJson.encodeToString(entries)).apply()
}

/** Which cached "in use" lists a flush of `sent` made stale, judged as the Add tab does when online. */
data class CatalogAdoptions(val activityTypes: Boolean, val metrics: Boolean)

fun catalogAdoptions(
    sent: List<PendingPayload>,
    activityTypes: List<ActivityTypeDefinition>,
    activityTypeCatalog: List<CatalogActivityType>,
    metricCatalog: List<CatalogMetric>,
): CatalogAdoptions = CatalogAdoptions(
    activityTypes = sent.filterIsInstance<PendingPayload.Activity>().any { entry ->
        val type = entry.payload.activity_type
        activityTypes.none { it.name == type } && activityTypeCatalog.any { it.name == type }
    },
    metrics = sent.filterIsInstance<PendingPayload.Metric>().any { entry ->
        metricCatalog.find { it.name == entry.payload.metric }?.inUse == false
    },
)
