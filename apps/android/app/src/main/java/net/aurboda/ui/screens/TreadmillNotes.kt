package net.aurboda.ui.screens

import androidx.compose.foundation.layout.Arrangement
import androidx.compose.foundation.layout.Column
import androidx.compose.foundation.layout.Row
import androidx.compose.foundation.layout.Spacer
import androidx.compose.foundation.layout.fillMaxWidth
import androidx.compose.foundation.layout.height
import androidx.compose.foundation.layout.padding
import androidx.compose.material3.Button
import androidx.compose.material3.Card
import androidx.compose.material3.CardDefaults
import androidx.compose.material3.MaterialTheme
import androidx.compose.material3.Text
import androidx.compose.material3.TextButton
import androidx.compose.runtime.Composable
import androidx.compose.runtime.DisposableEffect
import androidx.compose.runtime.getValue
import androidx.compose.runtime.mutableStateOf
import androidx.compose.runtime.remember
import androidx.compose.runtime.rememberCoroutineScope
import androidx.compose.runtime.setValue
import androidx.compose.ui.Modifier
import androidx.compose.ui.platform.LocalContext
import androidx.compose.ui.unit.dp
import io.ktor.client.HttpClient
import io.ktor.client.engine.android.Android
import io.ktor.client.plugins.contentnegotiation.ContentNegotiation
import io.ktor.serialization.kotlinx.json.json
import kotlinx.coroutines.launch
import net.aurboda.AccountName
import net.aurboda.appJson
import net.aurboda.ble.TreadmillAutoLogPrefs
import net.aurboda.ble.TreadmillSessionOutcome
import net.aurboda.ble.autoLogOutcomeText
import net.aurboda.ble.outcomesAfterLogging
import net.aurboda.ble.queueTreadmillActivity
import net.aurboda.ble.sendQueuedTreadmillActivity
import net.aurboda.ble.shownOutcomes
import java.time.ZoneId

/** What was done with the last day's treadmill sessions of [account]. */
@Composable
internal fun TreadmillNotes(account: AccountName) {
  val context = LocalContext.current
  var outcomes by remember { mutableStateOf(TreadmillAutoLogPrefs.outcomes(context)) }
  val scope = rememberCoroutineScope()
  val httpClient =
    remember {
      lazy {
        HttpClient(Android) {
          install(ContentNegotiation) { json(appJson) }
        }
      }
    }

  DisposableEffect(context, account) {
    TreadmillAutoLogPrefs.moveOutcomes(context, from = null, to = account)
    outcomes = TreadmillAutoLogPrefs.pruneOutcomes(context, System.currentTimeMillis())
    val stop = TreadmillAutoLogPrefs.observeOutcomes(context) { outcomes = TreadmillAutoLogPrefs.outcomes(context) }
    onDispose { stop() }
  }

  DisposableEffect(httpClient) {
    onDispose { if (httpClient.isInitialized()) httpClient.value.close() }
  }

  shownOutcomes(outcomes, System.currentTimeMillis()).filter { it.account == account }.forEach { outcome ->
    TreadmillOutcomeCard(
      outcome = outcome,
      onLog = {
        // Queued inside the coroutine: a claim taken before it would never be released if it is cancelled unstarted.
        // The stored outcomes, not the shown ones, so a second tap finds it logged.
        scope.launch {
          val client = httpClient.value
          val (updated, payload) = outcomesAfterLogging(TreadmillAutoLogPrefs.outcomes(context), outcome) ?: return@launch
          TreadmillAutoLogPrefs.saveOutcomes(context, updated)
          val entry = queueTreadmillActivity(context, payload, account)
          sendQueuedTreadmillActivity(context.applicationContext, client, entry)
        }
      },
      onDismiss = { TreadmillAutoLogPrefs.saveOutcomes(context, TreadmillAutoLogPrefs.outcomes(context) - outcome) },
    )
    Spacer(modifier = Modifier.height(12.dp))
  }
}

@Composable
private fun TreadmillOutcomeCard(
  outcome: TreadmillSessionOutcome,
  onLog: () -> Unit,
  onDismiss: () -> Unit,
) {
  Card(
    modifier = Modifier.fillMaxWidth(),
    colors =
      CardDefaults.cardColors(
        containerColor = MaterialTheme.colorScheme.secondaryContainer,
      ),
  ) {
    Column(
      modifier =
        Modifier
          .fillMaxWidth()
          .padding(16.dp),
      verticalArrangement = Arrangement.spacedBy(8.dp),
    ) {
      Text(autoLogOutcomeText(outcome, ZoneId.systemDefault()))
      Row(horizontalArrangement = Arrangement.spacedBy(8.dp)) {
        if (!outcome.logged) {
          Button(onClick = onLog) {
            Text("Log it")
          }
        }
        TextButton(onClick = onDismiss) {
          Text("Dismiss")
        }
      }
    }
  }
}
