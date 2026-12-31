package net.aurboda

import android.util.Log
import io.ktor.client.HttpClient
import io.ktor.client.request.delete
import io.ktor.client.request.get
import io.ktor.client.request.headers
import io.ktor.client.request.parameter
import io.ktor.client.request.post
import io.ktor.client.request.setBody
import io.ktor.client.statement.HttpResponse
import io.ktor.client.statement.bodyAsText
import io.ktor.http.ContentType
import io.ktor.http.HttpHeaders
import io.ktor.http.HttpStatusCode
import io.ktor.http.contentType
import io.ktor.http.isSuccess
import kotlinx.coroutines.CancellationException
import kotlinx.serialization.Serializable
import kotlinx.serialization.SerialName
import kotlinx.serialization.json.JsonObject
import net.aurboda.api.menu.defaultAppTabs
import net.aurboda.api.models.AddMetricBody
import net.aurboda.api.models.AddMetricResponse
import net.aurboda.api.models.MenuSettingsResponse
import net.aurboda.widget.TimerSpec

sealed class DataResult<out T> {
    data class Success<T>(val data: T) : DataResult<T>()
    data class Error(val message: String, val statusCode: Int? = null) : DataResult<Nothing>()
}

private val GATEWAY_STATUSES = setOf(502, 503, 504)

/** The server itself said nothing: no answer, one that is not its own (does not parse), or a proxy's that it is away. */
val DataResult.Error.isUnreachable: Boolean get() = statusCode == null || statusCode in GATEWAY_STATUSES

/** Flat goal progress for the widget — works for both metric and trend goals. */
@Serializable
data class WidgetGoalProgress(
    @SerialName(value = "id") val id: String,
    @SerialName(value = "title") val title: String,
    @SerialName(value = "current") val current: Double,
    @SerialName(value = "min") val min: Double? = null,
    @SerialName(value = "max") val max: Double? = null,
    @SerialName(value = "losing_tomorrow") val losingTomorrow: Double = 0.0,
    @SerialName(value = "unit") val unit: String = "",
    @SerialName(value = "streak_days") val streakDays: Int? = null,
    @SerialName(value = "streak_state") val streakState: String? = null,
    @SerialName(value = "streak_needed_today") val streakNeededToday: Double? = null,
)

@Serializable
data class WidgetGoalsProgressResponse(
    @SerialName(value = "success") val success: Boolean,
    @SerialName(value = "goals") val goals: List<WidgetGoalProgress>,
)

/**
 * What the menus need from the user's settings: the hidden and pinned pages, the places on the bottom bar and,
 * when the server says, whether the user is an admin.
 */
@Serializable
data class MenuSettings(
    @SerialName(value = "hidden_pages") val hiddenPages: List<String>,
    @SerialName(value = "is_admin") val isAdmin: Boolean?,
    @SerialName(value = "pinned_pages") val pinnedPages: List<String> = emptyList(),
    @SerialName(value = "app_tabs") val appTabs: List<String> = defaultAppTabs,
)

/**
 * The user's [MenuSettings] from `GET /user/settings/menu`, or null when the call failed. A server from
 * before that route answers 404, and then the full `GET /user/settings` carries the same fields.
 * Either body is read with the small generated model: the full settings' `goals` (`GoalOutput`) does not
 * decode natively, and the defaulted fields are optional, so an older body without them still reads.
 * The body is not logged: the full settings hold stored keys.
 */
suspend fun fetchMenuSettings(httpClient: HttpClient, apiUrl: String, authToken: String): MenuSettings? =
    try {
        var response = httpClient.get("$apiUrl/user/settings/menu") {
            headers { append(HttpHeaders.Authorization, "Bearer $authToken") }
        }
        if (response.status == HttpStatusCode.NotFound) {
            response = httpClient.get("$apiUrl/user/settings") {
                headers { append(HttpHeaders.Authorization, "Bearer $authToken") }
            }
        }
        if (response.status == HttpStatusCode.OK) {
            val settings = appJson.decodeFromString<MenuSettingsResponse>(response.bodyAsText())
            MenuSettings(
                hiddenPages = settings.hiddenPages ?: emptyList(),
                isAdmin = settings.isAdmin,
                pinnedPages = settings.pinnedPages ?: emptyList(),
                appTabs = settings.appTabs ?: defaultAppTabs,
            )
        } else {
            Log.w("DataApi", "Menu settings returned ${response.status}")
            null
        }
    } catch (e: CancellationException) {
        throw e
    } catch (e: Exception) {
        Log.w("DataApi", "Fetching menu settings failed: ${e.message}")
        null
    }

