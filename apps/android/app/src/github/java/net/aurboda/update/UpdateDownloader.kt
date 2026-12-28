package net.aurboda.update

import android.app.DownloadManager
import android.content.BroadcastReceiver
import android.content.Context
import android.content.Intent
import android.content.IntentFilter
import android.net.Uri
import android.os.Environment
import android.util.Log
import androidx.core.content.FileProvider
import kotlinx.coroutines.Dispatchers
import kotlinx.coroutines.withContext
import net.aurboda.api.models.AndroidApp
import java.io.File

private const val TAG = "UpdateDownloader"
private const val UPDATE_PREFS = "AurbodaUpdatePrefs"
private const val KEY_DOWNLOAD_ID = "pendingDownloadId"
private const val KEY_DOWNLOAD_SHA256 = "pendingDownloadSha256"
private const val NO_DOWNLOAD = -1L

sealed class DownloadState {
    data class Downloaded(val apkFile: File) : DownloadState()
    data object InProgress : DownloadState()
    data object None : DownloadState()
}

/** What an earlier download of exactly this [app] came to; one that is damaged or of another app is dropped. */
suspend fun getExistingDownloadState(context: Context, app: AndroidApp): DownloadState =
    withContext(Dispatchers.IO) {
        if (isDownloading(context, app)) return@withContext DownloadState.InProgress
        val apkFile = apkFileOf(context, app)
        if (apkFile != null && hasSha256(apkFile, app.sha256)) {
            DownloadState.Downloaded(apkFile)
        } else {
            forgetDownloads(context)
            DownloadState.None
        }
    }

/** Whether [apkFile] is the [app] the server told of. If not, it is deleted and the download forgotten. */
suspend fun verifyDownload(context: Context, apkFile: File, app: AndroidApp): Boolean =
    withContext(Dispatchers.IO) {
        val intact = hasSha256(apkFile, app.sha256)
        if (!intact) {
            Log.e(TAG, "The downloaded file does not have the server's hash")
            forgetDownloads(context)
        }
        intact
    }

private fun isDownloading(context: Context, app: AndroidApp): Boolean {
    val prefs = context.getSharedPreferences(UPDATE_PREFS, Context.MODE_PRIVATE)
    val downloadId = prefs.getLong(KEY_DOWNLOAD_ID, NO_DOWNLOAD)
    if (downloadId == NO_DOWNLOAD || prefs.getString(KEY_DOWNLOAD_SHA256, null) != app.sha256) return false
    val downloadManager = context.getSystemService(Context.DOWNLOAD_SERVICE) as DownloadManager
    return downloadManager.query(DownloadManager.Query().setFilterById(downloadId)).use { cursor ->
        cursor.moveToFirst() &&
            when (cursor.getInt(cursor.getColumnIndexOrThrow(DownloadManager.COLUMN_STATUS))) {
                DownloadManager.STATUS_RUNNING, DownloadManager.STATUS_PENDING -> true
                else -> false
            }
    }
}

private fun downloadDirOf(context: Context): File? = context.getExternalFilesDir(Environment.DIRECTORY_DOWNLOADS)

private fun fileNameOf(app: AndroidApp): String = "aurboda-${app.sha256}.apk"

private fun apkFileOf(context: Context, app: AndroidApp): File? =
    downloadDirOf(context)?.let { File(it, fileNameOf(app)) }

private fun saveDownload(context: Context, downloadId: Long, app: AndroidApp) {
    context.getSharedPreferences(UPDATE_PREFS, Context.MODE_PRIVATE).edit()
        .putLong(KEY_DOWNLOAD_ID, downloadId)
        .putString(KEY_DOWNLOAD_SHA256, app.sha256)
        .apply()
}

