package net.aurboda

import org.json.JSONObject
import java.net.HttpURLConnection
import java.net.URL

/** The backend's REST API, for what an emulator test sets up around the app: JSON in, JSON out. */
class EmulatorApi(private val serverUrl: String) {
  class Answer(val status: Int, val body: JSONObject)

  fun send(method: String, path: String, body: JSONObject? = null, token: String? = null): Answer {
    val connection = URL("$serverUrl/api$path").openConnection() as HttpURLConnection
    try {
      connection.requestMethod = method
      connection.connectTimeout = TIMEOUT_MS
      connection.readTimeout = TIMEOUT_MS
      connection.setRequestProperty("Accept", "application/json")
      token?.let { connection.setRequestProperty("Authorization", "Bearer $it") }
      if (body != null) {
        connection.doOutput = true
        connection.setRequestProperty("Content-Type", "application/json")
        connection.outputStream.use { it.write(body.toString().toByteArray(Charsets.UTF_8)) }
      }
      val status = connection.responseCode
      val stream = if (status < 400) connection.inputStream else connection.errorStream
      val text = stream?.bufferedReader()?.use { it.readText() }.orEmpty()
      return Answer(status, if (text.isBlank()) JSONObject() else JSONObject(text))
    } finally {
      connection.disconnect()
    }
  }

  /** [send], failing the test on anything but a 2xx answer. */
  fun expect(method: String, path: String, body: JSONObject? = null, token: String? = null): JSONObject {
    val answer = send(method, path, body, token)
    check(answer.status in 200..299) { "$method $path answered ${answer.status}: ${answer.body}" }
    return answer.body
  }

  private companion object {
    const val TIMEOUT_MS = 30_000
  }
}
