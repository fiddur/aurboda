package net.aurboda.ui.screens

import android.Manifest
import android.content.Context
import android.util.Log
import androidx.activity.compose.rememberLauncherForActivityResult
import androidx.activity.result.contract.ActivityResultContracts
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
import net.aurboda.AccountName
import net.aurboda.phonesensors.PHONE_SENSOR_INTERVALS
import net.aurboda.phonesensors.PHONE_SOUND_SECONDS
import net.aurboda.phonesensors.PhoneSensorKind
import net.aurboda.phonesensors.PhoneSensorReading
import net.aurboda.phonesensors.PhoneSensorService
import net.aurboda.phonesensors.PhoneSensorSettings
import net.aurboda.phonesensors.availablePhoneSensorKinds
import net.aurboda.phonesensors.hasRecordAudioPermission
import net.aurboda.phonesensors.intervalLabel
import net.aurboda.phonesensors.intervalMinutesOf
import net.aurboda.phonesensors.latestReadingLabel
import net.aurboda.phonesensors.of
import net.aurboda.phonesensors.phoneSensorState
import net.aurboda.phonesensors.refreshPhoneSensorState
import net.aurboda.phonesensors.savePhoneSensorSettings
import net.aurboda.phonesensors.soundSecondsLabel
import net.aurboda.phonesensors.soundSecondsOf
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

private const val SOUND_PERMISSION_NEEDED = "Sound level needs the microphone permission."

@Composable
private fun SensorRow(
  kind: PhoneSensorKind,
  latest: PhoneSensorReading?,
  now: Instant,
  checked: Boolean,
  onCheckedChange: (Boolean) -> Unit,
) {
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
    Switch(checked = checked, onCheckedChange = onCheckedChange)
  }
}

@OptIn(ExperimentalMaterial3Api::class)
@Composable
fun PhoneSensorsCard(account: AccountName) {
  val context = LocalContext.current
  val snapshot by phoneSensorState.collectAsState()
  val state = snapshot.of(account)
  val available = remember { availablePhoneSensorKinds(context) }
  val hardware = PhoneSensorKind.entries.filter { it.sensorType != null && it in available }
  val hasMicrophone = PhoneSensorKind.Sound in available
  var now by remember { mutableStateOf(Instant.now()) }
  var soundRefused by remember { mutableStateOf(false) }
  val soundPermission =
    rememberLauncherForActivityResult(ActivityResultContracts.RequestPermission()) { granted ->
      soundRefused = !granted
      if (granted) {
        val current = phoneSensorState.value.settings
        applyPhoneSensorSettings(context, current.copy(kinds = current.kinds + PhoneSensorKind.Sound.name))
      }
    }

  LaunchedEffect(account) {
    refreshPhoneSensorState(context, account)
    while (true) {
      now = Instant.now()
      delay(60_000)
    }
  }

  val settings = state.settings
  val missing = PhoneSensorKind.entries.filter { it.sensorType != null && it !in available }
  val soundOn = PhoneSensorKind.Sound.name in settings.kinds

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
            val kinds = if (enabled && chosen.isEmpty()) hardware.map { it.name }.toSet() else settings.kinds
            applyPhoneSensorSettings(context, settings.copy(enabled = enabled, kinds = kinds))
          },
        )
      }

      if (settings.enabled) {
        hardware.forEach { kind ->
          SensorRow(kind, state.latest[kind.metric], now, checked = kind.name in settings.kinds) { on ->
            val kinds = if (on) settings.kinds + kind.name else settings.kinds - kind.name
            applyPhoneSensorSettings(context, settings.copy(kinds = kinds))
          }
        }

        if (hasMicrophone) {
          val sound = PhoneSensorKind.Sound
          SensorRow(sound, state.latest[sound.metric], now, checked = soundOn) { on ->
            when {
              !on -> applyPhoneSensorSettings(context, settings.copy(kinds = settings.kinds - sound.name))
              hasRecordAudioPermission(context) -> {
                soundRefused = false
                applyPhoneSensorSettings(context, settings.copy(kinds = settings.kinds + sound.name))
              }
              else -> {
                soundRefused = false
                soundPermission.launch(Manifest.permission.RECORD_AUDIO)
              }
            }
          }

          if (soundOn) {
            Text("Listen for", style = MaterialTheme.typography.bodyMedium)
            Row(horizontalArrangement = Arrangement.spacedBy(8.dp)) {
              val seconds = soundSecondsOf(settings)
              PHONE_SOUND_SECONDS.forEach { option ->
                FilterChip(
                  selected = option == seconds,
                  onClick = { applyPhoneSensorSettings(context, settings.copy(sound_seconds = option)) },
                  label = { Text(soundSecondsLabel(option)) },
                )
              }
            }
            Text(
              "The microphone opens for a few seconds each time. Only the level is kept.",
              style = MaterialTheme.typography.bodySmall,
              color = MaterialTheme.colorScheme.onSurfaceVariant,
            )
          }

          if (soundRefused || (soundOn && !state.soundActive && !hasRecordAudioPermission(context))) {
            Text(
              SOUND_PERMISSION_NEEDED,
              style = MaterialTheme.typography.bodySmall,
              color = MaterialTheme.colorScheme.onSurfaceVariant,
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

        Text(
          "Android shows a notification while this is on. An idle phone may take readings less often.",
          style = MaterialTheme.typography.bodySmall,
          color = MaterialTheme.colorScheme.onSurfaceVariant.copy(alpha = 0.7f),
        )
      }

      if (state.queued > 0) {
        val waiting = if (state.queued == 1) "1 reading waiting to be sent" else "${state.queued} readings waiting to be sent"
        Text(
          if (settings.enabled) waiting else "$waiting, once recording is on",
          style = MaterialTheme.typography.bodySmall,
          color = MaterialTheme.colorScheme.onSurfaceVariant,
        )
      }
    }
  }
}