suspend fun fetchGoalsProgress(
    httpClient: HttpClient,
    serverUrl: String,
    authToken: String
): DataResult<WidgetGoalsProgressResponse> {
    return try {
        val url = "$serverUrl/goals/progress/widget"
        Log.d("DataApi", "Fetching widget goals progress from: $url")

        val response = httpClient.get(url) {
            headers { append(HttpHeaders.Authorization, "Bearer $authToken") }
        }

        if (response.status == HttpStatusCode.OK) {
            val body = response.bodyAsText()
            val parsed = appJson.decodeFromString<WidgetGoalsProgressResponse>(body)
            DataResult.Success(parsed)
        } else {
            Log.e("DataApi", "Goals progress error: ${response.status}")
            DataResult.Error("Server returned ${response.status}", response.status.value)
        }
    } catch (e: Exception) {
        Log.e("DataApi", "Error fetching goals progress", e)
        DataResult.Error(e.message ?: "Unknown error")
    }
}

fun formatZoneTime(seconds: Double): String {
    val totalMinutes = (seconds / 60).toInt()
    return if (totalMinutes >= 60) {
        val hours = totalMinutes / 60
        val mins = totalMinutes % 60
        if (mins > 0) "$hours h $mins min" else "$hours h"
    } else {
        "$totalMinutes min"
    }
}

@Serializable
data class AddActivityBody(
    @SerialName("activity_type") val activityType: String,
    @SerialName("start_time") val startTime: String,
    @SerialName("end_time") val endTime: String? = null,
    val title: String? = null,
    val notes: String? = null,
    val data: JsonObject? = null,
    val people: List<String>? = null,
    /** A client-chosen UUID: a retried create with the same id returns the activity instead of adding another. */
    val id: String? = null,
)

/** `ACTIVITY_PEOPLE_MAX` in `packages/api-spec/src/schemas/activities.ts`. */
const val ACTIVITY_PEOPLE_MAX = 20

@Serializable
data class AddedActivity(
    val id: String,
    @SerialName("activity_type") val activityType: String,
    @SerialName("start_time") val startTime: String,
    @SerialName("end_time") val endTime: String? = null,
    val title: String? = null,
    val notes: String? = null,
)

@Serializable
data class AddActivityResponse(
    val success: Boolean,
    val data: AddedActivity? = null,
    val error: String? = null,
)

/**
 * A refused write keeps its status, so a sync can tell a read-only account (402) or refused token (401) from a bad entry,
 * and the server's reason, so the app reads as the web does.
 */
fun writeError(status: HttpStatusCode, body: String): DataResult.Error =
    DataResult.Error(
        if (classifyHttpStatus(status.value) == HttpOutcome.ReadOnly) {
            readOnlyMessage(body)
        } else {
            errorBodyMessage(body) ?: "Server returned $status"
        },
        status.value,
    )

suspend fun postActivity(
    httpClient: HttpClient,
    serverUrl: String,
    authToken: String,
    body: AddActivityBody,
): DataResult<AddActivityResponse> {
    return try {
        val url = "$serverUrl/activities"
        Log.d("DataApi", "Posting activity to: $url")

        val response = httpClient.post(url) {
            headers { append(HttpHeaders.Authorization, "Bearer $authToken") }
            contentType(ContentType.Application.Json)
            setBody(appJson.encodeToString(AddActivityBody.serializer(), body))
        }

        if (response.status == HttpStatusCode.Created || response.status == HttpStatusCode.OK) {
            val parsed = appJson.decodeFromString<AddActivityResponse>(response.bodyAsText())
            DataResult.Success(parsed)
        } else {
            val errorBody = response.bodyAsText()
            Log.e("DataApi", "Add activity error: ${response.status}")
            writeError(response.status, errorBody)
        }
    } catch (e: Exception) {
        Log.e("DataApi", "Error posting activity", e)
        DataResult.Error(e.message ?: "Unknown error")
    }
}

