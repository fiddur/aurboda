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
    credentials: CredentialsManager.Credentials,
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
    if (adoptions.activityTypes) refreshActivityTypes(context, httpClient, credentials)
    if (adoptions.metrics) {
        val metrics = fetchCustomMetrics(httpClient, credentials.apiUrl, credentials.authToken)
        if (metrics is DataResult.Success) cacheCustomMetrics(context, credentials, metrics.data)
        val metricCatalog = fetchMetricCatalog(httpClient, credentials.apiUrl, credentials.authToken)
        if (metricCatalog is DataResult.Success) cacheMetricCatalog(context, credentials, metricCatalog.data)
    }
    return adoptions.activityTypes || adoptions.metrics
}

private suspend fun refreshActivityTypes(context: Context, httpClient: HttpClient, credentials: CredentialsManager.Credentials) {
    val types = fetchActivityTypes(httpClient, credentials.apiUrl, credentials.authToken)
    if (types is DataResult.Success) cacheActivityTypes(context, credentials, types.data)
    val typeCatalog = fetchActivityTypeCatalog(httpClient, credentials.apiUrl, credentials.authToken)
    if (typeCatalog is DataResult.Success) cacheActivityTypeCatalog(context, credentials, typeCatalog.data)
}

/** Fetch the activity types when none are kept, as after [clearCachedLists]: the timer widgets only read them. */
suspend fun refillActivityTypes(context: Context, httpClient: HttpClient, credentials: CredentialsManager.Credentials) {
    if (!hasCachedActivityTypes(context)) refreshActivityTypes(context, httpClient, credentials)
}

/** Refetch the people the With picker offers. A failed fetch keeps the cache as it is. */
suspend fun refreshCachedPeople(
    context: Context,
    httpClient: HttpClient,
    credentials: CredentialsManager.Credentials,
) {
    val people = fetchPeople(httpClient, credentials.apiUrl, credentials.authToken)
    if (people is DataResult.Success) cachePeople(context, credentials, people.data)
}
