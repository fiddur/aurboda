package net.aurboda

import androidx.compose.foundation.layout.Arrangement
import androidx.compose.foundation.layout.Row
import androidx.compose.material3.MaterialTheme
import androidx.compose.material3.Switch
import androidx.compose.material3.Text
import androidx.compose.runtime.Composable
import androidx.compose.runtime.getValue
import androidx.compose.runtime.mutableStateOf
import androidx.compose.runtime.remember
import androidx.compose.runtime.setValue
import androidx.compose.ui.Alignment
import androidx.compose.ui.platform.LocalContext
import androidx.compose.ui.unit.dp

@Composable
internal fun ActivityWatchBrowserSetting() {
  val context = LocalContext.current
  var enabled by remember { mutableStateOf(isActivityWatchBrowserEnabled(context)) }
  Row(
    verticalAlignment = Alignment.CenterVertically,
    horizontalArrangement = Arrangement.spacedBy(8.dp),
  ) {
    Text("Include browser tabs", style = MaterialTheme.typography.bodyMedium)
    Switch(
      checked = enabled,
      onCheckedChange = { checked ->
        enabled = checked
        setActivityWatchBrowserEnabled(context, checked)
      },
    )
  }
  Text(
    "Also uploads the site and page path of the active tab when ActivityWatch records them. " +
      "Private tabs are never uploaded.",
    style = MaterialTheme.typography.bodySmall,
    color = MaterialTheme.colorScheme.onSurfaceVariant,
  )
}
