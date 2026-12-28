package net.aurboda.update

import android.util.Log
import androidx.compose.runtime.Composable
import androidx.compose.runtime.LaunchedEffect
import androidx.compose.runtime.getValue
import androidx.compose.runtime.key
import androidx.compose.runtime.mutableStateOf
import androidx.compose.runtime.remember
import androidx.compose.runtime.rememberCoroutineScope
import androidx.compose.runtime.setValue
import androidx.compose.ui.platform.LocalContext
import io.ktor.client.HttpClient
import kotlinx.coroutines.launch
import net.aurboda.BuildConfig
import net.aurboda.api.models.AndroidApp
import java.io.File

private const val DAMAGED_DOWNLOAD_MESSAGE = "The downloaded file was damaged. Try again."

/**
 * Checks whether the server at [apiUrl], the one the user is signed in to, carries a newer app and
 * walks the user through downloading and installing it; null, signed out, checks nothing. Only the
 * `github` flavor has this; the store flavors' stand-in does nothing.
 */
@Composable
fun SelfUpdate(httpClient: HttpClient, apiUrl: String?) {
  if (apiUrl == null) return
  // Another server starts over: nothing found on, or still coming from, the previous one is offered.
  key(apiUrl) { UpdateFromServer(httpClient, apiUrl) }
}

@Suppress("ASSIGNED_VALUE_IS_NEVER_READ") // Compose state vars trigger false "assigned but never read" warnings
@Composable
private fun UpdateFromServer(httpClient: HttpClient, apiUrl: String) {
  val context = LocalContext.current
  val scope = rememberCoroutineScope()

  var updateAvailable by remember { mutableStateOf<AndroidApp?>(null) }
  var showUpdateDialog by remember { mutableStateOf(false) }
  var showDownloadingDialog by remember { mutableStateOf(false) }
  var showInstallDialog by remember { mutableStateOf(false) }
  var downloadedApkFile by remember { mutableStateOf<File?>(null) }
  var updateError by remember { mutableStateOf<String?>(null) }

  LaunchedEffect(apiUrl) {
    val currentVersionCode = BuildConfig.VERSION_CODE_INT
    Log.d("UpdateChecker", "Checking for updates. Current version code: $currentVersionCode")
    when (val result = checkForUpdate(httpClient, apiUrl, currentVersionCode)) {
      is UpdateCheckResult.UpdateAvailable -> {
        Log.d("UpdateChecker", "Update available: ${result.app.versionName}")
        updateAvailable = result.app

        when (val downloadState = getExistingDownloadState(context, result.app)) {
          is DownloadState.Downloaded -> {
            Log.d("UpdateChecker", "APK already downloaded: ${downloadState.apkFile.name}")
            downloadedApkFile = downloadState.apkFile
            showInstallDialog = true
          }
          is DownloadState.InProgress -> {
            Log.d("UpdateChecker", "Download already in progress")
            showDownloadingDialog = true
          }
          is DownloadState.None -> {
            showUpdateDialog = true
          }
        }
      }
      is UpdateCheckResult.NoUpdate -> {
        Log.d("UpdateChecker", "No update available")
      }
      is UpdateCheckResult.Error -> {
        Log.w("UpdateChecker", "Error checking for updates: ${result.message}")
      }
    }
  }

  if (showUpdateDialog && updateAvailable != null) {
    val app = updateAvailable!!
    UpdateAvailableDialog(
      versionName = app.versionName,
      onUpdate = {
        showUpdateDialog = false
        showDownloadingDialog = true
        downloadUpdate(
          context = context,
          url = apkUrl(apiUrl),
          app = app,
          onDownloadComplete = { apkFile ->
            scope.launch {
              val intact = verifyDownload(context, apkFile, app)
              showDownloadingDialog = false
              if (intact) {
                downloadedApkFile = apkFile
                showInstallDialog = true
              } else {
                updateError = DAMAGED_DOWNLOAD_MESSAGE
              }
            }
          },
          onDownloadFailed = { error ->
            scope.launch {
              showDownloadingDialog = false
              updateError = error
            }
          },
        )
      },
      onDismiss = { showUpdateDialog = false },
    )
  }

  if (showInstallDialog && updateAvailable != null && downloadedApkFile != null) {
    UpdateReadyToInstallDialog(
      versionName = updateAvailable!!.versionName,
      onInstall = {
        showInstallDialog = false
        installApk(context, downloadedApkFile!!)
      },
      onDismiss = { showInstallDialog = false },
    )
  }

  if (showDownloadingDialog) {
    UpdateDownloadingDialog(
      onDismiss = { showDownloadingDialog = false },
    )
  }

  updateError?.let { error ->
    UpdateErrorDialog(
      errorMessage = error,
      onDismiss = { updateError = null },
    )
  }
}
