package net.aurboda

import android.Manifest
import android.app.Application
import android.app.NotificationManager
import android.content.Context
import android.content.ContextWrapper
import android.content.SharedPreferences
import androidx.core.app.NotificationCompat
import androidx.core.app.NotificationManagerCompat
import androidx.test.core.app.ApplicationProvider
import androidx.work.Configuration
import androidx.work.testing.TestListenableWorkerBuilder
import androidx.work.testing.WorkManagerTestInitHelper
import io.ktor.client.HttpClient
import io.ktor.client.engine.mock.MockEngine
import io.ktor.client.engine.mock.respond
import io.ktor.client.plugins.contentnegotiation.ContentNegotiation
import io.ktor.http.HttpHeaders
import io.ktor.http.HttpStatusCode
import io.ktor.http.headersOf
import io.ktor.serialization.kotlinx.json.json
import java.security.GeneralSecurityException
import java.time.Instant
import java.util.concurrent.CountDownLatch
import java.util.concurrent.TimeUnit
import kotlin.concurrent.thread
import kotlinx.coroutines.runBlocking
import org.junit.Assert.assertEquals
import org.junit.Assert.assertFalse
import org.junit.Assert.assertThrows
import org.junit.Assert.assertTrue
import org.junit.Before
import org.junit.Test
import org.junit.runner.RunWith
import org.robolectric.RobolectricTestRunner
import org.robolectric.Shadows.shadowOf
import org.robolectric.annotation.Config

private const val SERVER = "https://aurboda.example"
private const val NOTIFICATION_ID = "11111111-1111-4111-8111-111111111111"

/** `runBlocking` rather than `runTest`: its clock would run past the action's timeout while the mock server works. */
@RunWith(RobolectricTestRunner::class)
@Config(sdk = [34], application = android.app.Application::class)
class AccountNotificationsTest {
  private val context: Application = ApplicationProvider.getApplicationContext()
  private val seen = Instant.parse("2026-12-30T08:00:00Z")

  @Before
  fun signInAsAlice() {
    installFakeAndroidKeyStore()
    shadowOf(context).grantPermissions(Manifest.permission.POST_NOTIFICATIONS)
    WorkManagerTestInitHelper.initializeTestWorkManager(context, Configuration.Builder().build())
    signIn("alice")
    setPostNotificationsEnabled(context, true)
    setCentralNotifyHighWater(context, alice.account, seen)
    setNotifyHighWater(context, alice.account, seen)
  }

  private fun signIn(username: String, serverUrl: String = SERVER, token: String = "$username-token") =
    CredentialsManager.saveCredentials(context, serverUrl, username, token)

  private fun signOut() = CredentialsManager.clearCredentials(context)

  private fun show(title: String, id: Int = title.hashCode(), tag: String? = null, isOngoing: Boolean = false) =
    NotificationManagerCompat.from(context).notify(
      tag,
      id,
      NotificationCompat.Builder(context, "any").setSmallIcon(R.mipmap.ic_launcher).setContentTitle(title).setOngoing(isOngoing).build(),
    )

  private fun shade(): Set<String?> =
    context.getSystemService(NotificationManager::class.java).activeNotifications
      .map { it.notification.extras.getString(NotificationCompat.EXTRA_TITLE) }
      .toSet()

  /** Answers a path with a body, or 404; [during] runs while the server is working on the request. */
  private fun server(vararg answers: Pair<String, String>, during: (path: String) -> Unit = {}): HttpClient =
    HttpClient(
      MockEngine { request ->
        val path = request.url.encodedPath.removePrefix("/api")
        during(path)
        val body = answers.toMap()[path]
        respond(
          content = body ?: "{}",
          status = if (body == null) HttpStatusCode.NotFound else HttpStatusCode.OK,
          headers = headersOf(HttpHeaders.ContentType, "application/json"),
        )
      },
    ) {
      install(ContentNegotiation) { json(appJson) }
      install(tokenRefusalPlugin { forgetRefusedToken(context, it, notify = true) })
    }