suspend fun postMetric(
    httpClient: HttpClient,
    serverUrl: String,
    authToken: String,
    body: AddMetricBody,
): DataResult<AddMetricResponse> {
    return try {
        val url = "$serverUrl/metrics"
        Log.d("DataApi", "Posting metric to: $url")

        val response = httpClient.post(url) {
            headers { append(HttpHeaders.Authorization, "Bearer $authToken") }
            contentType(ContentType.Application.Json)
            setBody(appJson.encodeToString(AddMetricBody.serializer(), body))
        }

        if (response.status == HttpStatusCode.Created || response.status == HttpStatusCode.OK) {
            val parsed = appJson.decodeFromString<AddMetricResponse>(response.bodyAsText())
            DataResult.Success(parsed)
        } else {
            val errorBody = response.bodyAsText()
            Log.e("DataApi", "Add metric error: ${response.status}")
            writeError(response.status, errorBody)
        }
    } catch (e: Exception) {
        Log.e("DataApi", "Error posting metric", e)
        DataResult.Error(e.message ?: "Unknown error")
    }
}

@Serializable
data class AddEntityCommentBody(
    val content: String,
    @SerialName("entity_id") val entityId: String,
    @SerialName("entity_type") val entityType: String,
)

/** A comment on an entity is a note on it, as the web's `addEntityComment` posts. */
suspend fun postEntityComment(
    httpClient: HttpClient,
    serverUrl: String,
    authToken: String,
    entityType: String,
    entityId: String,
    content: String,
): DataResult<Unit> {
    return try {
        val response = httpClient.post("$serverUrl/notes") {
            headers { append(HttpHeaders.Authorization, "Bearer $authToken") }
            contentType(ContentType.Application.Json)
            setBody(
                appJson.encodeToString(
                    AddEntityCommentBody.serializer(),
                    AddEntityCommentBody(content = content, entityId = entityId, entityType = entityType),
                ),
            )
        }

        if (response.status == HttpStatusCode.Created || response.status == HttpStatusCode.OK) {
            DataResult.Success(Unit)
        } else {
            val errorBody = response.bodyAsText()
            Log.e("DataApi", "Add comment error: ${response.status}")
            writeError(response.status, errorBody)
        }
    } catch (e: Exception) {
        Log.e("DataApi", "Error posting comment", e)
        DataResult.Error(e.message ?: "Unknown error")
    }
}

/** The fields of `Person` the With picker uses. */
@Serializable
data class PersonOption(
    val id: String,
    val name: String,
    val relationship: String? = null,
    val archived: Boolean = false,
)

@Serializable
data class PeopleListResponse(
    val success: Boolean,
    val people: List<PersonOption>? = null,
)

suspend fun fetchPeople(
    httpClient: HttpClient,
    serverUrl: String,
    authToken: String,
): DataResult<List<PersonOption>> {
    return try {
        val url = "$serverUrl/people"
        Log.d("DataApi", "Fetching people from: $url")

        val response = httpClient.get(url) {
            headers { append(HttpHeaders.Authorization, "Bearer $authToken") }
        }

        if (response.status == HttpStatusCode.OK) {
            val parsed = appJson.decodeFromString<PeopleListResponse>(response.bodyAsText())
            DataResult.Success((parsed.people ?: emptyList()).filter { !it.archived })
        } else {
            Log.e("DataApi", "People error: ${response.status}")
            DataResult.Error("Server returned ${response.status}", response.status.value)
        }
    } catch (e: Exception) {
        Log.e("DataApi", "Error fetching people", e)
        DataResult.Error(e.message ?: "Unknown error")
    }
}

