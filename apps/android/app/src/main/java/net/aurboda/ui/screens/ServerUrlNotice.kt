package net.aurboda.ui.screens

import androidx.compose.foundation.layout.Spacer
import androidx.compose.foundation.layout.fillMaxWidth
import androidx.compose.foundation.layout.height
import androidx.compose.material3.MaterialTheme
import androidx.compose.material3.Text
import androidx.compose.runtime.Composable
import androidx.compose.ui.Modifier
import androidx.compose.ui.unit.dp
import net.aurboda.ServerUrlCheck
import net.aurboda.message

/** The line under a server address field when the address is not encrypted. */
@Composable
internal fun ServerUrlNotice(check: ServerUrlCheck) {
    val message = check.message() ?: return
    Spacer(modifier = Modifier.height(4.dp))
    Text(
        text = message,
        modifier = Modifier.fillMaxWidth(),
        color = MaterialTheme.colorScheme.error,
        style = MaterialTheme.typography.bodySmall,
    )
}
