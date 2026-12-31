package net.aurboda

import android.app.Application
import androidx.test.core.app.ApplicationProvider
import io.ktor.client.HttpClient
import io.ktor.client.engine.mock.MockEngine
import io.ktor.client.engine.mock.respond
import io.ktor.client.plugins.contentnegotiation.ContentNegotiation
import io.ktor.http.HttpHeaders
import io.ktor.http.headersOf
import io.ktor.serialization.kotlinx.json.json
import kotlinx.coroutines.test.runTest
import net.aurboda.ble.queueTreadmillActivity
import org.junit.Assert.assertEquals
import org.junit.Assert.assertNull
import org.junit.Assert.assertThrows
import org.junit.Before
import org.junit.Test
import org.junit.runner.RunWith
import org.robolectric.RobolectricTestRunner
import org.robolectric.annotation.Config
import java.security.GeneralSecurityException
import java.util.concurrent.CompletableFuture
import java.util.concurrent.CountDownLatch
import java.util.concurrent.TimeUnit
import java.util.concurrent.TimeoutException
import kotlin.concurrent.thread

@RunWith(RobolectricTestRunner::class)
@Config(sdk = [34], application = android.app.Application::class)
class AccountQueueTest {
  private val context: Application = ApplicationProvider.getApplicationContext()
  private val requests = mutableListOf<String>()

  @Before
  fun setUp() = installFakeAndroidKeyStore()

  private fun signIn(who: CredentialsManager.Credentials) =
    CredentialsManager.saveCredentials(context, who.serverUrl, who.username, who.authToken)

  private fun signOut() = CredentialsManager.clearCredentials(context)

  private fun entry(id: String, account: AccountName?) = PendingEntry(
    id = id,
    data = PendingPayload.Metric(PendingMetricPayload(metric = "weight", value = 72.5, time = "2026-11-01T08:00:00Z")),
    created_at = "2026-11-01T08:00:00Z",
    account = account,
  )

  private fun queued(account: AccountName?): List<String> =
    getPendingEntries(context).filter { it.account == account }.map { it.id }

  private fun server(during: () -> Unit = {}): HttpClient =
    HttpClient(
      MockEngine { request ->
        requests += "${request.url.host} ${request.headers[HttpHeaders.Authorization]}"
        during()
        respond("""{"success":true}""", headers = headersOf(HttpHeaders.ContentType, "application/json"))
      },
    ) {
      install(ContentNegotiation) { json(appJson) }
    }

  private suspend fun sendFor(who: CredentialsManager.Credentials, id: String, during: () -> Unit = {}) =
    sendAndSettlePendingEntry(context, id, emptyList(), pendingEntrySenders(server(during), who))

  @Test
  fun `an entry is listed and sent for its own account only`() = runTest {
    addPendingEntry(context, entry("a", alice.account))
    addPendingEntry(context, entry("c", carol.account))

    assertEquals(listOf("c"), getPendingEntries(context, carol.account).map { it.id })
    assertNull(sendFor(carol, "a"))
    assertEquals(emptyList<String>(), requests)
    assertEquals(listOf(entry("a", alice.account), entry("c", carol.account)), getPendingEntries(context))

    assertNull(sendFor(alice, "a")?.error)
    assertEquals(listOf("aurboda.example Bearer alice-token"), requests)
    assertEquals(listOf(entry("c", carol.account)), getPendingEntries(context))
  }

  @Test
  fun `a send under way when another account signs in stays the first one's to its end`() = runTest {
    signIn(alice)
    addPendingEntry(context, entry("a1", alice.account))
    addPendingEntry(context, entry("a2", alice.account))

    assertNull(sendFor(alice, "a1", during = { signIn(carol) })?.error)

    assertEquals(listOf("aurboda.example Bearer alice-token"), requests)
    assertEquals(listOf("a2"), queued(alice.account))
    assertEquals(emptyList<String>(), queued(carol.account))
  }

  @Test
  fun `an entry waits through a sign-out and another account for its own`() {
    signIn(alice)
    addPendingEntry(context, entry("a", alice.account))

    signOut()
    signIn(carol)
    signOut()
    signIn(alice)

    assertEquals(listOf(entry("a", alice.account)), getPendingEntries(context, alice.account))
  }

