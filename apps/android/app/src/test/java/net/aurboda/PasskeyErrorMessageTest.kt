package net.aurboda

import androidx.credentials.exceptions.GetCredentialCancellationException
import androidx.credentials.exceptions.GetCredentialUnknownException
import androidx.credentials.exceptions.NoCredentialException
import org.junit.Assert.assertEquals
import org.junit.Assert.assertTrue
import org.junit.Test

class PasskeyErrorMessageTest {
  @Test
  fun `a provider refusal points a self-hoster at the asset-links file of their host`() {
    val message = passkeyErrorMessage(
      GetCredentialUnknownException("Passkeys not supported for this app"),
      "https://health.example.org",
    )
    assertTrue(message.startsWith("Passkeys not supported for this app\n\n"))
    assertTrue(message.contains("https://health.example.org/.well-known/assetlinks.json"))
    assertTrue(message.contains("docs/passkeys.md"))
  }

  @Test
  fun `a cancelled request or no passkey keeps the provider's message alone`() {
    assertEquals(
      "User cancelled",
      passkeyErrorMessage(GetCredentialCancellationException("User cancelled"), "https://aurboda.net"),
    )
    assertEquals(
      "No credentials available",
      passkeyErrorMessage(NoCredentialException("No credentials available"), "https://aurboda.net"),
    )
  }

  @Test
  fun `a refusal without a message still gets a base text`() {
    val message = passkeyErrorMessage(GetCredentialUnknownException(null), "https://aurboda.net")
    assertTrue(message.startsWith("Passkey unavailable\n\n"))
  }
}
