package net.aurboda.widget

import android.util.Log
import io.ktor.client.HttpClient
import io.ktor.client.request.get
import io.ktor.client.request.headers
import io.ktor.client.request.parameter
import io.ktor.client.statement.bodyAsText
import io.ktor.http.HttpHeaders
import io.ktor.http.HttpStatusCode
import kotlinx.coroutines.CancellationException
import kotlinx.serialization.DeserializationStrategy
import net.aurboda.DataResult
import net.aurboda.api.models.LatestSleepResponse
import net.aurboda.api.models.PeriodSummaryResponse
import net.aurboda.api.models.QueryMetricsBucketedResponse
import net.aurboda.api.models.QueryMetricsResponse
import net.aurboda.appJson
import net.aurboda.urlEncode
import java.time.Instant
import java.time.ZoneId
import java.time.ZoneOffset

private const val TAG = "WidgetDataApi"

/** One metric's samples in [start, end] — `GET /metrics/:metric`, what the web Sparkline card plots. */
suspend fun fetchMetricSeries(
    httpClient: HttpClient,
    apiUrl: String,
    authToken: String,
    metric: String,
    start: Instant,
    end: Instant,
): DataResult<QueryMetricsResponse> =
    getJson(
        httpClient,
        "$apiUrl/metrics/${urlEncode(metric)}",
        authToken,
        QueryMetricsResponse.serializer(),
        mapOf("start" to start.toString(), "end" to end.toString()),
    )

/**
 * One metric's [bucket]-wide buckets (`1d`, `6h`, …) in [start, end], laid from [start] in
 * [zone] — `GET /metrics/bucketed`, whose daily `sum` is the day's total after the
 * trusted-source dedup. A fixed-offset zone is left out (UTC buckets): the server takes IANA
 * names only.
 */
suspend fun fetchMetricBuckets(
    httpClient: HttpClient,
    apiUrl: String,
    authToken: String,
    metric: String,
    start: Instant,
    end: Instant,
    bucket: String,
    zone: ZoneId,
): DataResult<QueryMetricsBucketedResponse> {
    val query = mutableMapOf("start" to start.toString(), "end" to end.toString(), "bucket" to bucket, "metrics" to metric)
    if (zone !is ZoneOffset) query["tz"] = zone.id
    return getJson(httpClient, "$apiUrl/metrics/bucketed", authToken, QueryMetricsBucketedResponse.serializer(), query)
}

/** Average, count and change against the period before for [metrics] — `GET /period-summary`. */
suspend fun fetchPeriodSummary(
    httpClient: HttpClient,
    apiUrl: String,
    authToken: String,
    metrics: List<String>,
    start: Instant,
    end: Instant,
): DataResult<PeriodSummaryResponse> =
    getJson(
        httpClient,
        "$apiUrl/period-summary",
        authToken,
        PeriodSummaryResponse.serializer(),
        mapOf("start" to start.toString(), "end" to end.toString(), "metrics" to metrics.joinToString(",")),
    )

/** The most recent sleep that ended in the last 36 hours (`data` is null without one) — `GET /latest-sleep`. */
suspend fun fetchLatestSleep(
    httpClient: HttpClient,
    apiUrl: String,
    authToken: String,
): DataResult<LatestSleepResponse> =
    getJson(httpClient, "$apiUrl/latest-sleep", authToken, LatestSleepResponse.serializer(), emptyMap())

private suspend fun <T> getJson(
    httpClient: HttpClient,
    url: String,
    authToken: String,
    deserializer: DeserializationStrategy<T>,
    query: Map<String, String>,
): DataResult<T> =
    try {
        val response = httpClient.get(url) {
            headers { append(HttpHeaders.Authorization, "Bearer $authToken") }
            for ((key, value) in query) parameter(key, value)
        }
        if (response.status == HttpStatusCode.OK) {
            DataResult.Success(appJson.decodeFromString(deserializer, response.bodyAsText()))
        } else {
            Log.w(TAG, "GET $url failed: ${response.status}")
            DataResult.Error("Server returned ${response.status}", response.status.value)
        }
    } catch (e: CancellationException) {
        // A stopped worker must stop, not carry on with a fake "error" result.
        throw e
    } catch (e: Exception) {
        Log.e(TAG, "GET $url threw", e)
        DataResult.Error(e.message ?: "Unknown error")
    }
