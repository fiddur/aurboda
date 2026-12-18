package net.aurboda.widget

import android.content.Context
import android.util.Log
import kotlinx.serialization.SerializationException
import net.aurboda.api.models.SparklineCardConfig
import net.aurboda.appJson

private const val PREFS_NAME = "metric_widget"
private const val TAG = "MetricWidgetPrefs"

/**
 * Which metric one widget instance shows, stored as the Sparkline card's own
 * settings (`SparklineCardConfig`), so the widget and the card share one schema.
 */
fun saveMetricWidgetConfig(context: Context, appWidgetId: Int, config: SparklineCardConfig) {
    context
        .getSharedPreferences(PREFS_NAME, Context.MODE_PRIVATE)
        .edit()
        .putString("config_$appWidgetId", appJson.encodeToString(SparklineCardConfig.serializer(), config))
        .apply()
}

fun loadMetricWidgetConfig(context: Context, appWidgetId: Int): SparklineCardConfig? {
    val json =
        context.getSharedPreferences(PREFS_NAME, Context.MODE_PRIVATE).getString("config_$appWidgetId", null)
            ?: return null
    return try {
        appJson.decodeFromString(SparklineCardConfig.serializer(), json)
    } catch (e: SerializationException) {
        Log.w(TAG, "Unreadable config for widget $appWidgetId", e)
        null
    }
}

fun clearMetricWidgetConfig(context: Context, appWidgetIds: IntArray) {
    val editor = context.getSharedPreferences(PREFS_NAME, Context.MODE_PRIVATE).edit()
    for (id in appWidgetIds) editor.remove("config_$id")
    editor.apply()
}
