package net.aurboda.widget

import android.content.Context
import android.content.SharedPreferences
import android.util.Log
import kotlinx.serialization.encodeToString
import net.aurboda.appJson

private const val TAG = "ActivityTimerStore"
private const val PREFS_NAME = "activity_timers"
private const val TIMERS_KEY = "timers"
private const val TOTALS_KEY = "totals"
private const val CONFIG_PREFIX = "config_"
private const val LAST_PREFIX = "last_"

/** Everything the timer widgets keep, read at once. [lasts] is each widget's last result. */
data class TimerStoreState(
    val records: List<TimerRecord>,
    val lasts: Map<Int, TimerRecord>,
    val configs: Map<Int, TimerWidgetConfig>,
    val totals: TimerTotals?,
)

/**
 * The timer widgets' state in the `activity_timers` SharedPreferences: `config_<widgetId>`, the `timers` list,
 * `last_<widgetId>` and the cached `totals`, all JSON. The receiver, the trampoline and the worker run in one
 * process; every read-modify-write holds [lock] and commits.
 */
object ActivityTimerStore {
    private val lock = Any()

    private fun prefs(context: Context): SharedPreferences = context.getSharedPreferences(PREFS_NAME, Context.MODE_PRIVATE)

    fun read(context: Context): TimerStoreState =
        synchronized(lock) {
            val prefs = prefs(context)
            TimerStoreState(readRecords(prefs), readLasts(prefs), readConfigs(prefs), decode<TimerTotals>(prefs.getString(TOTALS_KEY, null)))
        }

    fun records(context: Context): List<TimerRecord> = synchronized(lock) { readRecords(prefs(context)) }

    fun config(context: Context, widgetId: Int): TimerWidgetConfig? =
        decode<TimerWidgetConfig>(prefs(context).getString(CONFIG_PREFIX + widgetId, null))

    fun saveConfig(context: Context, config: TimerWidgetConfig) {
        synchronized(lock) {
            prefs(context).edit().putString(CONFIG_PREFIX + config.widget_id, appJson.encodeToString(config)).commit()
        }
    }

    fun saveTotals(context: Context, totals: TimerTotals) {
        synchronized(lock) { prefs(context).edit().putString(TOTALS_KEY, appJson.encodeToString(totals)).commit() }
    }

    /** The record [id] in the list or among the last results. */
    fun find(context: Context, id: String): TimerRecord? =
        synchronized(lock) {
            val prefs = prefs(context)
            readRecords(prefs).find { it.id == id } ?: readLasts(prefs).values.find { it.id == id }
        }

    /** Applies a tap to the records under the lock; see [TimerTap.clearLast]. */
    fun tap(context: Context, change: (records: List<TimerRecord>, lasts: Map<Int, TimerRecord>) -> TimerTap): TimerTap =
        edit(context) { records, lasts, setLast ->
            val tap = change(records, lasts)
            if (tap.clearLast) tap.record?.let { setLast(it.widget_id, null) }
            tap.records to tap
        }

    /** Stores one step of a sync pass onto the current records. */
    fun applySyncStep(context: Context, step: TimerSyncStep) {
        edit(context) { records, lasts, setLast ->
            when (step) {
                is TimerSyncStep.Saved ->
                    records.map { if (it.id == step.record.id) mergeSyncedFields(it, step.record) else it } to Unit
                is TimerSyncStep.Finished -> {
                    val stored = records.find { it.id == step.record.id }
                    // A finished record the user discarded meanwhile stays, to be deleted on the next pass.
                    if (stored != null && stored.discarded && !step.record.discarded) {
                        records.map { if (it.id == stored.id) mergeSyncedFields(it, step.record) else it } to Unit
                    } else {
                        setLast(step.record.widget_id, newerLast(lasts[step.record.widget_id], step.record))
                        records.filterNot { it.id == step.record.id } to Unit
                    }
                }
            }
        }
    }

    /** Applies [reconcile] (computed under the lock from the current state); cleared records become last results. */
    fun applyReconcile(context: Context, reconcile: (records: List<TimerRecord>, lasts: Map<Int, TimerRecord>) -> TimerReconcile): TimerReconcile =
        edit(context) { records, lasts, setLast ->
            val result = reconcile(records, lasts)
            for (cleared in result.cleared) setLast(cleared.widget_id, newerLast(lasts[cleared.widget_id], cleared))
            result.records to result
        }

    /**
     * A removed widget: its config, last result and refused records go, and its running record is discarded so
     * the sync deletes it. Finished runs still waiting to be sent stay.
     */
    fun clearWidget(context: Context, widgetId: Int) {
        edit(context) { records, _, setLast ->
            setLast(widgetId, null)
            discardRunning(records, widgetId).records.filterNot { it.widget_id == widgetId && it.refused } to Unit
        }
        synchronized(lock) { prefs(context).edit().remove(CONFIG_PREFIX + widgetId).commit() }
    }

    private fun <T> edit(
        context: Context,
        change: (records: List<TimerRecord>, lasts: Map<Int, TimerRecord>, setLast: (Int, TimerRecord?) -> Unit) -> Pair<List<TimerRecord>, T>,
    ): T =
        synchronized(lock) {
            val prefs = prefs(context)
            val lasts = readLasts(prefs)
            val lastChanges = mutableMapOf<Int, TimerRecord?>()
            val (records, result) = change(readRecords(prefs), lasts) { widgetId, last -> lastChanges[widgetId] = last }
            val editor = prefs.edit().putString(TIMERS_KEY, appJson.encodeToString(records))
            for ((widgetId, last) in lastChanges) {
                when {
                    last == null -> editor.remove(LAST_PREFIX + widgetId)
                    // A removed widget's runs still finish; it keeps no last result.
                    prefs.contains(CONFIG_PREFIX + widgetId) -> editor.putString(LAST_PREFIX + widgetId, appJson.encodeToString(last))
                }
            }
            if (!editor.commit()) Log.w(TAG, "Saving the timers failed")
            result
        }

    private fun readRecords(prefs: SharedPreferences): List<TimerRecord> = decode<List<TimerRecord>>(prefs.getString(TIMERS_KEY, null)) ?: emptyList()

    private fun readLasts(prefs: SharedPreferences): Map<Int, TimerRecord> =
        prefs.all.keys
            .filter { it.startsWith(LAST_PREFIX) }
            .mapNotNull { key ->
                val widgetId = key.removePrefix(LAST_PREFIX).toIntOrNull() ?: return@mapNotNull null
                decode<TimerRecord>(prefs.getString(key, null))?.let { widgetId to it }
            }.toMap()

    private fun readConfigs(prefs: SharedPreferences): Map<Int, TimerWidgetConfig> =
        prefs.all.keys
            .filter { it.startsWith(CONFIG_PREFIX) }
            .mapNotNull { key -> decode<TimerWidgetConfig>(prefs.getString(key, null))?.let { it.widget_id to it } }
            .toMap()

    private inline fun <reified T> decode(json: String?): T? =
        json?.let {
            try {
                appJson.decodeFromString<T>(it)
            } catch (e: Exception) {
                Log.e(TAG, "Failed to decode stored timer state", e)
                null
            }
        }
}
