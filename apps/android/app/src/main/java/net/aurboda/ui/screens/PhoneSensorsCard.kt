package net.aurboda.ui.screens

import android.content.Context
import android.hardware.SensorManager
import android.util.Log
import androidx.compose.foundation.layout.Arrangement
import androidx.compose.foundation.layout.Column
import androidx.compose.foundation.layout.Row
import androidx.compose.foundation.layout.fillMaxWidth
import androidx.compose.foundation.layout.padding
import androidx.compose.material3.Card
import androidx.compose.material3.ExperimentalMaterial3Api
import androidx.compose.material3.FilterChip
import androidx.compose.material3.MaterialTheme
import androidx.compose.material3.Switch
import androidx.compose.material3.Text
import androidx.compose.runtime.Composable
import androidx.compose.runtime.LaunchedEffect
import androidx.compose.runtime.collectAsState
import androidx.compose.runtime.getValue
import androidx.compose.runtime.mutableStateOf
import androidx.compose.runtime.remember
import androidx.compose.runtime.setValue
import androidx.compose.ui.Alignment
import androidx.compose.ui.Modifier
import androidx.compose.ui.platform.LocalContext
import androidx.compose.ui.text.font.FontWeight
import androidx.compose.ui.unit.dp
import kotlinx.coroutines.delay
import net.aurboda.phonesensors.PHONE_SENSOR_INTERVALS
import net.aurboda.phonesensors.PhoneSensorKind
import net.aurboda.phonesensors.PhoneSensorService
import net.aurboda.phonesensors.PhoneSensorSettings
import net.aurboda.phonesensors.availablePhoneSensors
import net.aurboda.phonesensors.intervalLabel
import net.aurboda.phonesensors.intervalMinutesOf
import net.aurboda.phonesensors.latestReadingLabel
import net.aurboda.phonesensors.phoneSensorState
import net.aurboda.phonesensors.refreshPhoneSensorState
import net.aurboda.phonesensors.savePhoneSensorSettings
import java.time.Instant

private fun applyPhoneSensorSettings(
  context: Context,
  settings: PhoneSensorSettings,
) {
  savePhoneSensorSettings(context, settings)
  try {
    PhoneSensorService.applySettings(context)
  } catch (e: Exception) {
    Log.w("PhoneSensorsCard", "Could not apply phone sensor settings", e)
  }
}

@OptIn(ExperimentalMaterial3Api::class)
@Composable
fun PhoneSensorsCard() {
  val context = LocalContext.current
  val state by phoneSensorState.collectAsState()
  val available =
    remember {
      availablePhoneSensors(context.getSystemService(Context.SENSOR_SERVICE) as SensorManager)
    }
  var now by remember { mutableStateOf(Instant.now()) }

  LaunchedEffect(Unit) {
    refreshPhoneSensorState(context)
    while (true) {
      now = Instant.now()
      delay(60_000)
    }
  }

  val settings = state.settings
  val missing = PhoneSensorKind.entries.filter { it !in available }

  Card(modifier = Modifier.fillMaxWidth()) {
    Column(
      modifier = Modifier.padding(16.dp),
      verticalArrangement = Arrangement.spacedBy(8.dp),
    ) {
      Text(
        "Phone sensors",
        style = MaterialTheme.typography.titleMedium,
        fontWeight = FontWeight.Bold,
      )
      Text(
        "Record what this phone's own sensors measure, as metrics, in the background.",
        style = MaterialTheme.typography.bodySmall,
        color = MaterialTheme.colorScheme.onSurfaceVariant,
      )

      if (available.isEmpty()) {
        Text(
          "This phone has none of the sensors Aurboda can record.",
          style = MaterialTheme.typography.bodySmall,
          color = MaterialTheme.colorScheme.onSurfaceVariant,
        )
        return@Column
      }

      Row(
        verticalAlignment = Alignment.CenterVertically,
        horizontalArrangement = Arrangement.spacedBy(8.dp),
      ) {
        Text("Record phone sensors", style = MaterialTheme.typography.bodyMedium)
        Switch(
          checked = settings.enabled,
          onCheckedChange = { enabled ->
            val chosen = settings.kinds.filter { name -> available.any { it.name == name } }
            val kinds = if (enabled && chosen.isEmpty()) available.map { it.name }.toSet() else settings.kinds
            applyPhoneSensorSettings(context, settings.copy(enabled = enabled, kinds = kinds))
          },
        )
      }

      if (settings.enabled) {
        PhoneSensorKind.entries.filter { it in available }.forEach { kind ->
          val latest = state.latest[kind.metric]
          Row(
            modifier = Modifier.fillMaxWidth(),
            verticalAlignment = Alignment.CenterVertically,
            horizontalArrangement = Arrangement.spacedBy(8.dp),
          ) {
            Column(modifier = Modifier.weight(1f)) {
              Text(kind.label, style = MaterialTheme.typography.bodyMedium)
              if (latest != null) {
                Text(
                  latestReadingLabel(kind, latest, now),
                  style = MaterialTheme.typography.bodySmall,
                  color = MaterialTheme.colorScheme.onSurfaceVariant,
                )
              }
            }
            Switch(
              checked = kind.name in settings.kinds,
              onCheckedChange = { on ->
                val kinds = if (on) settings.kinds + kind.name else settings.kinds - kind.name
                applyPhoneSensorSettings(context, settings.copy(kinds = kinds))
              },
            )
          }
        }

        if (missing.isNotEmpty()) {
          Text(
            "Not on this phone: " + missing.joinToString(", ") { it.label.lowercase() },
            style = MaterialTheme.typography.bodySmall,
            color = MaterialTheme.colorScheme.onSurfaceVariant,
          )
        }

        Text("How often", style = MaterialTheme.typography.bodyMedium)
        Row(horizontalArrangement = Arrangement.spacedBy(8.dp)) {
          val interval = intervalMinutesOf(settings)
          PHONE_SENSOR_INTERVALS.forEach { minutes ->
            FilterChip(
              selected = minutes == interval,
              onClick = { applyPhoneSensorSettings(context, settings.copy(interval_minutes = minutes)) },
              label = { Text(intervalLabel(minutes)) },
            )
          }
        }

        if (state.queued > 0) {
          Text(
            if (state.queued == 1) "1 reading waiting to be sent" else "${state.queued} readings waiting to be sent",
            style = MaterialTheme.typography.bodySmall,
            color = MaterialTheme.colorScheme.onSurfaceVariant,
          )
        }

        Text(
          "Android shows a notification while this is on. An idle phone may take readings less often.",
          style = MaterialTheme.typography.bodySmall,
          color = MaterialTheme.colorScheme.onSurfaceVariant.copy(alpha = 0.7f),
        )
      }
    }
  }
}
