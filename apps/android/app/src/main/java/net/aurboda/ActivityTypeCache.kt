package net.aurboda

import android.content.Context
import android.util.Log
import kotlinx.coroutines.flow.MutableStateFlow
import kotlinx.coroutines.flow.StateFlow
import kotlinx.coroutines.flow.asStateFlow
import kotlinx.coroutines.flow.update
import kotlinx.serialization.encodeToString

private const val TAG = "ActivityTypeCache"
private const val PREFS_NAME = "ActivityTypeCache"
private const val TYPES_KEY = "activity_types"
private const val CUSTOM_METRICS_KEY = "custom_metrics"
private const val ACTIVITY_TYPE_CATALOG_KEY = "activity_type_catalog"
private const val METRIC_CATALOG_KEY = "metric_catalog"
private const val PEOPLE_KEY = "people"

val defaultActivityTypes = listOf(
    ActivityTypeDefinition(name = "sleep", displayName = "Sleep", isBuiltin = true),
    ActivityTypeDefinition(name = "exercise", displayName = "Exercise", isBuiltin = true),
    ActivityTypeDefinition(name = "meditation", displayName = "Meditation", isBuiltin = true),
    ActivityTypeDefinition(name = "nap", displayName = "Nap", isBuiltin = true),
    ActivityTypeDefinition(name = "rest", displayName = "Rest", isBuiltin = true),
)

/** Keeps [items] unless another account, or nobody, is signed in by now, or the store that says so cannot be read. */
private inline fun <reified T> cacheList(context: Context, credentials: CredentialsManager.Credentials, key: String, items: List<T>) {
    val json = appJson.encodeToString(items)
    try {
        CredentialsManager.whileSignedInTo(context, credentials) {
            context.getSharedPreferences(PREFS_NAME, Context.MODE_PRIVATE).edit().putString(key, json).apply()
            Log.d(TAG, "Cached ${items.size} $key")
        }
    } catch (e: Exception) {
        Log.w(TAG, "Not caching $key", e)
    }
}

fun hasCachedActivityTypes(context: Context): Boolean =
    context.getSharedPreferences(PREFS_NAME, Context.MODE_PRIVATE).contains(TYPES_KEY)

fun getCachedActivityTypes(context: Context): List<ActivityTypeDefinition> {
    val prefs = context.getSharedPreferences(PREFS_NAME, Context.MODE_PRIVATE)
    val json = prefs.getString(TYPES_KEY, null) ?: return defaultActivityTypes
    return try {
        appJson.decodeFromString<List<ActivityTypeDefinition>>(json)
    } catch (e: Exception) {
        Log.e(TAG, "Failed to decode cached activity types", e)
        defaultActivityTypes
    }
}

fun cacheActivityTypes(context: Context, credentials: CredentialsManager.Credentials, types: List<ActivityTypeDefinition>) =
    cacheList(context, credentials, TYPES_KEY, types)

fun getCachedCustomMetrics(context: Context): List<CustomMetricDefinition> {
    val prefs = context.getSharedPreferences(PREFS_NAME, Context.MODE_PRIVATE)
    val json = prefs.getString(CUSTOM_METRICS_KEY, null) ?: return emptyList()
    return try {
        appJson.decodeFromString<List<CustomMetricDefinition>>(json)
    } catch (e: Exception) {
        Log.e(TAG, "Failed to decode cached custom metrics", e)
        emptyList()
    }
}

fun cacheCustomMetrics(context: Context, credentials: CredentialsManager.Credentials, metrics: List<CustomMetricDefinition>) =
    cacheList(context, credentials, CUSTOM_METRICS_KEY, metrics)

fun getCachedActivityTypeCatalog(context: Context): List<CatalogActivityType> {
    val prefs = context.getSharedPreferences(PREFS_NAME, Context.MODE_PRIVATE)
    val json = prefs.getString(ACTIVITY_TYPE_CATALOG_KEY, null) ?: return emptyList()
    return try {
        appJson.decodeFromString<List<CatalogActivityType>>(json)
    } catch (e: Exception) {
        Log.e(TAG, "Failed to decode cached activity type catalogue", e)
        emptyList()
    }
}

fun cacheActivityTypeCatalog(context: Context, credentials: CredentialsManager.Credentials, entries: List<CatalogActivityType>) =
    cacheList(context, credentials, ACTIVITY_TYPE_CATALOG_KEY, entries)

fun getCachedMetricCatalog(context: Context): List<CatalogMetric> {
    val prefs = context.getSharedPreferences(PREFS_NAME, Context.MODE_PRIVATE)
    val json = prefs.getString(METRIC_CATALOG_KEY, null) ?: return emptyList()
    return try {
        appJson.decodeFromString<List<CatalogMetric>>(json)
    } catch (e: Exception) {
        Log.e(TAG, "Failed to decode cached metric catalogue", e)
        emptyList()
    }
}

fun cacheMetricCatalog(context: Context, credentials: CredentialsManager.Credentials, entries: List<CatalogMetric>) =
    cacheList(context, credentials, METRIC_CATALOG_KEY, entries)

fun getCachedPeople(context: Context): List<PersonOption> {
    val prefs = context.getSharedPreferences(PREFS_NAME, Context.MODE_PRIVATE)
    val json = prefs.getString(PEOPLE_KEY, null) ?: return emptyList()
    return try {
        appJson.decodeFromString<List<PersonOption>>(json)
    } catch (e: Exception) {
        Log.e(TAG, "Failed to decode cached people", e)
        emptyList()
    }
}

private val peopleVersion = MutableStateFlow(0)

/** Moves on with every [cachePeople] and [clearCachedLists], so an open screen can read the cache again. */
val cachedPeopleVersion: StateFlow<Int> = peopleVersion.asStateFlow()

fun cachePeople(context: Context, credentials: CredentialsManager.Credentials, people: List<PersonOption>) {
    cacheList(context, credentials, PEOPLE_KEY, people)
    peopleVersion.update { it + 1 }
}

/** The lists are those of the account signed in now, or that last was (see [CredentialsManager.saveCredentials]). */
fun clearCachedLists(context: Context) {
    context.getSharedPreferences(PREFS_NAME, Context.MODE_PRIVATE).edit().clear().apply()
    peopleVersion.update { it + 1 }
}
