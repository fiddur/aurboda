package net.aurboda

import android.Manifest
import android.app.Application
import android.app.NotificationManager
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
import java.time.Instant
import java.util.concurrent.CountDownLatch
import java.util.concurrent.TimeUnit
import kotlin.concurrent.thread
import kotlinx.coroutines.runBlocking
import org.junit.Assert.assertEquals
import org.junit.Assert.assertFalse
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
    setCentralNotifyHighWater(context, seen)
    setNotifyHighWater(context, seen)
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

  private fun page(title: String) =
    """{"notifications":[{"id":"$NOTIFICATION_ID","type":"feed_reply","title":"$title","created_at":"2026-12-30T09:00:00Z"}]}"""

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
    assertEquals(Instant.parse("2026-12-30T09:00:00Z"), getCentralNotifyHighWater(context))
  }

  @Test
  fun `a poll under way at a sign-out shows nothing and leaves it unseen`() = runBlocking {
    poll(server(*newNotification) { path -> if (path == "/notifications/types") signOut() })

    assertEquals(emptySet<String>(), shade())
    assertEquals(seen, getCentralNotifyHighWater(context))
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
    assertEquals(seen, getCentralNotifyHighWater(context))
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
    assertEquals(seen, getNotifyHighWater(context))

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
  fun `a poll that finds nobody signed in empties the shade`() = runBlocking {
    signOut()
    show("Bob replied")
    TestListenableWorkerBuilder.from(context, NotificationWorker::class.java).build().doWork()
    assertEquals(emptySet<String>(), shade())
  }
}