  @Test
  @Config(application = AurbodaApplication::class)
  fun `what an older version queued goes to the account signed in at the update`() {
    signIn(alice)
    addPendingEntry(context, entry("old", null))
    addPendingEntry(context, entry("c", carol.account))

    context.onCreate()
    signIn(carol)

    assertEquals(listOf("old"), queued(alice.account))
    assertEquals(listOf("c"), queued(carol.account))
  }

  @Test
  fun `what an older version queued and left signed out goes to the first to sign in`() {
    addPendingEntry(context, entry("old", null))
    claimUnnamedEntries(context) { CredentialsManager.lastAccount(context) }
    assertEquals(listOf("old"), queued(null))

    signIn(alice)
    signIn(carol)

    assertEquals(listOf("old"), queued(alice.account))
  }

  @Test
  fun `the account last signed in is known after a sign-out, without its token`() {
    assertNull(CredentialsManager.lastAccount(context))
    signIn(alice)
    assertEquals(alice.account, CredentialsManager.lastAccount(context))
    assertEquals(alice.account, CredentialsManager.signedInAccount(context))

    signOut()
    assertEquals(alice.account, CredentialsManager.lastAccount(context))
    assertNull(CredentialsManager.signedInAccount(context))
    assertNull(CredentialsManager.getCredentials(context))

    signIn(carol)
    assertEquals(carol.account, CredentialsManager.lastAccount(context))
  }

  @Test
  fun `asking for the last account waits for a sign-in under way`() {
    signIn(alice)
    val asked = CountDownLatch(1)
    val answer = CompletableFuture<AccountName?>()
    CredentialsManager.whileSignedInTo(context, alice) {
      thread {
        asked.countDown()
        answer.complete(CredentialsManager.lastAccount(context))
      }
      asked.await()
      assertThrows(TimeoutException::class.java) { answer.get(300, TimeUnit.MILLISECONDS) }
      signIn(carol)
    }
    assertEquals(carol.account, answer.get(10, TimeUnit.SECONDS))
  }

  @Test
  @Config(application = AurbodaApplication::class)
  fun `with a store that cannot be read the app still starts, and a finished run waits without an account until it can`() {
    signIn(carol)
    addPendingEntry(context, entry("old", null))
    loseMasterKey()
    assertThrows(GeneralSecurityException::class.java) { CredentialsManager.getCredentials(context) }
    assertNull(CredentialsManager.signedInAccount(context))

    context.onCreate()
    val run = queueTreadmillActivity(context, PendingActivityPayload("treadmill", "2026-11-01T08:00:00Z"), account = null)
    releasePendingEntry(run.id)

    assertEquals(listOf("old", run.id), queued(null))

    claimUnnamedEntries(context) { carol.account }
    assertEquals(listOf("old", run.id), queued(carol.account))
  }

  @Test
  fun `one server has one spelling, and another address is another account`() {
    val same = listOf("https://aurboda.example/", "https://Aurboda.Example", "aurboda.example")
    assertEquals(setOf(alice.account), same.map { accountName(it, "alice") }.toSet())

    val others = listOf("http://192.168.1.5", "http://192.168.1.5:8080", "https://aurboda.example/path")
    assertEquals(4, (others.map { accountName(it, "alice") } + alice.account).toSet().size)
  }

  @Test
  fun `entries are moved or deleted for one account, except that one being sent is not moved`() {
    val atHome = accountName("http://192.168.1.5:8080", "alice")
    addPendingEntry(context, entry("home", atHome))
    addPendingEntry(context, entry("sending", atHome), claim = true)
    addPendingEntry(context, entry("c", carol.account))

    movePendingEntries(context, from = atHome, to = alice.account)
    releasePendingEntry("sending")
    assertEquals(listOf("home"), queued(alice.account))
    assertEquals(listOf("sending"), queued(atHome))

    removePendingEntriesOf(context, alice.account)
    assertEquals(listOf("sending", "c"), getPendingEntries(context).map { it.id })
  }
}
