package net.aurboda.ui.screens

import android.Manifest
import android.content.pm.PackageManager
import androidx.activity.compose.rememberLauncherForActivityResult
import androidx.activity.result.contract.ActivityResultContracts
import androidx.compose.foundation.background
import androidx.compose.foundation.clickable
import androidx.compose.foundation.layout.Arrangement
import androidx.compose.foundation.layout.Box
import androidx.compose.foundation.layout.Column
import androidx.compose.foundation.layout.ColumnScope
import androidx.compose.foundation.layout.Row
import androidx.compose.foundation.layout.WindowInsets
import androidx.compose.foundation.layout.fillMaxSize
import androidx.compose.foundation.layout.fillMaxWidth
import androidx.compose.foundation.layout.padding
import androidx.compose.foundation.layout.safeDrawing
import androidx.compose.foundation.layout.size
import androidx.compose.foundation.layout.windowInsetsPadding
import androidx.compose.foundation.lazy.LazyColumn
import androidx.compose.foundation.lazy.items
import androidx.compose.foundation.shape.CircleShape
import androidx.compose.material3.Button
import androidx.compose.material3.HorizontalDivider
import androidx.compose.material3.MaterialTheme
import androidx.compose.material3.RadioButton
import androidx.compose.material3.Switch
import androidx.compose.material3.Text
import androidx.compose.runtime.Composable
import androidx.compose.runtime.getValue
import androidx.compose.runtime.mutableStateOf
import androidx.compose.runtime.remember
import androidx.compose.runtime.setValue
import androidx.compose.ui.Alignment
import androidx.compose.ui.Modifier
import androidx.compose.ui.graphics.Color
import androidx.compose.ui.platform.LocalContext
import androidx.compose.ui.platform.testTag
import androidx.compose.ui.res.stringResource
import androidx.compose.ui.text.font.FontWeight
import androidx.compose.ui.text.style.TextAlign
import androidx.compose.ui.unit.dp
import androidx.compose.ui.unit.sp
import androidx.core.content.ContextCompat
import net.aurboda.R
import net.aurboda.widget.TimerSpec
import net.aurboda.widget.TimerTypeDisplay
import net.aurboda.widget.TimerWidgetConfig
import net.aurboda.widget.isValidTimerSelection
import net.aurboda.widget.pickTimerRow
import net.aurboda.widget.pickedTimerIds
import net.aurboda.widget.timerPickerRows
import net.aurboda.widget.timerSummary
import net.aurboda.widget.toggleTimerPick

/** The switches, types and timers the picker returns; the activity turns them into a [TimerWidgetConfig]. */
data class ActivityTimerChoice(
    val activityTypes: List<String>,
    val singleTap: Boolean,
    val notify: Boolean,
    val openAfterStop: Boolean,
    val timerIds: Map<String, String> = emptyMap(),
)

/**
 * The timer widgets' picker: the user's types and the built-in ones not in use yet, a **Timer** choice for each
 * picked type that has timers with sounds ([timersByType]; not with single tap), and the widget's switches. The
 * single widget takes exactly one type, the multi widget 2–4 in tap order. Pure presentation apart from the
 * notification permission request; the activity loads the types and stores the choice.
 */
@Composable
fun ActivityTimerConfigScreen(
    signedIn: Boolean,
    multi: Boolean,
    yourTypes: List<TimerTypeDisplay>,
    builtIn: List<TimerTypeDisplay>,
    initial: TimerWidgetConfig?,
    onSave: (ActivityTimerChoice) -> Unit,
    modifier: Modifier = Modifier,
    timersByType: Map<String, List<TimerSpec>> = emptyMap(),
) {
    Column(modifier = modifier.fillMaxSize().windowInsetsPadding(WindowInsets.safeDrawing)) {
        if (signedIn) {
            Picker(multi, yourTypes, builtIn, timersByType, initial, onSave)
        } else {
            Header(multi, singleTap = false)
            Box(modifier = Modifier.fillMaxSize().padding(24.dp), contentAlignment = Alignment.Center) {
                Text(stringResource(R.string.activity_timer_config_signed_out), textAlign = TextAlign.Center)
            }
        }
    }
}

