package net.aurboda.widget

import android.content.Context
import android.content.SharedPreferences
import android.util.Log
import net.aurboda.AccountName

private const val TAG = "WidgetAccount"
internal const val ACCOUNT_KEY = "account"

internal fun nameOf(account: AccountName): String = "${account.server_url}/${account.username}"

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

/** After a sign-in: with another account, its widgets and timers take the last one's place, whose sounds stop. */
fun changeWidgetAccount(context: Context, account: AccountName) {
    if (!showWidgetsOf(context, account)) return
    TimerSoundService.cancel(context, runId = null)
    ActivityTimerWidgetProvider.triggerUpdate(context)
}

/** Has the widgets that show the account's data load it again, or ask to sign in, without making the caller wait. */
fun refreshDataWidgets(context: Context) {
    HrZoneWidgetProvider.triggerUpdate(context)
    ChallengeWidgetProvider.triggerUpdate(context)
    MetricWidgetProvider.triggerUpdate(context)
    LastSleepWidgetProvider.triggerUpdate(context)
}
