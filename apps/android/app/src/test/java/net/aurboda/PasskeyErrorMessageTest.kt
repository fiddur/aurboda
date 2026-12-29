package net.aurboda

import androidx.credentials.exceptions.GetCredentialCancellationException
import androidx.credentials.exceptions.GetCredentialInterruptedException
import androidx.credentials.exceptions.GetCredentialProviderConfigurationException
import androidx.credentials.exceptions.GetCredentialUnknownException
import androidx.credentials.exceptions.GetCredentialUnsupportedException
import androidx.credentials.exceptions.NoCredentialException
import org.junit.Assert.assertEquals
import org.junit.Assert.assertFalse
import org.junit.Assert.assertNull
import org.junit.Assert.assertTrue
import org.junit.Test

class PasskeyErrorMessageTest {
  @Test
  fun `a provider refusal points a self-hoster at the asset-links file of their host`() {
    val error = passkeyLoginError(
      GetCredentialUnknownException("Passkeys not supported for this app"),
      null,
      "https://health.example.org",
    )
    assertTrue(error.message.startsWith("Passkeys not supported for this app\n\n"))
    assertTrue(error.message.contains("If health.example.org is a self-hosted server"))
    assertTrue(error.message.contains("https://health.example.org/.well-known/assetlinks.json"))
    assertTrue(error.helpUrl!!.contains("docs/passkeys.md"))
    assertEquals("failed", error.code)
  }

  @Test
  fun `the asset-links file is named on the RP ID, which can be a parent domain of the server`() {
    val error = passkeyLoginError(
      GetCredentialUnknownException("Passkeys not supported for this app"),
      "example.org",
      "https://health.example.org",
    )
    assertTrue(error.message.contains("If health.example.org is a self-hosted server"))
    assertTrue(error.message.contains("https://example.org/.well-known/assetlinks.json"))
    assertFalse(error.message.contains("https://health.example.org/.well-known/assetlinks.json"))
  }

  @Test
  fun `a cancelled request or no passkey keeps the provider's message alone`() {
    assertEquals(
      PasskeyLoginResult.Error("User cancelled", code = "cancelled"),
      passkeyLoginError(GetCredentialCancellationException("User cancelled"), "aurboda.net", "https://aurboda.net"),
    )
    assertEquals(
      PasskeyLoginResult.Error("Interrupted", code = "cancelled"),
      passkeyLoginError(GetCredentialInterruptedException("Interrupted"), "aurboda.net", "https://aurboda.net"),
    )
    assertEquals(
      PasskeyLoginResult.Error("No credentials available", code = "failed"),
      passkeyLoginError(NoCredentialException("No credentials available"), "aurboda.net", "https://aurboda.net"),
    )
  }

  @Test
  fun `a device without a usable Credential Manager gets no asset-links hint`() {
    assertEquals(
      PasskeyLoginResult.Error("No provider", code = "unsupported"),
      passkeyLoginError(GetCredentialProviderConfigurationException("No provider"), "aurboda.net", "https://aurboda.net"),
    )
    assertEquals(
      PasskeyLoginResult.Error("Unsupported", code = "unsupported"),
      passkeyLoginError(GetCredentialUnsupportedException("Unsupported"), "aurboda.net", "https://aurboda.net"),
    )
  }

  @Test
  fun `a refusal without a message still gets a base text`() {
    val error = passkeyLoginError(GetCredentialUnknownException(null), null, "https://aurboda.net")
    assertTrue(error.message.startsWith("Passkey unavailable\n\n"))
  }

  @Test
  fun `the RP ID is read from the request options JSON`() {
    assertEquals("example.org", passkeyRpId("""{"challenge":"abc","rpId":"example.org","timeout":60000}"""))
  }

  @Test
  fun `request options without a usable RP ID give none`() {
    assertNull(passkeyRpId("""{"challenge":"abc"}"""))
    assertNull(passkeyRpId("""{"challenge":"abc","rpId":""}"""))
    assertNull(passkeyRpId("""{"challenge":"abc","rpId":null}"""))
    assertNull(passkeyRpId("""{"rpId":{"id":"example.org"}}"""))
    assertNull(passkeyRpId("not json"))
  }

  @Test
  fun `a passkey request is for the host of the server or a parent domain of it`() {
    assertTrue(passkeyRpMatchesServer("health.example.org", "https://health.example.org"))
    assertTrue(passkeyRpMatchesServer("example.org", "https://health.example.org/"))
    assertTrue(passkeyRpMatchesServer("Example.org", "https://HEALTH.example.org:8443"))
  }

  @Test
  fun `a passkey request for another site is refused`() {
    assertFalse(passkeyRpMatchesServer("aurboda.net", "https://evil.example"))
    assertFalse(passkeyRpMatchesServer("aurboda.net", "https://notaurboda.net"))
    assertFalse(passkeyRpMatchesServer("health.example.org", "https://example.org"))
    assertFalse(passkeyRpMatchesServer("app.example.org", "https://api.example.org"))
    assertFalse(passkeyRpMatchesServer(null, "https://health.example.org"))
    assertFalse(passkeyRpMatchesServer("", "https://health.example.org"))
    assertFalse(passkeyRpMatchesServer("example.org", "not a url"))
  }

  @Test
  fun `a parent domain needs two labels, so a bare top-level domain is refused`() {
    assertFalse(passkeyRpMatchesServer("com", "https://aurboda.example.com"))
    assertTrue(passkeyRpMatchesServer("example.com", "https://aurboda.example.com"))
    assertTrue(passkeyRpMatchesServer("localhost", "http://localhost:8080"))
  }

  @Test
  fun `an IP address host only matches itself`() {
    assertTrue(passkeyRpMatchesServer("10.0.2.2", "http://10.0.2.2:8080"))
    assertFalse(passkeyRpMatchesServer("2.2", "http://10.0.2.2:8080"))
    assertFalse(passkeyRpMatchesServer("0.2.2", "http://10.0.2.2:8080"))
    assertTrue(passkeyRpMatchesServer("::1", "http://[::1]:8080"))
  }

  @Test
  fun `the refusal names the site asked for and the address of the server`() {
    val error = passkeyOtherSiteError("aurboda.net", "https://evil.example")
    assertTrue(error.message.contains("a passkey of aurboda.net"))
    assertTrue(error.message.contains("(evil.example)"))
    assertEquals("failed", error.code)
    assertNull(error.helpUrl)
  }
}
