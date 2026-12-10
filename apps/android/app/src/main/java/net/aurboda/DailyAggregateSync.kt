package net.aurboda

import android.util.Log
import androidx.health.connect.client.HealthConnectClient
import androidx.health.connect.client.aggregate.AggregateMetric
import androidx.health.connect.client.aggregate.AggregationResult
import androidx.health.connect.client.records.ActiveCaloriesBurnedRecord
import androidx.health.connect.client.records.DistanceRecord
import androidx.health.connect.client.records.FloorsClimbedRecord
import androidx.health.connect.client.records.Record
import androidx.health.connect.client.records.StepsRecord
import androidx.health.connect.client.records.TotalCaloriesBurnedRecord
import androidx.health.connect.client.request.AggregateRequest
import androidx.health.connect.client.time.TimeRangeFilter
import io.ktor.client.HttpClient
import io.ktor.client.request.headers
import io.ktor.client.request.post
import io.ktor.client.request.setBody
import io.ktor.http.ContentType
import io.ktor.http.HttpHeaders
import io.ktor.http.HttpStatusCode
import io.ktor.http.contentType
import net.aurboda.api.models.DailyAggregate
import net.aurboda.api.models.DailyAggregatesBody
import java.time.LocalDate
import java.time.ZoneId
import kotlin.reflect.KClass

private const val TAG = "DailyAggregateSync"

data class AggregatableMetric(
  val aggregateMetric: AggregateMetric<*>,
  val dailyMetric: DailyAggregate.Metric,
  val recordClass: KClass<out Record>,
)

val allAggregatableMetrics: List<AggregatableMetric> =
  listOf(
    AggregatableMetric(StepsRecord.COUNT_TOTAL, DailyAggregate.Metric.steps, StepsRecord::class),
    AggregatableMetric(DistanceRecord.DISTANCE_TOTAL, DailyAggregate.Metric.distance, DistanceRecord::class),
    AggregatableMetric(
      ActiveCaloriesBurnedRecord.ACTIVE_CALORIES_TOTAL,
      DailyAggregate.Metric.calories_active,
      ActiveCaloriesBurnedRecord::class,
    ),
    AggregatableMetric(TotalCaloriesBurnedRecord.ENERGY_TOTAL, DailyAggregate.Metric.calories_total, TotalCaloriesBurnedRecord::class),
    AggregatableMetric(FloorsClimbedRecord.FLOORS_CLIMBED_TOTAL, DailyAggregate.Metric.floors_climbed, FloorsClimbedRecord::class),
  )

/** One `aggregate` call for all of [metrics] over [date]'s local day in [zone]. */
suspend fun fetchDayTotals(
  healthConnectClient: HealthConnectClient,
  date: LocalDate,
  zone: ZoneId,
  metrics: List<AggregatableMetric>,
): DayTotals {
  val result =
    healthConnectClient.aggregate(
      AggregateRequest(
        metrics = metrics.map { it.aggregateMetric }.toSet(),
        timeRangeFilter =
          TimeRangeFilter.between(
            date.atStartOfDay(zone).toInstant(),
            date.plusDays(1).atStartOfDay(zone).toInstant(),
          ),
      ),
    )
  val values =
    metrics
      .mapNotNull { metric -> aggregateValue(result, metric.aggregateMetric)?.let { metric.dailyMetric to it } }
      .toMap()
  Log.d(TAG, "Totals for $date: $values")
  return DayTotals(values = values, dataOrigins = result.dataOrigins.map { it.packageName })
}

private fun aggregateValue(
  result: AggregationResult,
  metric: AggregateMetric<*>,
): Double? =
  when (metric) {
    StepsRecord.COUNT_TOTAL -> result[StepsRecord.COUNT_TOTAL]?.toDouble()
    DistanceRecord.DISTANCE_TOTAL -> result[DistanceRecord.DISTANCE_TOTAL]?.inMeters
    ActiveCaloriesBurnedRecord.ACTIVE_CALORIES_TOTAL ->
      result[ActiveCaloriesBurnedRecord.ACTIVE_CALORIES_TOTAL]?.inKilocalories
    TotalCaloriesBurnedRecord.ENERGY_TOTAL -> result[TotalCaloriesBurnedRecord.ENERGY_TOTAL]?.inKilocalories
    FloorsClimbedRecord.FLOORS_CLIMBED_TOTAL -> result[FloorsClimbedRecord.FLOORS_CLIMBED_TOTAL]
    else -> null
  }

/**
 * @return [PostResult.Success] when sent (or there is nothing to send), otherwise the failure.
 */
suspend fun sendDailyAggregates(
  aggregates: List<DailyAggregate>,
  serverUrl: String,
  authToken: String,
  httpClient: HttpClient,
  reporter: SyncProgressReporter = NoOpSyncProgressReporter,
): PostResult {
  if (aggregates.isEmpty()) {
    Log.d(TAG, "No aggregates to send")
    reporter.updateStage(SyncStage.DailyAggregates) {
      it.copy(status = SyncStageStatus.Done, message = "Up to date")
    }
    return PostResult.Success
  }

  reporter.updateStage(SyncStage.DailyAggregates) {
    it.copy(
      status = SyncStageStatus.Active,
      message = "Sending ${aggregates.size} day-aggregates",
      sentRecords = 0,
    )
  }
  aggregates
    .mapNotNull {
      runCatching { LocalDate.parse(it.date).atStartOfDay(ZoneId.systemDefault()).toInstant() }.getOrNull()
    }.minOrNull()
    ?.let(reporter::reportDataInstant)

  val postData = DailyAggregatesBody(data = aggregates)
  return try {
    val response =
      httpClient.post("$serverUrl/sync/daily-aggregates") {
        contentType(ContentType.Application.Json)
        headers { append(HttpHeaders.Authorization, "Bearer $authToken") }
        setBody(postData)
      }
    val ok = response.status == HttpStatusCode.OK || response.status == HttpStatusCode.Created
    Log.d(TAG, "Daily aggregates response: ${response.status} (${aggregates.size} aggregates)")
    val result = if (ok) PostResult.Success else httpErrorOf(response)
    reporter.updateStage(SyncStage.DailyAggregates) {
      if (ok) {
        it.copy(status = SyncStageStatus.Done, sentRecords = aggregates.size, message = "${aggregates.size} aggregates sent")
      } else {
        it.copy(status = SyncStageStatus.Failed, errorMessage = result.errorMessage())
      }
    }
    result
  } catch (e: Exception) {
    Log.e(TAG, "Error posting daily aggregates: ${e.message}", e)
    reporter.updateStage(SyncStage.DailyAggregates) {
      it.copy(status = SyncStageStatus.Failed, errorMessage = e.message)
    }
    PostResult.NetworkError(e.message ?: "Unknown error")
  }
}
