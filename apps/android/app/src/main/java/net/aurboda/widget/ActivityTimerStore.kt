package net.aurboda.widget

import android.content.Context
import android.content.SharedPreferences
import android.util.Log
import kotlinx.serialization.encodeToString
import net.aurboda.AccountName
import net.aurboda.appJson

private const val TAG = "ActivityTimerStore"
private const val PREFS_NAME = "activity_timers"
private const val ACCOUNT_KEY = "account"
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
 *
 * All of it is one account's, the one `account` names. Another account's is under `<its name>/<the same key>`, put away
 * by [showAccount] until that account is back; only a sync, which may outlive a change of account, says whose it means.
 */
object ActivityTimerStore {
    private val lock = Any()

    private fun prefs(context: Context): SharedPreferences = context.getSharedPreferences(PREFS_NAME, Context.MODE_PRIVATE)

    /**
     * Puts [account]'s widgets, timers and totals in place and what another account had there away. What has no name
     * yet, from an older version, becomes [account]'s. True when another account's was there.
     */
    fun showAccount(context: Context, account: AccountName): Boolean =
        synchronized(lock) {
            val prefs = prefs(context)
            val name = nameOf(account)
            val shown = prefs.getString(ACCOUNT_KEY, null)
            if (shown == name) return false
            val editor = prefs.edit().putString(ACCOUNT_KEY, name)
            if (shown != null) {
                val stored = prefs.all.keys - ACCOUNT_KEY
                val back = stored.filter { it.substringBeforeLast('/', "") == name }
                val away = stored.filterNot { '/' in it }
                (back + away).forEach(editor::remove)
                for (key in back) editor.putString(key.substringAfterLast('/'), prefs.getString(key, null))
                for (key in away) editor.putString("$shown/$key", prefs.getString(key, null))
            }
            if (!editor.commit()) Log.w(TAG, "Changing the timers' account failed")
            shown != null
        }

    /** The other accounts with timers still to be sent, once for each such timer. */
    fun waitingFor(context: Context): List<AccountName> =
        synchronized(lock) {
            val prefs = prefs(context)
            prefs.all.keys
                .filter { it.endsWith("/$TIMERS_KEY") }
                .flatMap { key ->
                    val name = key.substringBeforeLast('/')
                    val account = AccountName(name.substringBeforeLast('/'), name.substringAfterLast('/'))
                    readRecords(prefs, "$name/").filter { it.waitsToBeSent }.map { account }
                }
        }

    /**
     * Gives the account shown all that was put away for [from], for a server that got another address. A widget the
     * shown one has set up itself stays as it is.
     */
    fun takeOver(context: Context, from: AccountName) {
        synchronized(lock) {
            val prefs = prefs(context)
            val stored = prefs.all.keys.filter { it.substringBeforeLast('/', "") == nameOf(from) }
            val editor = prefs.edit()
            for (key in stored) {
                val shownKey = key.substringAfterLast('/')
                if (!prefs.contains(shownKey)) editor.putString(shownKey, prefs.getString(key, null))
                editor.remove(key)
            }
            editor.putString(TIMERS_KEY, appJson.encodeToString(readRecords(prefs) + readRecords(prefs, "${nameOf(from)}/")))
            editor.commit()
        }
    }

    /**
     * Discards the timers of [account] that [waitingFor] counts. One the server may have, with only its end or the
     * answer missing, is deleted there when the account is back: forgotten here, it would run on there for ever. The
     * widgets stay as the account has set them up.
     */
    fun removeTimersOf(context: Context, account: AccountName) =
        edit(context, account) { records, _, _ ->
            records.mapNotNull {
                when {
                    !it.waitsToBeSent -> it
                    it.create_attempted -> it.copy(discarded = true)
                    else -> null
                }
            } to Unit
        }

    private fun nameOf(account: AccountName): String = "${account.server_url}/${account.username}"

    /** What goes before the keys of [account]: nothing for the one shown. */
    private fun prefixOf(prefs: SharedPreferences, account: AccountName): String {
        val shown = prefs.getString(ACCOUNT_KEY, null)
        return if (shown == null || shown == nameOf(account)) "" else "${nameOf(account)}/"
    }

