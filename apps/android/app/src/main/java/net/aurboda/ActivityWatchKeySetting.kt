package net.aurboda

import androidx.compose.foundation.text.KeyboardOptions
import androidx.compose.material3.OutlinedTextField
import androidx.compose.material3.Text
import androidx.compose.material3.TextButton
import androidx.compose.runtime.Composable
import androidx.compose.runtime.getValue
import androidx.compose.runtime.mutableStateOf
import androidx.compose.runtime.remember
import androidx.compose.runtime.setValue
import androidx.compose.ui.platform.LocalContext
import androidx.compose.ui.text.input.KeyboardType
import androidx.compose.ui.text.input.PasswordVisualTransformation

@Composable
internal fun ActivityWatchKeySetting() {
  val context = LocalContext.current
  var hasKey by remember { mutableStateOf(!CredentialsManager.getActivityWatchKey(context).isNullOrBlank()) }
  var input by remember { mutableStateOf("") }
  OutlinedTextField(
    value = input,
    onValueChange = { input = it },
    label = { Text("Local ActivityWatch API key") },
    placeholder = { Text(if (hasKey) "Key saved on this phone" else "Optional") },
    supportingText = { Text("In ActivityWatch, swipe in from the left screen edge: API Authentication, Copy Key") },
    singleLine = true,
    visualTransformation = PasswordVisualTransformation(),
    keyboardOptions = KeyboardOptions(keyboardType = KeyboardType.Password),
  )
  TextButton(
    enabled = hasKey || input.isNotBlank(),
    onClick = {
      val key = input.trim().takeIf { it.isNotEmpty() }
      CredentialsManager.saveActivityWatchKey(context, key)
      input = ""
      hasKey = key != null
    },
  ) { Text(if (hasKey && input.isBlank()) "Remove saved key" else "Save key") }
}
