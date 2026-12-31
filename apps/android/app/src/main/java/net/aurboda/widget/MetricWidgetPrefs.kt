package net.aurboda.widget

import android.content.Context
import android.content.SharedPreferences
import android.util.Log
import kotlinx.serialization.SerializationException
import net.aurboda.api.models.SparklineCardConfig
import net.aurboda.appJson

private const val TAG = "MetricWidgetPrefs"

/** The settings of one account's widgets at a time; see [showWidgetsOf]. */
internal fun metricWidgetPrefs(context: Context): SharedPreferences = context.getSharedPreferences("metric_widget", Context.MODE_PRIVATE)

/**
 * Which metric one widget instance shows, stored as the Sparkline card's own
 * settings (`SparklineCardConfig`), so the widget and the card share one schema.
 */
fun saveMetricWidgetConfig(context: Context, appWidgetId: Int, config: SparklineCardConfig) {
    metricWidgetPrefs(context)
        .edit()
        .putString("config_$appWidgetId", appJson.encodeToString(SparklineCardConfig.serializer(), config))
        .apply()
}

fun loadMetricWidgetConfig(context: Context, appWidgetId: Int): SparklineCardConfig? {
    val json = metricWidgetPrefs(context).getString("config_$appWidgetId", null) ?: return null
    return try {
        appJson.decodeFromString(SparklineCardConfig.serializer(), json)
    } catch (e: SerializationException) {
        Log.w(TAG, "Unreadable config for widget $appWidgetId", e)
        null
    }
}

fun clearMetricWidgetConfig(context: Context, appWidgetIds: IntArray) {
    val editor = metricWidgetPrefs(context).edit()
    for (id in appWidgetIds) editor.remove("config_$id")
    editor.apply()
}