@Composable
private fun ColumnScope.Picker(
    multi: Boolean,
    yourTypes: List<TimerTypeDisplay>,
    builtIn: List<TimerTypeDisplay>,
    timersByType: Map<String, List<TimerSpec>>,
    initial: TimerWidgetConfig?,
    onSave: (ActivityTimerChoice) -> Unit,
) {
    var picked by remember { mutableStateOf(initial?.activity_types?.let { if (multi) it else it.take(1) } ?: emptyList()) }
    var timerIds by remember { mutableStateOf(initial?.timer_ids ?: emptyMap()) }
    var singleTap by remember { mutableStateOf(!multi && initial?.single_tap == true) }
    var notify by remember { mutableStateOf(initial?.notify == true) }
    var openAfterStop by remember { mutableStateOf(initial?.open_after_stop == true) }
    val context = LocalContext.current
    val permissionLauncher =
        rememberLauncherForActivityResult(ActivityResultContracts.RequestPermission()) { granted -> notify = granted }
    val onNotifyChange = { want: Boolean ->
        val needsPermission =
            ContextCompat.checkSelfPermission(context, Manifest.permission.POST_NOTIFICATIONS) != PackageManager.PERMISSION_GRANTED
        if (want && needsPermission) permissionLauncher.launch(Manifest.permission.POST_NOTIFICATIONS) else notify = want
    }

    LazyColumn(modifier = Modifier.weight(1f).fillMaxWidth()) {
        item { Header(multi, singleTap) }
        if (yourTypes.isEmpty() && builtIn.isEmpty()) {
            item {
                Text(
                    stringResource(R.string.activity_timer_config_no_types),
                    modifier = Modifier.padding(20.dp),
                    color = MaterialTheme.colorScheme.onSurfaceVariant,
                )
            }
        }
        val timerRows = timerPickerRows(yourTypes, timersByType)
        if (timerRows.isNotEmpty()) {
            item { SectionHeader(stringResource(R.string.activity_timer_config_your_timers)) }
            items(timerRows, key = { "t:" + it.type.name + ":" + it.timer.id }) { row ->
                val chosen = row.type.name in picked && timerIds[row.type.name] == row.timer.id && !singleTap
                TypeRow(
                    row.type,
                    stringResource(R.string.activity_timer_config_timer_row, row.type.displayName, timerSummary(row.timer)),
                    null,
                    if (chosen) picked.indexOf(row.type.name) else -1,
                    multi,
                    "timer_row_${row.type.name}_${row.timer.id}",
                ) {
                    val next = pickTimerRow(picked, timerIds, row.type.name, row.timer.id, multi)
                    picked = next.picked
                    timerIds = next.timerIds
                    singleTap = false
                }
            }
        } else if (yourTypes.isNotEmpty()) {
            item {
                Text(
                    stringResource(R.string.activity_timer_config_no_timers),
                    style = MaterialTheme.typography.bodySmall,
                    color = MaterialTheme.colorScheme.onSurfaceVariant,
                    modifier = Modifier.padding(horizontal = 20.dp, vertical = 4.dp),
                )
            }
        }
        if (yourTypes.isNotEmpty()) {
            item { SectionHeader(stringResource(R.string.activity_timer_config_your_types)) }
            items(yourTypes, key = { "y:" + it.name }) { type ->
                TypeRow(type, type.displayName, null, picked.indexOf(type.name), multi, "timer_type_${type.name}") {
                    picked = toggleTimerPick(picked, type.name, multi)
                }
            }
        }
        if (builtIn.isNotEmpty()) {
            item { SectionHeader(stringResource(R.string.activity_timer_config_built_in)) }
            items(builtIn, key = { "b:" + it.name }) { type ->
                TypeRow(
                    type,
                    type.displayName,
                    stringResource(R.string.activity_timer_config_built_in_subtitle),
                    picked.indexOf(type.name),
                    multi,
                    "timer_type_${type.name}",
                ) {
                    picked = toggleTimerPick(picked, type.name, multi)
                }
            }
        }
        if (!singleTap) {
            val names = (yourTypes + builtIn).associate { it.name to it.displayName }
            for (type in picked.filter { timersByType[it].orEmpty().isNotEmpty() }) {
                val timers = timersByType[type].orEmpty()
                item(key = "timer:$type") {
                    SectionHeader(stringResource(R.string.activity_timer_config_timer, names[type] ?: type))
                }
                item(key = "timer:$type:none") {
                    ChoiceRow(stringResource(R.string.activity_timer_config_no_timer), timerIds[type] == null, "timer_none_$type") {
                        timerIds = timerIds - type
                    }
                }
                items(timers, key = { "timer:$type:" + it.id }) { timer ->
                    ChoiceRow(timerSummary(timer), timerIds[type] == timer.id, "timer_${type}_${timer.id}") {
                        timerIds = timerIds + (type to timer.id)
                    }
                }
            }
        }
        item { HorizontalDivider(modifier = Modifier.padding(top = 8.dp)) }
        if (!multi) {
            item {
                SwitchRow(
                    stringResource(R.string.activity_timer_config_single_tap),
                    stringResource(R.string.activity_timer_config_single_tap_subtitle),
                    singleTap,
                    "single_tap_switch",
                ) { singleTap = it }
            }
        }
        if (!singleTap) {
            item {
                SwitchRow(
                    stringResource(R.string.activity_timer_config_notify),
                    stringResource(R.string.activity_timer_config_notify_subtitle),
                    notify,
                    "notify_switch",
                    onNotifyChange,
                )
            }
        }
        item {
            SwitchRow(
                stringResource(if (singleTap) R.string.activity_timer_config_open_after_log else R.string.activity_timer_config_open_after_stop),
                stringResource(R.string.activity_timer_config_open_subtitle),
                openAfterStop,
                "open_after_switch",
            ) { openAfterStop = it }
        }
    }
    Button(
        onClick = {
            val timers = if (singleTap) emptyMap() else pickedTimerIds(timerIds, picked, timersByType)
            onSave(ActivityTimerChoice(picked, singleTap, notify && !singleTap, openAfterStop, timers))
        },
        enabled = isValidTimerSelection(picked, multi),
        modifier = Modifier.fillMaxWidth().padding(horizontal = 20.dp, vertical = 12.dp).testTag("timer_save"),
    ) {
        Text(stringResource(if (initial != null) R.string.activity_timer_config_save else R.string.activity_timer_config_add))
    }
}

