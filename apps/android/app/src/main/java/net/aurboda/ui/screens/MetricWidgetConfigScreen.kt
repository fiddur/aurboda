package net.aurboda.ui.screens

import androidx.compose.foundation.clickable
import androidx.compose.foundation.layout.Box
import androidx.compose.foundation.layout.Column
import androidx.compose.foundation.layout.WindowInsets
import androidx.compose.foundation.layout.fillMaxSize
import androidx.compose.foundation.layout.fillMaxWidth
import androidx.compose.foundation.layout.padding
import androidx.compose.foundation.layout.safeDrawing
import androidx.compose.foundation.layout.windowInsetsPadding
import androidx.compose.foundation.lazy.LazyColumn
import androidx.compose.foundation.lazy.items
import androidx.compose.material3.CircularProgressIndicator
import androidx.compose.material3.HorizontalDivider
import androidx.compose.material3.MaterialTheme
import androidx.compose.material3.OutlinedTextField
import androidx.compose.material3.Text
import androidx.compose.runtime.Composable
import androidx.compose.runtime.getValue
import androidx.compose.runtime.mutableStateOf
import androidx.compose.runtime.remember
import androidx.compose.runtime.setValue
import androidx.compose.ui.Alignment
import androidx.compose.ui.Modifier
import androidx.compose.ui.text.style.TextAlign
import androidx.compose.ui.unit.dp
import net.aurboda.widget.MetricPickEntry
import net.aurboda.widget.filterMetricPickEntries

/** What the metric-widget configuration screen is showing. */
sealed interface MetricWidgetConfigState {
    data object Loading : MetricWidgetConfigState

    /** No credentials on the device: the widget can't show anything. */
    data object SignedOut : MetricWidgetConfigState

    data class Ready(val entries: List<MetricPickEntry>) : MetricWidgetConfigState
}

/**
 * The metric widget's picker: a search field over the built-in and custom
 * metrics, as the web Sparkline card's metric picker. Pure presentation; the
 * activity loads the entries and persists the choice.
 */
@Composable
fun MetricWidgetConfigScreen(
    state: MetricWidgetConfigState,
    onPick: (MetricPickEntry) -> Unit,
    modifier: Modifier = Modifier,
) {
    Column(modifier = modifier.fillMaxSize().windowInsetsPadding(WindowInsets.safeDrawing)) {
        Text(
            "Choose a metric",
            style = MaterialTheme.typography.headlineSmall,
            modifier = Modifier.padding(horizontal = 20.dp, vertical = 16.dp),
        )
        Text(
            "The widget shows its latest value, change and recent history, and opens it when tapped.",
            style = MaterialTheme.typography.bodyMedium,
            color = MaterialTheme.colorScheme.onSurfaceVariant,
            modifier = Modifier.padding(horizontal = 20.dp),
        )
        when (state) {
            MetricWidgetConfigState.Loading ->
                Box(modifier = Modifier.fillMaxSize().padding(24.dp), contentAlignment = Alignment.Center) {
                    CircularProgressIndicator()
                }
            MetricWidgetConfigState.SignedOut ->
                Box(modifier = Modifier.fillMaxSize().padding(24.dp), contentAlignment = Alignment.Center) {
                    Text("Sign in to Aurboda first, then add the widget.", textAlign = TextAlign.Center)
                }
            is MetricWidgetConfigState.Ready -> SearchablePickList(state.entries, onPick)
        }
    }
}

@Composable
private fun SearchablePickList(entries: List<MetricPickEntry>, onPick: (MetricPickEntry) -> Unit) {
    var query by remember { mutableStateOf("") }
    val shown = filterMetricPickEntries(entries, query)
    val builtin = shown.filter { !it.custom }
    val custom = shown.filter { it.custom }
    OutlinedTextField(
        value = query,
        onValueChange = { query = it },
        label = { Text("Search") },
        singleLine = true,
        modifier = Modifier.fillMaxWidth().padding(horizontal = 20.dp, vertical = 12.dp),
    )
    LazyColumn(modifier = Modifier.fillMaxSize()) {
        if (builtin.isNotEmpty()) {
            item { MetricSectionHeader("Built-in") }
            items(builtin, key = { "b:" + it.value }) { MetricPickRow(it, onPick) }
        }
        if (custom.isNotEmpty()) {
            item { MetricSectionHeader("Custom") }
            items(custom, key = { "c:" + it.value }) { MetricPickRow(it, onPick) }
        }
        if (shown.isEmpty()) {
            item {
                Text(
                    "No metric matches \"$query\".",
                    color = MaterialTheme.colorScheme.onSurfaceVariant,
                    modifier = Modifier.padding(horizontal = 20.dp, vertical = 12.dp),
                )
            }
        }
    }
}

@Composable
private fun MetricSectionHeader(title: String) {
    Text(
        title,
        style = MaterialTheme.typography.labelLarge,
        color = MaterialTheme.colorScheme.primary,
        modifier = Modifier.padding(start = 20.dp, top = 16.dp, end = 20.dp, bottom = 4.dp),
    )
}

@Composable
private fun MetricPickRow(entry: MetricPickEntry, onPick: (MetricPickEntry) -> Unit) {
    Column {
        Column(modifier = Modifier.fillMaxWidth().clickable { onPick(entry) }.padding(horizontal = 20.dp, vertical = 12.dp)) {
            Text(entry.label, style = MaterialTheme.typography.bodyLarge)
            if (entry.label != entry.value) {
                Text(
                    entry.value,
                    style = MaterialTheme.typography.bodySmall,
                    color = MaterialTheme.colorScheme.onSurfaceVariant,
                )
            }
        }
        HorizontalDivider(modifier = Modifier.padding(horizontal = 20.dp))
    }
}
