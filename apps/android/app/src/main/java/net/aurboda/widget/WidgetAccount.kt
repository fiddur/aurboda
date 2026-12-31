package net.aurboda.widget

import android.appwidget.AppWidgetManager
import android.content.ComponentName
import android.content.Context
import android.content.Intent
import android.content.SharedPreferences
import android.util.Log
import androidx.work.ExistingWorkPolicy
import net.aurboda.AccountName
import net.aurboda.accountOf
import net.aurboda.nameOf

private const val TAG = "WidgetAccount"
internal const val ACCOUNT_KEY = "account"
private const val EXTRA_AT_ONCE = "at_once"

/**
 * For prefs that hold one account's things at a time, the one `account` names: puts [account]'s in place and what another
 * account had there away, under `<its name>/<the same key>`. What has no name yet, from an older version, becomes
 * [account]'s. True when another account's was there.
 */
internal fun SharedPreferences.showAccount(account: AccountName): Boolean {
    val name = nameOf(account)
    val shown = getString(ACCOUNT_KEY, null)
    if (shown == name) return false
    val editor = edit().putString(ACCOUNT_KEY, name)
    if (shown != null) {
        val stored = all.keys - ACCOUNT_KEY
        val back = stored.filter { it.substringBeforeLast('/', "") == name }
        val away = stored.filterNot { '/' in it }
        (back + away).forEach(editor::remove)
        for (key in back) editor.putString(key.substringAfterLast('/'), getString(key, null))
        for (key in away) editor.putString("$shown/$key", getString(key, null))
    }
    if (!editor.commit()) Log.w(TAG, "Changing the widgets' account failed")
    return shown != null
}

/** Gives the account shown what was put away for [from], but for what it has itself. [also] goes into the same commit. */
internal fun SharedPreferences.takeOver(from: AccountName, also: SharedPreferences.Editor.() -> Unit = {}) {
    val editor = edit()
    for (key in all.keys.filter { it.substringBeforeLast('/', "") == nameOf(from) }) {
        val shownKey = key.substringAfterLast('/')
        if (!contains(shownKey)) editor.putString(shownKey, getString(key, null))
        editor.remove(key)
    }
    editor.apply(also).commit()
}

/** The accounts with a setting for one of [widgetIds] put away, under [prefix] and its id, where the one shown has none. */
internal fun SharedPreferences.accountsWithSettingsFor(prefix: String, widgetIds: List<Int>): Set<AccountName> {
    val missing = widgetIds.map { "$prefix$it" }.filterNot(::contains)
    return all.keys.filter { '/' in it && it.substringAfterLast('/') in missing }.map { accountOf(it.substringBeforeLast('/')) }.toSet()
}

private fun settingsPrefs(context: Context) = listOf(metricWidgetPrefs(context), challengeWidgetPrefs(context))

/** Puts the settings of [account]'s widgets and its timers in place. True when another account's timers were there. */
fun showWidgetsOf(context: Context, account: AccountName): Boolean {
    settingsPrefs(context).forEach { it.showAccount(account) }
    return ActivityTimerStore.showAccount(context, account)
}

/** Gives the account shown the widget settings and timers of [from], for a server that got another address. */
fun takeOverWidgetsOf(context: Context, from: AccountName) {
    settingsPrefs(context).forEach { it.takeOver(from) }
    ActivityTimerStore.takeOver(context, from)
}

/** The accounts from which [takeOverWidgetsOf] would bring settings to a widget on the home screen that has none now. */
fun accountsWithWidgetSettings(context: Context): Set<AccountName> {
    val manager = AppWidgetManager.getInstance(context)
    fun placed(provider: Class<*>) = manager.getAppWidgetIds(ComponentName(context, provider)).toList()
    return metricWidgetPrefs(context).accountsWithSettingsFor("config_", placed(MetricWidgetProvider::class.java)) +
        challengeWidgetPrefs(context).accountsWithSettingsFor("url_", placed(ChallengeWidgetProvider::class.java)) +
        ActivityTimerStore.accountsWithSettingsFor(context, timerWidgetIds(context))
}

/** After a sign-in: with another account, its widgets and timers take the last one's place, whose sounds stop. */
fun changeWidgetAccount(context: Context, account: AccountName) {
    if (!showWidgetsOf(context, account)) return
    TimerSoundService.cancel(context, runId = null)
    ActivityTimerWidgetProvider.triggerUpdate(context)
}

private val dataWidgetProviders =
    listOf(
        HrZoneWidgetProvider::class.java,
        ChallengeWidgetProvider::class.java,
        MetricWidgetProvider::class.java,
        LastSleepWidgetProvider::class.java,
    )

internal fun hasDataWidgets(context: Context): Boolean {
    val manager = AppWidgetManager.getInstance(context)
    return dataWidgetProviders.any { manager.getAppWidgetIds(ComponentName(context, it)).isNotEmpty() }
}

/**
 * Has the widgets that show the account's data load it again, or ask to sign in, without making the caller wait. After a
 * change of account that is [atOnce]: a load under way is cut short, as what it brings is of no use any more.
 */
fun refreshDataWidgets(context: Context, atOnce: Boolean = false) {
    HrZoneWidgetProvider.triggerUpdate(context)
    ChallengeWidgetProvider.triggerUpdate(context, atOnce)
    MetricWidgetProvider.triggerUpdate(context, atOnce)
    LastSleepWidgetProvider.triggerUpdate(context, atOnce)
}

/** For the broadcast that asks a widget's provider to load again; [refreshPolicy] reads it. */
internal fun Intent.atOnce(atOnce: Boolean): Intent = putExtra(EXTRA_AT_ONCE, atOnce)

/** A load asked for while one is under way runs after it, not cutting it short, but for [atOnce]. */
internal fun Intent.refreshPolicy(): ExistingWorkPolicy =
    if (getBooleanExtra(EXTRA_AT_ONCE, false)) ExistingWorkPolicy.REPLACE else ExistingWorkPolicy.APPEND_OR_REPLACE
