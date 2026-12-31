package net.aurboda.ui.screens

import androidx.compose.foundation.layout.Arrangement
import androidx.compose.foundation.layout.Column
import androidx.compose.foundation.layout.Row
import androidx.compose.foundation.layout.fillMaxWidth
import androidx.compose.foundation.layout.padding
import androidx.compose.material3.AlertDialog
import androidx.compose.material3.MaterialTheme
import androidx.compose.material3.OutlinedButton
import androidx.compose.material3.Text
import androidx.compose.material3.TextButton
import androidx.compose.runtime.Composable
import androidx.compose.runtime.DisposableEffect
import androidx.compose.runtime.getValue
import androidx.compose.runtime.key
import androidx.compose.runtime.mutableStateOf
import androidx.compose.runtime.remember
import androidx.compose.runtime.setValue
import androidx.compose.ui.Modifier
import androidx.compose.ui.platform.LocalContext
import androidx.compose.ui.unit.dp
import net.aurboda.AccountName
import net.aurboda.WaitingEntries
import net.aurboda.ble.TreadmillAutoLogPrefs
import net.aurboda.getPendingEntries
import net.aurboda.movePendingEntries
import net.aurboda.observePendingEntries
import net.aurboda.phonesensors.movePhoneSensorReadings
import net.aurboda.phonesensors.removePhoneSensorReadings
import net.aurboda.phonesensors.waitingPhoneSensorReadings
import net.aurboda.removePendingEntriesOf
import net.aurboda.waitingEntriesText
import net.aurboda.waitingForOthers
import net.aurboda.widget.ActivityTimerStore
import net.aurboda.widget.ActivityTimerWidgetProvider
import net.aurboda.widget.accountsWithWidgetSettings
import net.aurboda.widget.refreshDataWidgets
import net.aurboda.widget.takeOverWidgetsOf

/**
 * What waits on this phone for other accounts than [account]: how much, never what is in it. Also the same user name at
 * another address whose widgets are not set up here, as after a change of the server's address.
 */
@Suppress("ASSIGNED_VALUE_IS_NEVER_READ") // Compose state vars trigger false "assigned but never read" warnings
@Composable
fun WaitingEntriesSection(account: AccountName) {
  val context = LocalContext.current
  fun load(): List<WaitingEntries> {
    val waiting =
      waitingForOthers(getPendingEntries(context), ActivityTimerStore.waitingFor(context), waitingPhoneSensorReadings(context), account)
    val onlySettings = accountsWithWidgetSettings(context).filter { it.username == account.username }
    return waiting + (onlySettings - account - waiting.map { it.account }.toSet()).map { WaitingEntries(it, count = 0) }
  }
  var waiting by remember(account) { mutableStateOf(load()) }

  DisposableEffect(context, account) {
    val stop = observePendingEntries(context) { waiting = load() }
    onDispose { stop() }
  }

  waiting.forEach { entries ->
    key(entries.account) {
      WaitingEntriesRow(
        entries = entries,
        canMove = entries.account.username == account.username,
        onMove = {
          movePendingEntries(context, from = entries.account, to = account)
          movePhoneSensorReadings(context, from = entries.account, to = account)
          TreadmillAutoLogPrefs.moveOutcomes(context, from = entries.account, to = account)
          takeOverWidgetsOf(context, from = entries.account)
          ActivityTimerWidgetProvider.triggerUpdate(context)
          refreshDataWidgets(context, atOnce = true)
          waiting = load()
        },
        onDelete = {
          removePendingEntriesOf(context, entries.account)
          removePhoneSensorReadings(context, entries.account)
          ActivityTimerStore.removeTimersOf(context, entries.account)
          waiting = load()
        },
      )
    }
  }
}

@Suppress("ASSIGNED_VALUE_IS_NEVER_READ") // Compose state vars trigger false "assigned but never read" warnings
@Composable
private fun WaitingEntriesRow(entries: WaitingEntries, canMove: Boolean, onMove: () -> Unit, onDelete: () -> Unit) {
  var isDeleting by remember { mutableStateOf(false) }

  Column(modifier = Modifier.fillMaxWidth().padding(bottom = 16.dp)) {
    Text(waitingEntriesText(entries), style = MaterialTheme.typography.bodyMedium)
    Row(horizontalArrangement = Arrangement.spacedBy(8.dp)) {
      if (canMove) OutlinedButton(onClick = onMove) { Text("Move to this account") }
      if (entries.total > 0) OutlinedButton(onClick = { isDeleting = true }) { Text("Delete") }
    }
  }

  if (isDeleting) {
    AlertDialog(
      onDismissRequest = { isDeleting = false },
      title = { Text("Delete what waits for ${entries.account.username}?") },
      text = { Text("It has not been sent, and cannot be brought back. A timer the server already has is deleted there too.") },
      confirmButton = {
        TextButton(onClick = {
          isDeleting = false
          onDelete()
        }) { Text("Delete") }
      },
      dismissButton = { TextButton(onClick = { isDeleting = false }) { Text("Cancel") } },
    )
  }
}