@Serializable
data class DataFieldDefinition(
    val name: String,
    val type: String,
    val label: String? = null,
    val required: Boolean? = null,
    val unit: String? = null,
    @SerialName("enum_values") val enumValues: List<String>? = null,
    @SerialName("show_in_summary") val showInSummary: Boolean? = null,
    val min: Double? = null,
    val max: Double? = null,
)

@Serializable
data class DataSchemaDefinition(
    val fields: List<DataFieldDefinition>,
)

@Serializable
data class ActivityTypeDefinition(
    val name: String,
    @SerialName("display_name") val displayName: String,
    @SerialName("display_category") val displayCategory: String? = null,
    val color: String? = null,
    val icon: String? = null,
    @SerialName("is_builtin") val isBuiltin: Boolean = false,
    @SerialName("data_schema") val dataSchema: DataSchemaDefinition? = null,
    @SerialName("parent_type") val parentType: String? = null,
    val timers: List<TimerSpec> = emptyList(),
)

@Serializable
data class ActivityTypeDefinitionsResponse(
    val success: Boolean,
    val data: List<ActivityTypeDefinition>,
)

suspend fun fetchActivityTypes(
    httpClient: HttpClient,
    serverUrl: String,
    authToken: String,
): DataResult<List<ActivityTypeDefinition>> {
    return try {
        val url = "$serverUrl/activity-types"
        Log.d("DataApi", "Fetching activity types from: $url")

        val response = httpClient.get(url) {
            headers { append(HttpHeaders.Authorization, "Bearer $authToken") }
        }

        if (response.status == HttpStatusCode.OK) {
            val parsed = appJson.decodeFromString<ActivityTypeDefinitionsResponse>(response.bodyAsText())
            DataResult.Success(parsed.data)
        } else {
            Log.e("DataApi", "Activity types error: ${response.status}")
            DataResult.Error("Server returned ${response.status}", response.status.value)
        }
    } catch (e: Exception) {
        Log.e("DataApi", "Error fetching activity types", e)
        DataResult.Error(e.message ?: "Unknown error")
    }
}

/**
 * The fields of `ActivityTypeCatalogEntry` the Add tab uses. Not the generated model: its variants' `data`
 * values decode into an empty class, so any catalogue with a variant would fail to decode.
 */
@Serializable
data class CatalogActivityType(
    val name: String,
    @SerialName("display_name") val displayName: String,
    @SerialName("display_category") val displayCategory: String? = null,
    val color: String? = null,
    val icon: String? = null,
    val aliases: List<String> = emptyList(),
    @SerialName("data_schema") val dataSchema: DataSchemaDefinition? = null,
    @SerialName("parent_type") val parentType: String? = null,
    @SerialName("in_use") val inUse: Boolean = false,
)

@Serializable
data class ActivityTypeCatalogEntries(
    val entries: List<CatalogActivityType> = emptyList(),
)

@Serializable
data class ActivityTypeCatalogListResponse(
    val success: Boolean,
    val data: ActivityTypeCatalogEntries? = null,
)

suspend fun fetchActivityTypeCatalog(
    httpClient: HttpClient,
    serverUrl: String,
    authToken: String,
): DataResult<List<CatalogActivityType>> {
    return try {
        val url = "$serverUrl/activity-type-catalog"
        Log.d("DataApi", "Fetching activity type catalogue from: $url")

        val response = httpClient.get(url) {
            headers { append(HttpHeaders.Authorization, "Bearer $authToken") }
        }

        if (response.status == HttpStatusCode.OK) {
            val parsed = appJson.decodeFromString<ActivityTypeCatalogListResponse>(response.bodyAsText())
            DataResult.Success(parsed.data?.entries ?: emptyList())
        } else {
            Log.e("DataApi", "Activity type catalogue error: ${response.status}")
            DataResult.Error("Server returned ${response.status}", response.status.value)
        }
    } catch (e: Exception) {
        Log.e("DataApi", "Error fetching activity type catalogue", e)
        DataResult.Error(e.message ?: "Unknown error")
    }
}

@Serializable
data class CustomMetricDefinition(
    val name: String,
    val unit: String? = null,
    val description: String? = null,
    /** "sum" or "avg"; a string, so a value added later doesn't fail the whole list's decode. */
    val aggregation: String? = null,
)

