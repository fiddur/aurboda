package net.aurboda

import android.content.Context
import io.ktor.client.HttpClient

/**
 * Refetch the Add tab's cached "in use" lists after sending entries that adopted a catalogue
 * entry, as the Add tab does after sending one online, so the entry no longer shows under the
 * catalogue. A failed fetch keeps the cache as it is.
 *
 * @return true when it refetched anything.
 */
suspend fun refreshInUseLists(
    context: Context,
    httpClient: HttpClient,
    apiUrl: String,
    authToken: String,
    sent: List<PendingPayload>,
    activityTypes: List<ActivityTypeDefinition>,
): Boolean {
    if (sent.isEmpty()) return false
    val adoptions = catalogAdoptions(
        sent,
        activityTypes,
        getCachedActivityTypeCatalog(context),
        getCachedMetricCatalog(context),
    )
    if (adoptions.activityTypes) {
        val types = fetchActivityTypes(httpClient, apiUrl, authToken)
        if (types is DataResult.Success) cacheActivityTypes(context, types.data)
        val typeCatalog = fetchActivityTypeCatalog(httpClient, apiUrl, authToken)
        if (typeCatalog is DataResult.Success) cacheActivityTypeCatalog(context, typeCatalog.data)
    }
    if (adoptions.metrics) {
        val metrics = fetchCustomMetrics(httpClient, apiUrl, authToken)
        if (metrics is DataResult.Success) cacheCustomMetrics(context, metrics.data)
        val metricCatalog = fetchMetricCatalog(httpClient, apiUrl, authToken)
        if (metricCatalog is DataResult.Success) cacheMetricCatalog(context, metricCatalog.data)
    }
    return adoptions.activityTypes || adoptions.metrics
}

/** Refetch the people the With picker offers. A failed fetch keeps the cache as it is. */
suspend fun refreshCachedPeople(
    context: Context,
    httpClient: HttpClient,
    apiUrl: String,
    authToken: String,
) {
    val people = fetchPeople(httpClient, apiUrl, authToken)
    if (people is DataResult.Success) cachePeople(context, people.data)
}
