package net.aurboda.phonesensors

import android.content.Context
import android.util.Log
import io.ktor.client.HttpClient
import io.ktor.client.request.headers
import io.ktor.client.request.post
import io.ktor.client.request.setBody
import io.ktor.client.statement.bodyAsText
import io.ktor.http.ContentType
import io.ktor.http.HttpHeaders
import io.ktor.http.contentType
import io.ktor.http.isSuccess
import kotlinx.coroutines.CancellationException
import kotlinx.coroutines.withTimeoutOrNull
import kotlinx.serialization.Serializable
import net.aurboda.CredentialsManager
import net.aurboda.appJson
import net.aurboda.isPermanentRefusal

private const val TAG = "PhoneSensorUpload"
private const val UPLOAD_TIMEOUT_MS = 30_000L

@Serializable
data class PhoneSensorBulkItem(
  val metric: String,
  val time: String,
  val value: Double,
)

@Serializable
data class PhoneSensorBulkBody(
  val source: String = PHONE_SENSOR_SOURCE,
  val data: List<PhoneSensorBulkItem>,
)

@Serializable
data class PhoneSensorBulkError(
  val index: Int,
  val error: String = "",
)

@Serializable
data class PhoneSensorBulkResponse(
  val inserted: Int? = null,
  val errors: List<PhoneSensorBulkError>? = null,
)

sealed interface PhoneSensorUploadOutcome {
  data class Sent(
    val refusedIndexes: Set<Int>,
  ) : PhoneSensorUploadOutcome

  data class Failed(
    val status: Int?,
    val message: String,
  ) : PhoneSensorUploadOutcome
}

suspend fun postPhoneSensorReadings(
  httpClient: HttpClient,
  apiUrl: String,
  authToken: String,
  readings: List<PhoneSensorReading>,
  source: String = PHONE_SENSOR_SOURCE,
): PhoneSensorUploadOutcome =
  try {
    val body = PhoneSensorBulkBody(source = source, data = readings.map { PhoneSensorBulkItem(metric = it.metric, time = it.time, value = it.value) })
    val response =
      httpClient.post("$apiUrl/metrics/bulk") {
        headers { append(HttpHeaders.Authorization, "Bearer $authToken") }
        contentType(ContentType.Application.Json)
        setBody(appJson.encodeToString(PhoneSensorBulkBody.serializer(), body))
      }
    val text = response.bodyAsText()
    if (response.status.isSuccess()) {
      val parsed = runCatching { appJson.decodeFromString(PhoneSensorBulkResponse.serializer(), text) }.getOrNull()
      PhoneSensorUploadOutcome.Sent(parsed?.errors.orEmpty().map { it.index }.toSet())
    } else {
      Log.w(TAG, "Bulk metrics refused: ${response.status}")
      PhoneSensorUploadOutcome.Failed(response.status.value, text)
    }
  } catch (e: CancellationException) {
    throw e
  } catch (e: Exception) {
    Log.w(TAG, "Bulk metrics upload failed", e)
    PhoneSensorUploadOutcome.Failed(null, e.message ?: "Unknown error")
  }

/** A 404 is a server without the route, not a refusal of the readings, so the queue waits for it. */
private fun dropsPhoneSensorChunk(status: Int?): Boolean = status != 404 && isPermanentRefusal(status)

suspend fun uploadPhoneSensorQueue(
  queue: List<PhoneSensorReading>,
  post: suspend (List<PhoneSensorReading>) -> PhoneSensorUploadOutcome,
  chunkSize: Int = 1000,
): List<PhoneSensorReading> {
  val chunks = queue.chunked(chunkSize)
  chunks.forEachIndexed { i, chunk ->
    val outcome = post(chunk)
    if (outcome is PhoneSensorUploadOutcome.Failed && !dropsPhoneSensorChunk(outcome.status)) return chunks.drop(i).flatten()
  }
  return emptyList()
}

/** Sends what waits for the account of [credentials], and nothing of another's. */
suspend fun sendPhoneSensorReadings(
  context: Context,
  httpClient: HttpClient,
  credentials: CredentialsManager.Credentials,
) {
  val queue = loadPhoneSensorQueue(context, credentials.account)
  if (queue.isEmpty()) return
  val remaining =
    withTimeoutOrNull(UPLOAD_TIMEOUT_MS) {
      uploadPhoneSensorQueue(queue, post = { chunk ->
        postPhoneSensorReadings(httpClient, credentials.apiUrl, credentials.authToken, chunk)
      })
    } ?: return
  val sent = queue.dropLast(remaining.size).toSet()
  if (sent.isNotEmpty()) removeSentPhoneSensorReadings(context, credentials.account, sent)
}
