package net.aurboda.widget

import android.appwidget.AppWidgetManager
import android.content.ComponentName
import android.content.Context
import android.content.SharedPreferences

/** The settings of one account's widgets at a time; see [showWidgetsOf]. */
internal fun challengeWidgetPrefs(context: Context): SharedPreferences = context.getSharedPreferences("challenge_widget", Context.MODE_PRIVATE)

/** Which challenge one widget instance shows. [name] is a cached label for the loading/error states. */
data class ChallengeWidgetConfig(val url: String, val name: String)

fun saveChallengeWidgetConfig(context: Context, appWidgetId: Int, config: ChallengeWidgetConfig) {
    challengeWidgetPrefs(context)
        .edit()
        .putString("url_$appWidgetId", config.url)
        .putString("name_$appWidgetId", config.name)
        .apply()
}

fun loadChallengeWidgetConfig(context: Context, appWidgetId: Int): ChallengeWidgetConfig? {
    val prefs = challengeWidgetPrefs(context)
    val url = prefs.getString("url_$appWidgetId", null) ?: return null
    return ChallengeWidgetConfig(url = url, name = prefs.getString("name_$appWidgetId", null) ?: "")
}

fun clearChallengeWidgetConfig(context: Context, appWidgetIds: IntArray) {
    val editor = challengeWidgetPrefs(context).edit()
    for (id in appWidgetIds) editor.remove("url_$id").remove("name_$id")
    editor.apply()
}

/** The challenge URLs of every placed challenge widget; empty if the widget manager cannot be queried. */
fun challengeWidgetUrls(context: Context): Set<String> =
    runCatching {
        AppWidgetManager.getInstance(context)
            .getAppWidgetIds(ComponentName(context, ChallengeWidgetProvider::class.java))
            .map { loadChallengeWidgetConfig(context, it)?.url }
            .filterNotNull()
            .toSet()
    }.getOrDefault(emptySet())