  private suspend fun poll(httpClient: HttpClient) =
    TestListenableWorkerBuilder.from(context, NotificationWorker::class.java).build().poll { httpClient }

  private fun page(title: String, createdAt: String = "2026-12-30T09:00:00Z") =
    """{"notifications":[{"id":"$NOTIFICATION_ID","type":"feed_reply","title":"$title","created_at":"$createdAt"}]}"""

  private val newNotification = arrayOf("/notifications" to page("Bob replied"), "/notifications/types" to """{"types":[]}""")

  @Test
  fun `signing out empties the shade, but for what is running and the word that the app was signed out`() {
    show("Bob replied")
    show("Of a later version", tag = "tagged")
    show("Meditation", tag = "activity_timer", isOngoing = true)
    notifySignedOut(context)

    AppState(context, AppScreen.Main).logout()

    assertEquals(setOf("Meditation", "Signed out of Aurboda"), shade())
  }

  @Test
  fun `a refused token empties the shade and says so, an older one does nothing`() {
    show("Bob replied")
    forgetRefusedToken(context, "an-older-token", notify = true)
    assertEquals(setOf("Bob replied"), shade())

    forgetRefusedToken(context, "alice-token", notify = true)
    assertEquals(setOf("Signed out of Aurboda"), shade())
  }

  @Test
  fun `a new token of the same account changes nothing`() {
    show("Bob replied")
    signIn("alice", token = "handed-back")
    assertTrue(CredentialsManager.replaceToken(context, CredentialsManager.getCredentials(context)!!, "renewed", 1L))
    assertEquals(setOf("Bob replied"), shade())
  }

  @Test
  fun `signing in to another account without a sign-out empties the shade`() {
    show("Bob replied")
    signIn("carol")
    assertEquals(emptySet<String>(), shade())

    show("Dave replied")
    signIn("carol", serverUrl = "https://other.example")
    assertEquals(emptySet<String>(), shade())
  }

  @Test
  fun `a poll shows what is new and marks it as seen, also when the token is replaced meanwhile`() = runBlocking {
    poll(server(*newNotification) { path -> if (path == "/notifications/types") signIn("alice", token = "handed-back") })

    assertEquals(setOf("Bob replied"), shade())
    assertEquals(Instant.parse("2026-12-30T09:00:00Z"), getCentralNotifyHighWater(context, alice.account))
  }

  @Test
  fun `a poll under way at a sign-out shows nothing and leaves it unseen`() = runBlocking {
    poll(server(*newNotification) { path -> if (path == "/notifications/types") signOut() })

    assertEquals(emptySet<String>(), shade())
    assertEquals(seen, getCentralNotifyHighWater(context, alice.account))
  }

  @Test
  fun `a poll for one account shows nothing once another is signed in`() = runBlocking {
    val client = server(*newNotification) { path ->
      if (path == "/notifications/types") {
        signOut()
        signIn("carol")
      }
    }
    poll(client)

    assertEquals(emptySet<String>(), shade())
    assertEquals(seen, getCentralNotifyHighWater(context, alice.account))
  }

  @Test
  fun `what a poll did not get to show comes at its account's next sign-in, also after another account's polls`() = runBlocking {
    val client = server(*newNotification) { path -> if (path == "/notifications/types") signIn("carol") }
    poll(client)
    poll(server("/notifications" to page("Of carol", createdAt = "2026-12-30T10:00:00Z")))
    assertEquals(emptySet<String>(), shade())
    assertEquals(Instant.parse("2026-12-30T10:00:00Z"), getCentralNotifyHighWater(context, carol.account))

    signIn("alice")
    poll(server(*newNotification))
    assertEquals(setOf("Bob replied"), shade())
  }

  /** As a version that kept one mark per phone left it. */
  private fun leaveUnnamedMarks() =
    context.getSharedPreferences("AurbodaAppPrefs", Context.MODE_PRIVATE).edit()
      .remove("centralNotificationsHighWater/$SERVER/alice")
      .remove("postNotificationsHighWater/$SERVER/alice")
      .putString("centralNotificationsHighWater", seen.toString())
      .putString("postNotificationsHighWater", seen.minusSeconds(60).toString())
      .commit()

