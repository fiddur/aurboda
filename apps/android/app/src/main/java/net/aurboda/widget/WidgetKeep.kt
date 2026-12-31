package net.aurboda.widget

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

/** Not in the backups, as all of `noBackupFilesDir`: it is health data, and the next load brings it again. */
private fun keptDir(context: Context) = File(context.noBackupFilesDir, "widget_data")

private fun keptFile(context: Context, name: String) = File(keptDir(context), "$name.json")

/**
 * Keeps [value] for when a later load fails. Call it only in [CredentialsManager.whileSignedInTo], so that a load that
 * ends after a sign-out keeps nothing. Failing to write it is logged only: the widget has the value itself.
 */
fun <T> keepForWidget(
    context: Context,
    credentials: CredentialsManager.Credentials,
    name: String,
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
    } catch (e: Exception) {
        Log.w(TAG, "Keeping $name failed", e)
    }
}

/** What was kept as [name] for this account; null when nothing was or it cannot be read. */
fun <T> keptForWidget(
    context: Context,
    credentials: CredentialsManager.Credentials,
    name: String,
    serializer: KSerializer<T>,
): KeptValue<T>? {
    val file = keptFile(context, name)
    if (!file.exists()) return null
    return try {
        appJson.decodeFromString(Kept.serializer(serializer), file.readText())
            .takeIf { it.account == credentials.account }
            ?.let { KeptValue(it.value, it.fetched_at) }
    } catch (e: Exception) {
        Log.w(TAG, "Reading the kept $name failed", e)
        null
    }
}

fun forgetWidgetData(context: Context) {
    if (!keptDir(context).deleteRecursively()) Log.w(TAG, "Deleting the widgets' data failed")
}

fun forgetWidgetData(context: Context, name: String) {
    keptFile(context, name).delete()
}