@Serializable
data class CustomMetricsListResponse(
    val success: Boolean,
    val data: List<CustomMetricDefinition>? = null,
)

suspend fun fetchCustomMetrics(
    httpClient: HttpClient,
    serverUrl: String,
    authToken: String,
): DataResult<List<CustomMetricDefinition>> {
    return try {
        val url = "$serverUrl/metrics/custom"
        Log.d("DataApi", "Fetching custom metrics from: $url")

        val response = httpClient.get(url) {
            headers { append(HttpHeaders.Authorization, "Bearer $authToken") }
        }

        if (response.status == HttpStatusCode.OK) {
            val parsed = appJson.decodeFromString<CustomMetricsListResponse>(response.bodyAsText())
            DataResult.Success(parsed.data ?: emptyList())
        } else {
            Log.e("DataApi", "Custom metrics error: ${response.status}")
            DataResult.Error("Server returned ${response.status}", response.status.value)
        }
    } catch (e: Exception) {
        Log.e("DataApi", "Error fetching custom metrics", e)
        DataResult.Error(e.message ?: "Unknown error")
    }
}

@Serializable
data class CatalogMetricUnit(
    val unit: String,
    val aliases: List<String>? = null,
)

/** The fields of `MetricCatalogEntry` the Add tab uses; a new catalogue group must not fail the decode. */
@Serializable
data class CatalogMetric(
    val name: String,
    @SerialName("display_name") val displayName: String,
    val unit: String,
    val units: List<CatalogMetricUnit> = emptyList(),
    val aliases: List<String> = emptyList(),
    @SerialName("unit_aliases") val unitAliases: List<String>? = null,
    @SerialName("in_use") val inUse: Boolean = false,
    @SerialName("in_use_unit") val inUseUnit: String? = null,
)

@Serializable
data class MetricCatalogEntries(
    val entries: List<CatalogMetric> = emptyList(),
)

@Serializable
data class MetricCatalogListResponse(
    val success: Boolean,
    val data: MetricCatalogEntries? = null,
)

suspend fun fetchMetricCatalog(
    httpClient: HttpClient,
    serverUrl: String,
    authToken: String,
): DataResult<List<CatalogMetric>> {
    return try {
        val url = "$serverUrl/metric-catalog"
        Log.d("DataApi", "Fetching metric catalogue from: $url")

        val response = httpClient.get(url) {
            headers { append(HttpHeaders.Authorization, "Bearer $authToken") }
        }

        if (response.status == HttpStatusCode.OK) {
            val parsed = appJson.decodeFromString<MetricCatalogListResponse>(response.bodyAsText())
            DataResult.Success(parsed.data?.entries ?: emptyList())
        } else {
            Log.e("DataApi", "Metric catalogue error: ${response.status}")
            DataResult.Error("Server returned ${response.status}", response.status.value)
        }
    } catch (e: Exception) {
        Log.e("DataApi", "Error fetching metric catalogue", e)
        DataResult.Error(e.message ?: "Unknown error")
    }
}

@Serializable
data class TimerStartBody(
    val id: String,
    @SerialName("activity_type") val activityType: String,
    @SerialName("start_time") val startTime: String,
    @SerialName("timer_id") val timerId: String? = null,
)

@Serializable
data class TimerStopBody(
    @SerialName("end_time") val endTime: String,
)

/** The fields of an activity the timer widgets use. */
@Serializable
data class TimerActivity(
    val id: String? = null,
    @SerialName("activity_type") val activityType: String,
    @SerialName("start_time") val startTime: String,
    @SerialName("end_time") val endTime: String? = null,
    val title: String? = null,
)

@Serializable
data class TimerActivityResponse(
    val success: Boolean,
    val data: TimerActivity? = null,
    val error: String? = null,
)

@Serializable
data class TimerActivitiesResponse(
    val success: Boolean,
    val data: List<TimerActivity> = emptyList(),
)