  private fun marks(account: AccountName) = getCentralNotifyHighWater(context, account) to getNotifyHighWater(context, account)

  private val unnamedMarks = seen to seen.minusSeconds(60)

  @Test
  fun `the marks of an older version are those of the account signed in at the update`() = runBlocking {
    leaveUnnamedMarks()

    poll(server(*newNotification))

    assertEquals(setOf("Bob replied"), shade())
    signIn("carol")
    assertEquals(Instant.parse("2026-12-30T09:00:00Z") to unnamedMarks.second, marks(alice.account))
    assertEquals(null to null, marks(carol.account))
  }

  @Test
  fun `the marks of an older version stay with their account when another signs in before a poll`() {
    leaveUnnamedMarks()
    signOut()
    signIn("carol")

    assertEquals(unnamedMarks, marks(alice.account))
    assertEquals(null to null, marks(carol.account))
    assertEquals(null to null, marks(alice.account.copy(server_url = "https://other.example")))
  }

  @Test
  fun `the marks of an older version that was signed out go to the first to sign in`() {
    leaveUnnamedMarks()
    context.getSharedPreferences("AurbodaSecurePrefs", Context.MODE_PRIVATE).edit().clear().commit()
    signIn("carol")
    assertEquals(unnamedMarks, marks(carol.account))

    signIn("alice")
    assertEquals(unnamedMarks, marks(carol.account))
    assertEquals(null to null, marks(alice.account))
  }

  @Test
  fun `the marks of an older version are kept when a sign-in and a poll claim them at the same moment`() {
    leaveUnnamedMarks()
    val prefs = context.getSharedPreferences("AurbodaAppPrefs", Context.MODE_PRIVATE)
    var isOtherDone = false
    fun <T> T.beforeTheOther(): T {
      if (!isOtherDone) claimUnnamedMarks(context, alice.account)
      isOtherDone = true
      return this
    }
    val interrupted = object : SharedPreferences by prefs {
      override fun contains(key: String?) = prefs.contains(key).beforeTheOther()

      override fun getString(key: String?, defValue: String?) = prefs.getString(key, defValue).beforeTheOther()
    }
    val racing = object : ContextWrapper(context) {
      override fun getSharedPreferences(name: String?, mode: Int) = interrupted
    }

    claimUnnamedMarks(racing, alice.account)

    assertTrue(isOtherDone)
    assertEquals(unnamedMarks, marks(alice.account))
  }

  @Test
  fun `a sign-in that fails because the store cannot be read leaves the marks of an older version`() {
    leaveUnnamedMarks()
    loseMasterKey()
    assertThrows(GeneralSecurityException::class.java) { signIn("carol") }

    assertEquals(null to null, marks(carol.account))
    claimUnnamedMarks(context, alice.account)
    assertEquals(unnamedMarks, marks(alice.account))
  }

  @Test
  fun `a poll whose token is refused half way leaves only the word that the app was signed out`() = runBlocking {
    val client = HttpClient(
      MockEngine { request ->
        val isPage = request.url.encodedPath == "/api/notifications"
        respond(if (isPage) page("Bob replied") else "{}", if (isPage) HttpStatusCode.OK else HttpStatusCode.Unauthorized)
      },
    ) { install(tokenRefusalPlugin { forgetRefusedToken(context, it, notify = true) }) }
    poll(client)

    assertEquals(setOf("Signed out of Aurboda"), shade())
  }

  @Test
  fun `a revised notification is not shown again after a sign-out`() = runBlocking {
    poll(server(*newNotification))
    assertEquals(setOf("Bob replied"), shade())

    var asked = 0
    poll(server("/notifications" to page("Bob changed the reply")) { path -> if (path == "/notifications" && ++asked == 2) signOut() })

    assertEquals(2, asked)
    assertEquals(emptySet<String>(), shade())
  }

