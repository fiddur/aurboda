package net.aurboda

import android.content.Context
import androidx.credentials.exceptions.CreateCredentialCancellationException
import androidx.credentials.exceptions.CreateCredentialInterruptedException
import androidx.credentials.exceptions.CreateCredentialNoCreateOptionException
import androidx.credentials.exceptions.CreateCredentialProviderConfigurationException
import androidx.credentials.exceptions.CreateCredentialUnknownException
import androidx.credentials.exceptions.CreateCredentialUnsupportedException
import kotlinx.coroutines.test.runTest
import org.junit.Assert.assertEquals
import org.junit.Assert.assertNull
import org.junit.Assert.assertTrue
import org.junit.Test
import org.junit.runner.RunWith
import org.robolectric.RobolectricTestRunner
import org.robolectric.RuntimeEnvironment
import org.robolectric.annotation.Config

// Robolectric only for android.util.Log and a Context.
@RunWith(RobolectricTestRunner::class)
@Config(sdk = [34], application = android.app.Application::class)
class PasskeyCreationTest {
  private val server = "https://health.example.org"
  private val options = """{"challenge":"abc","rp":{"id":"example.org","name":"Aurboda"},"user":{"id":"u"}}"""

  private class FakeCreator(private val answer: () -> String) : PasskeyCreator {
    val requests = mutableListOf<String>()

    override suspend fun create(context: Context, requestJson: String): String {
      requests += requestJson
      return answer()
    }
  }

  private suspend fun create(creator: PasskeyCreator, optionsJson: String = options): PasskeyCreateResult =
    createPasskeyForServer(RuntimeEnvironment.getApplication(), server, optionsJson, creator)

  @Test
  fun `a created passkey is answered with the registration response, from the options as given`() = runTest {
    val creator = FakeCreator { """{"id":"cred"}""" }
    assertEquals(PasskeyCreateResult.Created("""{"id":"cred"}"""), create(creator))
    assertEquals(listOf(options), creator.requests)
  }

  @Test
  fun `options for another site are refused without a prompt`() = runTest {
    val creator = FakeCreator { "never" }
    val result = create(creator, """{"challenge":"abc","rp":{"id":"aurboda.net","name":"x"}}""")
    assertTrue(result is PasskeyCreateResult.Failed && result.code == "other_site")
    assertTrue((result as PasskeyCreateResult.Failed).message.contains("a passkey of aurboda.net"))
    assertTrue(creator.requests.isEmpty())
  }

  @Test
  fun `options without an RP ID are refused without a prompt`() = runTest {
    val creator = FakeCreator { "never" }
    val result = create(creator, """{"challenge":"abc"}""")
    assertEquals("other_site", (result as PasskeyCreateResult.Failed).code)
    assertTrue(creator.requests.isEmpty())
  }

  @Test
  fun `a cancelled or interrupted prompt is cancelled`() = runTest {
    for (e in listOf(CreateCredentialCancellationException("x"), CreateCredentialInterruptedException("x"))) {
      assertEquals(
        PasskeyCreateResult.Failed("cancelled", PASSKEY_CANCELLED_MESSAGE),
        create(FakeCreator { throw e }),
      )
    }
  }

  @Test
  fun `a device without a usable provider is unsupported`() = runTest {
    for (
      e in listOf(
        CreateCredentialUnsupportedException("x"),
        CreateCredentialProviderConfigurationException("x"),
        CreateCredentialNoCreateOptionException("x"),
      )
    ) {
      assertEquals(
        PasskeyCreateResult.Failed("unsupported", PASSKEY_UNSUPPORTED_MESSAGE),
        create(FakeCreator { throw e }),
      )
    }
  }

  @Test
  fun `another provider refusal points at the asset-links file of the RP ID`() = runTest {
    val result = create(FakeCreator { throw CreateCredentialUnknownException("Not allowed for this app") })
    result as PasskeyCreateResult.Failed
    assertEquals("failed", result.code)
    assertTrue(result.message.startsWith("Not allowed for this app\n\n"))
    assertTrue(result.message.contains("https://example.org/.well-known/assetlinks.json"))
    assertEquals(PASSKEY_DOCS_URL, result.helpUrl)
  }

  @Test
  fun `any other failure is failed with its message`() = runTest {
    val result = create(FakeCreator { throw IllegalStateException("Unexpected credential type: x") })
    assertEquals(PasskeyCreateResult.Failed("failed", "Unexpected credential type: x"), result)
  }

  @Test
  fun `the RP ID of creation options is rp id`() {
    assertEquals("example.org", passkeyCreationRpId(options))
  }

  @Test
  fun `creation options without a usable RP ID give none`() {
    assertNull(passkeyCreationRpId("""{"challenge":"abc"}"""))
    assertNull(passkeyCreationRpId("""{"rp":{"name":"x"}}"""))
    assertNull(passkeyCreationRpId("""{"rp":{"id":""}}"""))
    assertNull(passkeyCreationRpId("""{"rp":{"id":null}}"""))
    assertNull(passkeyCreationRpId("""{"rp":{"id":7}}"""))
    assertNull(passkeyCreationRpId("""{"rp":"example.org"}"""))
    assertNull(passkeyCreationRpId("""{"rpId":"example.org"}"""))
    assertNull(passkeyCreationRpId("not json"))
  }
}