/** Stops the saved download if it still runs, and deletes every downloaded APK. */
private fun forgetDownloads(context: Context) {
    val prefs = context.getSharedPreferences(UPDATE_PREFS, Context.MODE_PRIVATE)
    val downloadId = prefs.getLong(KEY_DOWNLOAD_ID, NO_DOWNLOAD)
    if (downloadId != NO_DOWNLOAD) {
        (context.getSystemService(Context.DOWNLOAD_SERVICE) as DownloadManager).remove(downloadId)
    }
    prefs.edit().clear().apply()
    downloadDirOf(context)?.listFiles()?.filter { it.name.endsWith(".apk") }?.forEach { file ->
        Log.d(TAG, "Deleting old APK: ${file.name}")
        file.delete()
    }
}

/** Downloads the [app] from [url]. What [onDownloadComplete] is given still has to pass [verifyDownload]. */
fun downloadUpdate(
    context: Context,
    url: String,
    app: AndroidApp,
    onDownloadComplete: (File) -> Unit,
    onDownloadFailed: (String) -> Unit
) {
    forgetDownloads(context)
    val downloadManager = context.getSystemService(Context.DOWNLOAD_SERVICE) as DownloadManager
    val fileName = fileNameOf(app)
    val apkFile = File(downloadDirOf(context), fileName)

    val request = DownloadManager.Request(Uri.parse(url))
        .setTitle("Aurboda Update")
        .setDescription("Downloading version ${app.versionName}")
        .setNotificationVisibility(DownloadManager.Request.VISIBILITY_VISIBLE_NOTIFY_COMPLETED)
        .setDestinationInExternalFilesDir(context, Environment.DIRECTORY_DOWNLOADS, fileName)
        .setAllowedOverMetered(true)
        .setAllowedOverRoaming(false)

    val downloadId = downloadManager.enqueue(request)
    Log.d(TAG, "Started download with ID: $downloadId")
    saveDownload(context, downloadId, app)

    val receiver = object : BroadcastReceiver() {
        override fun onReceive(ctx: Context, intent: Intent) {
            val id = intent.getLongExtra(DownloadManager.EXTRA_DOWNLOAD_ID, NO_DOWNLOAD)
            if (id == downloadId) {
                context.unregisterReceiver(this)
                val query = DownloadManager.Query().setFilterById(downloadId)
                val cursor = downloadManager.query(query)
                if (cursor.moveToFirst()) {
                    val statusIndex = cursor.getColumnIndex(DownloadManager.COLUMN_STATUS)
                    val status = cursor.getInt(statusIndex)
                    if (status == DownloadManager.STATUS_SUCCESSFUL) {
                        Log.d(TAG, "Download successful: ${apkFile.absolutePath}")
                        onDownloadComplete(apkFile)
                    } else {
                        val reasonIndex = cursor.getColumnIndex(DownloadManager.COLUMN_REASON)
                        val reason = cursor.getInt(reasonIndex)
                        Log.e(TAG, "Download failed with status $status, reason $reason")
                        forgetDownloads(context)
                        onDownloadFailed("Download failed (reason: $reason)")
                    }
                }
                cursor.close()
            }
        }
    }

    // Exported, since the sender is the download provider, an app with a uid of its own and not the system's.
    // A forged broadcast gains nothing: only our id counts, and DownloadManager is asked how it went.
    context.registerReceiver(
        receiver,
        IntentFilter(DownloadManager.ACTION_DOWNLOAD_COMPLETE),
        Context.RECEIVER_EXPORTED
    )
}

fun installApk(context: Context, apkFile: File) {
    val uri = FileProvider.getUriForFile(
        context,
        "${context.packageName}.fileprovider",
        apkFile
    )
    val intent = Intent(Intent.ACTION_VIEW).apply {
        setDataAndType(uri, "application/vnd.android.package-archive")
        flags = Intent.FLAG_ACTIVITY_NEW_TASK or Intent.FLAG_GRANT_READ_URI_PERMISSION
    }
    Log.d(TAG, "Starting APK install for: ${apkFile.absolutePath}")
    context.startActivity(intent)
}
