package net.aurboda.update

import io.ktor.client.HttpClient
import io.ktor.client.request.get
import io.ktor.client.statement.bodyAsText
import io.ktor.http.HttpStatusCode
import kotlinx.coroutines.CancellationException
import kotlinx.serialization.json.JsonNull
import kotlinx.serialization.json.decodeFromJsonElement
import kotlinx.serialization.json.jsonObject
import net.aurboda.api.models.AndroidApp
import net.aurboda.appJson

sealed class UpdateCheckResult {
    data class UpdateAvailable(val app: AndroidApp) : UpdateCheckResult()
    data object NoUpdate : UpdateCheckResult()
    data class Error(val message: String) : UpdateCheckResult()
}

/** The hash names the downloaded file, so it must be nothing but a hash. */
private val SHA256_HEX = Regex("[0-9a-f]{64}")

fun apkUrl(apiUrl: String): String = "$apiUrl/android/aurboda.apk"

/**
 * Reads that one member and not the whole `ServerStatusResponse`: the server may be newer than this
 * app, and a change elsewhere in the answer must not keep the app from the update that knows it.
 */
private fun androidAppOf(status: String): AndroidApp? =
    appJson.parseToJsonElement(status).jsonObject["android_app"]
        ?.takeUnless { it is JsonNull }
        ?.let { appJson.decodeFromJsonElement<AndroidApp>(it) }

/** Whether the server at [apiUrl] carries a newer app than [currentVersionCode]. An older server does not say. */
suspend fun checkForUpdate(
    httpClient: HttpClient,
    apiUrl: String,
    currentVersionCode: Int
): UpdateCheckResult {
    return try {
        val response = httpClient.get("$apiUrl/status")
        if (response.status != HttpStatusCode.OK) {
            UpdateCheckResult.Error("HTTP ${response.status.value}: Failed to ask the server for its app")
        } else {
            val app = androidAppOf(response.bodyAsText())
            when {
                app == null || app.versionCode <= currentVersionCode -> UpdateCheckResult.NoUpdate
                !SHA256_HEX.matches(app.sha256) -> UpdateCheckResult.Error("The server's app has no valid hash")
                else -> UpdateCheckResult.UpdateAvailable(app)
            }
        }
    } catch (e: CancellationException) {
        throw e
    } catch (e: Exception) {
        UpdateCheckResult.Error(e.message ?: "Unknown error checking for updates")
    }
}
