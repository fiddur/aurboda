package net.aurboda.widget

import android.appwidget.AppWidgetManager
import android.appwidget.AppWidgetProvider
import android.content.ComponentName
import android.content.Context
import android.util.Log
import kotlinx.serialization.KSerializer
import kotlinx.serialization.Serializable
import net.aurboda.AccountName
import net.aurboda.CredentialsManager
import net.aurboda.appJson
import java.io.File
import java.io.IOException

private const val TAG = "WidgetKeep"

@Serializable
private data class Kept<T>(val account: AccountName, val fetched_at: Long, val value: T)

/** What a widget showed after its last good load, and when that was. */
data class KeptValue<T>(val value: T, val fetchedAt: Long)

/** What the widget [widgetId] of [provider] keeps in [file], or what all of that provider's keep together when it is null. */
data class KeptName(val file: String, val provider: Class<out AppWidgetProvider>, val widgetId: Int? = null)

/** Not in the backups, as all of `noBackupFilesDir`: it is health data, and the next load brings it again. */
private fun keptDir(context: Context) = File(context.noBackupFilesDir, "widget_data")

private fun keptFile(context: Context, name: KeptName) = File(keptDir(context), "${name.file}.json")

private fun isPlaced(context: Context, name: KeptName): Boolean {
    val placed = AppWidgetManager.getInstance(context).getAppWidgetIds(ComponentName(context, name.provider))
    return if (name.widgetId == null) placed.isNotEmpty() else name.widgetId in placed
}

/**
 * Keeps [value] for when a later load fails. Call it only in [CredentialsManager.whileSignedInTo], so that a load that
 * ends after a sign-out keeps nothing. Failing to write it is logged only: the widget has the value itself.
 */
fun <T> keepForWidget(
    context: Context,
    credentials: CredentialsManager.Credentials,
    name: KeptName,
    serializer: KSerializer<T>,
    value: T,
    fetchedAt: Long = System.currentTimeMillis(),
) {
    try {
        val file = keptFile(context, name)
        file.parentFile?.mkdirs()
        val written = File(file.path + ".new")
        written.writeText(appJson.encodeToString(Kept.serializer(serializer), Kept(credentials.account, fetchedAt, value)))
        if (!written.renameTo(file)) throw IOException("Renaming $written failed")
        // Asked after the write: what a widget removed during the load had kept is deleted already.
        if (!isPlaced(context, name)) file.delete()
    } catch (e: Exception) {
        Log.w(TAG, "Keeping ${name.file} failed", e)
    }
}

/** What was kept as [name] for this account; null when nothing was or it cannot be read. */
fun <T> keptForWidget(
    context: Context,
    credentials: CredentialsManager.Credentials,
    name: KeptName,
    serializer: KSerializer<T>,
): KeptValue<T>? {
    val file = keptFile(context, name)
    if (!file.exists()) return null
    return try {
        appJson.decodeFromString(Kept.serializer(serializer), file.readText())
            .takeIf { it.account == credentials.account }
            ?.let { KeptValue(it.value, it.fetched_at) }
    } catch (e: Exception) {
        Log.w(TAG, "Reading the kept ${name.file} failed", e)
        null
    }
}

fun forgetWidgetData(context: Context) {
    if (!keptDir(context).deleteRecursively()) Log.w(TAG, "Deleting the widgets' data failed")
}

fun forgetWidgetData(context: Context, name: KeptName) {
    keptFile(context, name).delete()
}