@Composable
private fun Header(multi: Boolean, singleTap: Boolean) {
    Column(modifier = Modifier.padding(start = 20.dp, end = 20.dp, top = 16.dp, bottom = 8.dp)) {
        Text(
            stringResource(if (multi) R.string.activity_timer_config_title_multi else R.string.activity_timer_config_title_single),
            style = MaterialTheme.typography.headlineSmall,
        )
        Text(
            stringResource(
                when {
                    multi -> R.string.activity_timer_config_intro_multi
                    singleTap -> R.string.activity_timer_config_intro_single_tap
                    else -> R.string.activity_timer_config_intro_timer
                },
            ),
            style = MaterialTheme.typography.bodyMedium,
            color = MaterialTheme.colorScheme.onSurfaceVariant,
            modifier = Modifier.padding(top = 8.dp),
        )
    }
}

@Composable
private fun SectionHeader(title: String) {
    Text(
        title,
        style = MaterialTheme.typography.labelLarge,
        color = MaterialTheme.colorScheme.primary,
        modifier = Modifier.padding(start = 20.dp, top = 16.dp, end = 20.dp, bottom = 4.dp),
    )
}

@Composable
private fun TypeRow(
    type: TimerTypeDisplay,
    title: String,
    subtitle: String?,
    index: Int,
    multi: Boolean,
    tag: String,
    onClick: () -> Unit,
) {
    val selected = index >= 0
    Row(
        modifier =
            Modifier
                .fillMaxWidth()
                .background(if (selected) MaterialTheme.colorScheme.primaryContainer else Color.Transparent)
                .clickable(onClick = onClick)
                .padding(horizontal = 20.dp, vertical = 10.dp)
                .testTag(tag),
        verticalAlignment = Alignment.CenterVertically,
    ) {
        Box(
            modifier = Modifier.size(40.dp).background(Color(type.color), CircleShape),
            contentAlignment = Alignment.Center,
        ) {
            Text(type.icon, fontSize = 20.sp, color = Color.White)
        }
        Column(modifier = Modifier.weight(1f).padding(start = 16.dp)) {
            Text(title, style = MaterialTheme.typography.bodyLarge)
            if (subtitle != null) {
                Text(subtitle, style = MaterialTheme.typography.bodySmall, color = MaterialTheme.colorScheme.onSurfaceVariant)
            }
        }
        if (selected) {
            Box(
                modifier = Modifier.size(28.dp).background(MaterialTheme.colorScheme.primary, CircleShape),
                contentAlignment = Alignment.Center,
            ) {
                Text(
                    if (multi) "${index + 1}" else stringResource(R.string.activity_timer_config_checked),
                    color = MaterialTheme.colorScheme.onPrimary,
                    fontWeight = FontWeight.Bold,
                )
            }
        }
    }
}

@Composable
private fun ChoiceRow(
    label: String,
    selected: Boolean,
    tag: String,
    onClick: () -> Unit,
) {
    Row(
        modifier = Modifier.fillMaxWidth().clickable(onClick = onClick).padding(horizontal = 20.dp, vertical = 4.dp).testTag(tag),
        verticalAlignment = Alignment.CenterVertically,
    ) {
        RadioButton(selected = selected, onClick = onClick)
        Text(label, style = MaterialTheme.typography.bodyLarge, modifier = Modifier.padding(start = 8.dp))
    }
}

@Composable
private fun SwitchRow(
    title: String,
    subtitle: String,
    checked: Boolean,
    tag: String,
    onChange: (Boolean) -> Unit,
) {
    Column {
        Row(
            modifier = Modifier.fillMaxWidth().clickable { onChange(!checked) }.padding(horizontal = 20.dp, vertical = 12.dp),
            verticalAlignment = Alignment.CenterVertically,
            horizontalArrangement = Arrangement.SpaceBetween,
        ) {
            Column(modifier = Modifier.weight(1f).padding(end = 12.dp)) {
                Text(title, style = MaterialTheme.typography.bodyLarge)
                Text(subtitle, style = MaterialTheme.typography.bodySmall, color = MaterialTheme.colorScheme.onSurfaceVariant)
            }
            Switch(checked = checked, onCheckedChange = onChange, modifier = Modifier.testTag(tag))
        }
        HorizontalDivider()
    }
}
