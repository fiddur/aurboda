package net.aurboda.widget

import android.appwidget.AppWidgetManager
import android.content.Intent
import android.os.Bundle
import androidx.activity.ComponentActivity
import androidx.activity.compose.setContent
import androidx.compose.material3.MaterialTheme
import androidx.compose.material3.Surface
import androidx.compose.runtime.LaunchedEffect
import androidx.compose.runtime.getValue
import androidx.compose.runtime.mutableStateOf
import androidx.compose.runtime.remember
import androidx.compose.runtime.setValue
import net.aurboda.CredentialsManager
import net.aurboda.DataResult
import net.aurboda.cacheActivityTypeCatalog
import net.aurboda.cacheActivityTypes
import net.aurboda.catalogEntryAsType
import net.aurboda.catalogTypesToOffer
import net.aurboda.fetchActivityTypeCatalog
import net.aurboda.fetchActivityTypes
import net.aurboda.getCachedActivityTypeCatalog
import net.aurboda.getCachedActivityTypes
import net.aurboda.syncHttpClient
import net.aurboda.ui.screens.ActivityTimerConfigScreen
import net.aurboda.ui.theme.AurbodaAppTheme

/**
 * Launched when a timer widget is placed, and from its reconfigure affordance: picks its activity types, a timer
 * with sounds per type, and switches. The cached types show at once and are refreshed from the server, as the Add tab does. Back leaves
 * RESULT_CANCELED, so the launcher drops a half-added widget.
 */
class ActivityTimerConfigActivity : ComponentActivity() {
    override fun onCreate(savedInstanceState: Bundle?) {
        super.onCreate(savedInstanceState)
        setResult(RESULT_CANCELED)
        val appWidgetId =
            intent?.extras?.getInt(AppWidgetManager.EXTRA_APPWIDGET_ID, AppWidgetManager.INVALID_APPWIDGET_ID)
                ?: AppWidgetManager.INVALID_APPWIDGET_ID
        if (appWidgetId == AppWidgetManager.INVALID_APPWIDGET_ID) {
            finish()
            return
        }
        val multi =
            AppWidgetManager.getInstance(this).getAppWidgetInfo(appWidgetId)?.provider?.className ==
                ActivityTimersWidgetProvider::class.java.name
        val initial = ActivityTimerStore.config(this, appWidgetId)
        val credentials = CredentialsManager.getCredentials(this)

        setContent {
            AurbodaAppTheme {
                Surface(color = MaterialTheme.colorScheme.background) {
                    var types by remember { mutableStateOf(getCachedActivityTypes(applicationContext)) }
                    var catalog by remember { mutableStateOf(getCachedActivityTypeCatalog(applicationContext)) }
                    LaunchedEffect(Unit) {
                        if (credentials == null) return@LaunchedEffect
                        val client = syncHttpClient()
                        try {
                            val fetchedTypes = fetchActivityTypes(client, credentials.apiUrl, credentials.authToken)
                            if (fetchedTypes is DataResult.Success) {
                                types = fetchedTypes.data
                                cacheActivityTypes(applicationContext, credentials, fetchedTypes.data)
                            }
                            val fetchedCatalog = fetchActivityTypeCatalog(client, credentials.apiUrl, credentials.authToken)
                            if (fetchedCatalog is DataResult.Success) {
                                catalog = fetchedCatalog.data
                                cacheActivityTypeCatalog(applicationContext, credentials, fetchedCatalog.data)
                            }
                        } finally {
                            client.close()
                        }
                    }
                    ActivityTimerConfigScreen(
                        signedIn = credentials != null,
                        multi = multi,
                        yourTypes = types.map { timerTypeDisplay(it.name, it) },
                        timersByType = types.filter { it.timers.isNotEmpty() }.associate { it.name to it.timers },
                        builtIn = catalogTypesToOffer(types, catalog).map { timerTypeDisplay(it.name, catalogEntryAsType(it)) },
                        initial = initial,
                        onSave = { choice ->
                            ActivityTimerStore.saveConfig(
                                this,
                                TimerWidgetConfig(
                                    widget_id = appWidgetId,
                                    activity_types = choice.activityTypes,
                                    single_tap = choice.singleTap,
                                    notify = choice.notify,
                                    open_after_stop = choice.openAfterStop,
                                    timer_ids = choice.timerIds,
                                ),
                            )
                            renderActivityTimers(this)
                            ActivityTimerSyncWorker.enqueue(this)
                            setResult(RESULT_OK, Intent().putExtra(AppWidgetManager.EXTRA_APPWIDGET_ID, appWidgetId))
                            finish()
                        },
                    )
                }
            }
        }
    }
}