  @Test
  fun `the post poll of an older server shows nothing after a sign-out either`() = runBlocking {
    val answers = arrayOf(
      "/feed/following" to """{"following":[{"actor_uri":"https://b.example/bob","notify_on_post":true}]}""",
      "/feed/timeline" to
        """{"entries":[{"object_uri":"o1","actor_uri":"https://b.example/bob","display_name":"Bob","published_at":"2026-12-30T09:00:00Z"}]}""",
    )
    poll(server(*answers) { path -> if (path == "/feed/timeline") signOut() })
    assertEquals(emptySet<String>(), shade())
    assertEquals(seen, getNotifyHighWater(context, alice.account))

    signIn("alice")
    poll(server(*answers))
    assertEquals(setOf("Bob"), shade())
  }

  @Test
  fun `an action that worked takes its own notification away and no other`() = runBlocking {
    show("Your run", id = 7)
    show("Bob replied")
    val client = server("/notifications/$NOTIFICATION_ID/actions/skip" to "{}")
    NotificationActionReceiver().runAction(context, client, TappedAction(NOTIFICATION_ID, "skip", 7, null, "Your run"))
    assertEquals(setOf("Bob replied"), shade())
  }

  @Test
  fun `a failed action says so, but not after a sign-out or to another account`() = runBlocking {
    val tapped = TappedAction(NOTIFICATION_ID, "skip", 7, null, "Your run")
    val receiver = NotificationActionReceiver()

    receiver.runAction(context, server(), tapped)
    assertEquals(setOf("Your run"), shade())

    receiver.runAction(context, server { signOut() }, tapped)
    assertEquals(emptySet<String>(), shade())

    signIn("alice")
    receiver.runAction(context, server { signIn("carol") }, tapped)
    assertEquals(emptySet<String>(), shade())
  }

  @Test
  fun `an action tapped while signed out is not sent and takes the leftovers away`() = runBlocking {
    signOut()
    show("Bob replied")
    NotificationActionReceiver().runAction(context, server { error("sent") }, TappedAction(NOTIFICATION_ID, "skip", 7, null, "Your run"))
    assertEquals(emptySet<String>(), shade())
  }

  @Test
  fun `a sign-out waits for what is being shown and then takes it away`() {
    val alice = CredentialsManager.getCredentials(context)!!
    val signedOut = CountDownLatch(1)

    val shown = CredentialsManager.whileSignedInTo(context, alice) {
      thread {
        signOut()
        signedOut.countDown()
      }
      assertFalse(signedOut.await(300, TimeUnit.MILLISECONDS))
      show("Bob replied")
    }

    assertTrue(shown)
    assertTrue(signedOut.await(10, TimeUnit.SECONDS))
    assertEquals(emptySet<String>(), shade())
    assertFalse(CredentialsManager.whileSignedInTo(context, alice) { error("signed out") })
  }

  @Test
  fun `the credentials are not read in the middle of a sign-in`() {
    val alice = CredentialsManager.getCredentials(context)!!
    val read = CountDownLatch(1)
    CredentialsManager.whileSignedInTo(context, alice) {
      thread {
        CredentialsManager.getCredentials(context)
        read.countDown()
      }
      assertFalse(read.await(300, TimeUnit.MILLISECONDS))
    }
    assertTrue(read.await(10, TimeUnit.SECONDS))
  }

  @Test
  fun `a poll that finds nobody signed in empties the shade`() = runBlocking {
    signOut()
    show("Bob replied")
    TestListenableWorkerBuilder.from(context, NotificationWorker::class.java).build().doWork()
    assertEquals(emptySet<String>(), shade())
  }

  @Test
  fun `the unread number goes with the sign-out, and an answer for another account does not count`() = runBlocking {
    val state = AppState(context, AppScreen.Main)
    suspend fun refresh(during: () -> Unit = {}) =
      state.refreshUnreadNotifications(server("/notifications" to """{"unread_count":3}""") { during() })

    refresh()
    assertEquals(3, state.unreadNotifications)
    state.logout()
    assertEquals(0, state.unreadNotifications)

    signIn("alice")
    refresh { signIn("carol") }
    assertEquals(0, state.unreadNotifications)
  }
}