suspend fun startTimerActivity(
    httpClient: HttpClient,
    apiUrl: String,
    authToken: String,
    body: TimerStartBody,
): DataResult<TimerActivity> =
    timerActivityWrite("start activity") {
        httpClient.post("$apiUrl/activities/start") {
            headers { append(HttpHeaders.Authorization, "Bearer $authToken") }
            contentType(ContentType.Application.Json)
            setBody(appJson.encodeToString(TimerStartBody.serializer(), body))
        }
    }

suspend fun stopTimerActivity(
    httpClient: HttpClient,
    apiUrl: String,
    authToken: String,
    id: String,
    body: TimerStopBody,
): DataResult<TimerActivity> =
    timerActivityWrite("stop activity") {
        httpClient.post("$apiUrl/activities/${urlEncode(id)}/stop") {
            headers { append(HttpHeaders.Authorization, "Bearer $authToken") }
            contentType(ContentType.Application.Json)
            setBody(appJson.encodeToString(TimerStopBody.serializer(), body))
        }
    }

suspend fun deleteActivityById(
    httpClient: HttpClient,
    apiUrl: String,
    authToken: String,
    id: String,
): DataResult<Unit> =
    try {
        val response =
            httpClient.delete("$apiUrl/activities/${urlEncode(id)}") {
                headers { append(HttpHeaders.Authorization, "Bearer $authToken") }
            }
        if (response.status.isSuccess()) {
            DataResult.Success(Unit)
        } else {
            val errorBody = response.bodyAsText()
            Log.e("DataApi", "Delete activity error: ${response.status}")
            writeError(response.status, errorBody)
        }
    } catch (e: CancellationException) {
        throw e
    } catch (e: Exception) {
        Log.e("DataApi", "Error deleting activity", e)
        DataResult.Error(e.message ?: "Unknown error")
    }

suspend fun fetchRunningActivities(
    httpClient: HttpClient,
    apiUrl: String,
    authToken: String,
): DataResult<List<TimerActivity>> =
    timerActivitiesRead("running activities") {
        httpClient.get("$apiUrl/activities/running") {
            headers { append(HttpHeaders.Authorization, "Bearer $authToken") }
        }
    }

suspend fun fetchActivitiesInRange(
    httpClient: HttpClient,
    apiUrl: String,
    authToken: String,
    start: String,
    end: String,
    types: List<String>,
): DataResult<List<TimerActivity>> =
    timerActivitiesRead("activities") {
        httpClient.get("$apiUrl/activities") {
            headers { append(HttpHeaders.Authorization, "Bearer $authToken") }
            parameter("start", start)
            parameter("end", end)
            if (types.isNotEmpty()) parameter("types", types.joinToString(","))
        }
    }

private suspend fun timerActivityWrite(
    what: String,
    send: suspend () -> HttpResponse,
): DataResult<TimerActivity> =
    try {
        val response = send()
        val body = response.bodyAsText()
        if (response.status.isSuccess()) {
            val data = appJson.decodeFromString<TimerActivityResponse>(body).data
            if (data?.id != null) DataResult.Success(data) else DataResult.Error("No activity in the answer", response.status.value)
        } else {
            Log.e("DataApi", "Timer $what error: ${response.status}")
            writeError(response.status, body)
        }
    } catch (e: CancellationException) {
        throw e
    } catch (e: Exception) {
        Log.e("DataApi", "Error on timer $what", e)
        DataResult.Error(e.message ?: "Unknown error")
    }

private suspend fun timerActivitiesRead(
    what: String,
    send: suspend () -> HttpResponse,
): DataResult<List<TimerActivity>> =
    try {
        val response = send()
        if (response.status == HttpStatusCode.OK) {
            DataResult.Success(appJson.decodeFromString<TimerActivitiesResponse>(response.bodyAsText()).data)
        } else {
            Log.e("DataApi", "Timer $what error: ${response.status}")
            DataResult.Error("Server returned ${response.status}", response.status.value)
        }
    } catch (e: CancellationException) {
        throw e
    } catch (e: Exception) {
        Log.e("DataApi", "Error fetching timer $what", e)
        DataResult.Error(e.message ?: "Unknown error")
    }