    fun read(context: Context): TimerStoreState =
        synchronized(lock) {
            val prefs = prefs(context)
            TimerStoreState(readRecords(prefs), readLasts(prefs), readConfigs(prefs), decode<TimerTotals>(prefs.getString(TOTALS_KEY, null)))
        }

    fun records(context: Context): List<TimerRecord> = synchronized(lock) { readRecords(prefs(context)) }

    fun recordsOf(context: Context, account: AccountName): List<TimerRecord> =
        synchronized(lock) { prefs(context).let { readRecords(it, prefixOf(it, account)) } }

    fun config(context: Context, widgetId: Int): TimerWidgetConfig? =
        decode<TimerWidgetConfig>(prefs(context).getString(CONFIG_PREFIX + widgetId, null))

    fun configOf(context: Context, account: AccountName, widgetId: Int): TimerWidgetConfig? =
        synchronized(lock) { prefs(context).let { decode<TimerWidgetConfig>(it.getString(prefixOf(it, account) + CONFIG_PREFIX + widgetId, null)) } }

    fun saveConfig(context: Context, config: TimerWidgetConfig) {
        synchronized(lock) {
            prefs(context).edit().putString(CONFIG_PREFIX + config.widget_id, appJson.encodeToString(config)).commit()
        }
    }

    fun saveTotals(context: Context, account: AccountName, totals: TimerTotals) {
        synchronized(lock) {
            val prefs = prefs(context)
            prefs.edit().putString(prefixOf(prefs, account) + TOTALS_KEY, appJson.encodeToString(totals)).commit()
        }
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

    /** Stores one step of [account]'s sync pass onto its current records. */
    fun applySyncStep(context: Context, account: AccountName, step: TimerSyncStep) {
        edit(context, account) { records, lasts, setLast ->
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

    /** Applies [reconcile] (computed under the lock from [account]'s current state); cleared records become last results. */
    fun applyReconcile(
        context: Context,
        account: AccountName,
        reconcile: (records: List<TimerRecord>, lasts: Map<Int, TimerRecord>) -> TimerReconcile,
    ): TimerReconcile =
        edit(context, account) { records, lasts, setLast ->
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
        account: AccountName? = null,
        change: (records: List<TimerRecord>, lasts: Map<Int, TimerRecord>, setLast: (Int, TimerRecord?) -> Unit) -> Pair<List<TimerRecord>, T>,
    ): T =
        synchronized(lock) {
            val prefs = prefs(context)
            val prefix = account?.let { prefixOf(prefs, it) } ?: ""
            val lasts = readLasts(prefs, prefix)
            val lastChanges = mutableMapOf<Int, TimerRecord?>()
            val (records, result) = change(readRecords(prefs, prefix), lasts) { widgetId, last -> lastChanges[widgetId] = last }
            val editor = prefs.edit().putString(prefix + TIMERS_KEY, appJson.encodeToString(records))
            for ((widgetId, last) in lastChanges) {
                when {
                    last == null -> editor.remove(prefix + LAST_PREFIX + widgetId)
                    // A removed widget's runs still finish; it keeps no last result.
                    prefs.contains(prefix + CONFIG_PREFIX + widgetId) -> editor.putString(prefix + LAST_PREFIX + widgetId, appJson.encodeToString(last))
                }
            }
            if (!editor.commit()) Log.w(TAG, "Saving the timers failed")
            result
        }

    private fun readRecords(prefs: SharedPreferences, prefix: String = ""): List<TimerRecord> =
        decode<List<TimerRecord>>(prefs.getString(prefix + TIMERS_KEY, null)) ?: emptyList()

    private fun readLasts(prefs: SharedPreferences, prefix: String = ""): Map<Int, TimerRecord> =
        prefs.all.keys
            .filter { it.startsWith(prefix + LAST_PREFIX) }
            .mapNotNull { key ->
                val widgetId = key.removePrefix(prefix + LAST_PREFIX).toIntOrNull() ?: return@mapNotNull null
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
