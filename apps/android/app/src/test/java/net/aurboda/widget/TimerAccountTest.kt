package net.aurboda.widget

import android.Manifest
import android.app.Application
import android.app.NotificationManager
import android.appwidget.AppWidgetManager
import android.content.Context
import android.content.IntentFilter
import android.content.SharedPreferences
import android.os.Looper
import android.view.View
import android.widget.TextView
import androidx.test.core.app.ApplicationProvider
import androidx.work.Configuration
import androidx.work.testing.WorkManagerTestInitHelper
import io.ktor.client.HttpClient
import io.ktor.client.engine.mock.MockEngine
import io.ktor.client.engine.mock.respond
import io.ktor.client.plugins.contentnegotiation.ContentNegotiation
import io.ktor.http.HttpHeaders
import io.ktor.http.headersOf
import io.ktor.serialization.kotlinx.json.json
import kotlinx.coroutines.test.runTest
import net.aurboda.CredentialsManager
import net.aurboda.R
import net.aurboda.alice
import net.aurboda.appJson
import net.aurboda.carol
import net.aurboda.installFakeAndroidKeyStore
import net.aurboda.loseMasterKey
import org.junit.After
import org.junit.Assert.assertEquals
import org.junit.Assert.assertNotNull
import org.junit.Assert.assertNull
import org.junit.Assert.assertThrows
import org.junit.Assert.assertTrue
import org.junit.Before
import org.junit.Test
import org.junit.runner.RunWith
import org.robolectric.RobolectricTestRunner
import org.robolectric.Shadows.shadowOf
import org.robolectric.annotation.Config
import java.security.GeneralSecurityException

private const val START = "/activities/start"
private const val STARTED = """{"id":"on-the-server","activity_type":"reading","start_time":"2026-12-30T08:00:00Z"}"""

@RunWith(RobolectricTestRunner::class)
@Config(sdk = [34], application = android.app.Application::class)
class TimerAccountTest {
    private val context: Application = ApplicationProvider.getApplicationContext()
    private val t0 = System.currentTimeMillis() - 5 * 60_000L
    private val widgets = AppWidgetManager.getInstance(context)

    /** Each request as "who path". */
    private val seen = mutableListOf<String>()

    @Before
    fun setUp() {
        installFakeAndroidKeyStore()
        shadowOf(context).grantPermissions(Manifest.permission.POST_NOTIFICATIONS)
        WorkManagerTestInitHelper.initializeTestWorkManager(context, Configuration.Builder().build())
        // The app's own receivers are not in the unit tests' manifest.
        val updates = IntentFilter(ActivityTimerWidgetProvider.ACTION_UPDATE_WIDGETS)
        context.registerReceiver(ActivityTimerWidgetProvider(), updates, Context.RECEIVER_NOT_EXPORTED)
        signIn(alice)
    }

    @After
    fun silence() = TimerSoundService.cancel(context, runId = null)

    private fun save(who: CredentialsManager.Credentials) = CredentialsManager.saveCredentials(context, who.serverUrl, who.username, who.authToken)

    /** With what the sign-in leaves for the main thread to do. */
    private fun signIn(who: CredentialsManager.Credentials) {
        save(who)
        shadowOf(Looper.getMainLooper()).idle()
    }

    private fun prefs(): SharedPreferences = context.getSharedPreferences("activity_timers", Context.MODE_PRIVATE)

    private fun placeWidget(): Int = shadowOf(widgets).createWidget(ActivityTimerWidgetProvider::class.java, R.layout.widget_activity_timer)

    private fun configure(widgetId: Int, type: String) =
        ActivityTimerStore.saveConfig(context, TimerWidgetConfig(widget_id = widgetId, activity_types = listOf(type), notify = true))

    private fun startTimer(widgetId: Int, type: String, id: String) =
        ActivityTimerStore.tap(context) { records, _ -> tapTimer(records, widgetId, type, t0, id) }

    private fun nameShown(widgetId: Int): String =
        shadowOf(widgets).getViewFor(widgetId).findViewById<TextView>(R.id.timer_name).text.toString()

    private fun isRunningShown(widgetId: Int): Boolean =
        shadowOf(widgets).getViewFor(widgetId).findViewById<View>(R.id.timer_chrono).visibility == View.VISIBLE

    private fun timersInShade(): Int = context.getSystemService(NotificationManager::class.java).activeNotifications.count { it.tag == "activity_timer" }

    private fun timesDrawnAnew(): Int = shadowOf(context).broadcastIntents.count { it.action == ActivityTimerWidgetProvider.ACTION_UPDATE_WIDGETS }

    /** Starts what it is asked to, and answers [running] as the running list; [during] runs while it works on a request. */
    private fun server(running: String = "", during: (path: String) -> Unit = {}): () -> HttpClient = {
        HttpClient(
            MockEngine { request ->
                val path = request.url.encodedPath.removePrefix("/api")
                seen += "${request.headers[HttpHeaders.Authorization]?.removePrefix("Bearer ")?.removeSuffix("-token")} $path"
                during(path)
                respond(
                    content = if (path == START) """{"success":true,"data":$STARTED}""" else """{"success":true,"data":[$running]}""",
                    headers = headersOf(HttpHeaders.ContentType, "application/json"),
                )
            },
        ) { install(ContentNegotiation) { json(appJson) } }
    }

    @Test
    fun `a widget is each account's own, and the running timer comes back with its account`() {
        val widget = placeWidget()
        configure(widget, "reading")
        startTimer(widget, "reading", "r1")
        renderActivityTimers(context)
        assertTrue(isRunningShown(widget))
        assertEquals(1, timersInShade())

        signIn(carol)
        assertEquals("Activity timer", nameShown(widget))
        assertEquals(false, isRunningShown(widget))
        assertEquals(0, timersInShade())
        assertEquals(TimerTapStatus.None, performWidgetTap(context, widget, "reading").status)

        configure(widget, "yoga")
        renderActivityTimers(context)
        assertEquals("yoga", nameShown(widget))

        signIn(alice)
        assertTrue(isRunningShown(widget))
        assertEquals(1, timersInShade())
        assertEquals(listOf("r1"), ActivityTimerStore.records(context).map { it.id })

        signIn(carol)
        assertEquals("yoga", nameShown(widget))
    }

    @Test
    fun `signed out, or with a new token, the widget goes on as it was`() {
        val widget = placeWidget()
        configure(widget, "reading")
        startTimer(widget, "reading", "r1")
        renderActivityTimers(context)

        CredentialsManager.clearCredentials(context)
        renderActivityTimers(context)
        assertTrue(isRunningShown(widget))
        assertEquals(1, timersInShade())
        assertEquals(TimerTapStatus.Stopped, performWidgetTap(context, widget, "reading").status)

        shadowOf(context).clearBroadcastIntents()
        signIn(alice.copy(authToken = "newer-token"))
        assertEquals(0, timesDrawnAnew())
        assertEquals(listOf("r1"), ActivityTimerStore.records(context).map { it.id })
    }

    @Test
    fun `a timer never sent waits for its account and is then sent as that one's`() = runTest {
        startTimer(7, "reading", "r1")
        CredentialsManager.clearCredentials(context)

        signIn(carol)
        runActivityTimerSync(context, reconcile = true, server())
        assertEquals(emptyList<String>(), seen.filter { START in it })

        signIn(alice)
        runActivityTimerSync(context, reconcile = false, server())
        assertEquals(listOf("alice $START"), seen.filter { START in it })
        assertEquals("on-the-server", ActivityTimerStore.records(context).single().server_id)
    }

    @Test
    fun `a run the server has is neither cleared nor taken over under another account, and cleared under its own`() = runTest {
        val widget = placeWidget()
        configure(widget, "reading")
        startTimer(widget, "reading", "r1")
        runActivityTimerSync(context, reconcile = false, server())

        signIn(carol)
        configure(widget, "reading")
        runActivityTimerSync(context, reconcile = true, server(running = """{"id":"hers","activity_type":"reading","start_time":"2026-12-30T08:00:00Z"}"""))
        assertEquals(listOf("hers"), ActivityTimerStore.records(context).map { it.id })

        signIn(alice)
        assertEquals(listOf("r1"), ActivityTimerStore.records(context).map { it.id })
        runActivityTimerSync(context, reconcile = true, server())
        assertEquals(emptyList<TimerRecord>(), ActivityTimerStore.records(context))
        assertEquals("r1", ActivityTimerStore.read(context).lasts[widget]?.id)
    }

    @Test
    fun `what a sync learns after another account signed in goes to the account it was for`() = runTest {
        val widget = placeWidget()
        configure(widget, "reading")
        startTimer(widget, "reading", "r1")
        runActivityTimerSync(context, reconcile = true, server { path -> if (path == START) save(carol) })

        assertEquals(TimerStoreState(emptyList(), emptyMap(), emptyMap(), null), ActivityTimerStore.read(context))
        assertTrue(seen.toString(), seen.all { it.startsWith("alice ") })

        signIn(alice)
        val state = ActivityTimerStore.read(context)
        assertEquals("on-the-server", state.lasts[widget]?.server_id)
        assertNotNull(state.totals)
    }

    @Test
    fun `a sync sends the timers of the account it is for, also when another signs in before it gets to them`() = runTest {
        startTimer(7, "reading", "r1")
        signIn(carol)
        startTimer(7, "yoga", "r2")
        signIn(alice)

        runActivityTimerSync(context, reconcile = false, server { path -> if (path != START) save(carol) })

        assertEquals("on-the-server", ActivityTimerStore.recordsOf(context, alice.account).single().server_id)
        assertNull(ActivityTimerStore.records(context).single().server_id)
        assertEquals(listOf("alice $START"), seen.filter { START in it })
    }

    @Test
    fun `a sign-in that fails because the store cannot be read leaves the timers where they are`() {
        startTimer(7, "reading", "r1")
        loseMasterKey()
        assertThrows(GeneralSecurityException::class.java) { save(carol) }
        assertEquals(listOf("r1"), ActivityTimerStore.records(context).map { it.id })
        assertEquals(emptyList<TimerRecord>(), ActivityTimerStore.recordsOf(context, carol.account))
    }

    @Test
    fun `the sounds stop when another account signs in, and only then`() {
        val run = TimerSoundRun(run_id = "page", timer = TimerSpec(id = "t"), count_in_from_millis = t0, start_millis = t0, activity_id = "a1")
        assertTrue(TimerSoundService.play(context, run))
        CredentialsManager.clearCredentials(context)
        signIn(alice)
        assertEquals(run, TimerSoundService.active)

        signIn(carol)
        assertNull(TimerSoundService.active)
        assertNotNull(shadowOf(context).nextStoppedService)
    }

    @Test
    fun `what an older version stored is the account's that was signed in`() {
        prefs().edit().remove("account").commit()
        startTimer(7, "reading", "r1")
        CredentialsManager.clearCredentials(context)

        signIn(carol)
        assertEquals(emptyList<TimerRecord>(), ActivityTimerStore.records(context))
        signIn(alice)
        assertEquals(listOf("r1"), ActivityTimerStore.records(context).map { it.id })
    }

    @Test
    fun `the account signed in has the keys an older version reads, the others theirs behind their name`() {
        configure(7, "reading")
        startTimer(7, "reading", "r1")
        assertEquals(setOf("account", "config_7", "timers"), prefs().all.keys)

        signIn(carol)
        startTimer(8, "yoga", "r2")
        assertEquals(
            setOf("account", "timers", "https://aurboda.example/alice/config_7", "https://aurboda.example/alice/timers"),
            prefs().all.keys,
        )
    }

    @Test
    fun `timers wait to be sent until the server has them and their end`() {
        val sent = TimerRecord(id = "r", widget_id = 7, activity_type = "reading", start_millis = t0, server_id = "s")
        val unsent = sent.copy(server_id = null)
        assertTrue(unsent.waitsToBeSent)
        assertTrue(sent.copy(end_millis = t0 + 60_000).waitsToBeSent)
        assertEquals(
            emptyList<TimerRecord>(),
            listOf(sent, unsent.copy(refused = true), unsent.copy(discarded = true)).filter { it.waitsToBeSent },
        )
    }

    @Test
    fun `after a change of the server's address the timers and widgets can be taken over, or the timers deleted`() {
        val atHome = alice.copy(serverUrl = "http://192.168.1.5:8080")
        signIn(atHome)
        configure(7, "reading")
        configure(8, "reading")
        startTimer(7, "reading", "r1")
        startTimer(8, "reading", "r2")
        signIn(alice)
        configure(8, "yoga")
        startTimer(8, "yoga", "r3")
        assertEquals(listOf(atHome.account, atHome.account), ActivityTimerStore.waitingFor(context))

        ActivityTimerStore.takeOver(context, atHome.account)
        val state = ActivityTimerStore.read(context)
        assertEquals(setOf("r1", "r2", "r3"), state.records.map { it.id }.toSet())
        assertEquals(mapOf(7 to listOf("reading"), 8 to listOf("yoga")), state.configs.mapValues { it.value.activity_types })
        assertEquals(setOf("account", "config_7", "config_8", "timers"), prefs().all.keys)

        signIn(carol)
        ActivityTimerStore.removeTimersOf(context, alice.account)
        assertEquals(emptyList<Any>(), ActivityTimerStore.waitingFor(context))
        signIn(alice)
        assertEquals(setOf(7, 8), ActivityTimerStore.read(context).configs.keys)
    }

    @Test
    fun `deleting what waits leaves what is running on the server and what is still to be deleted there`() {
        listOf("unsent", "running", "discarded", "stopped", "unanswered").forEachIndexed { widget, id -> startTimer(widget, "reading", id) }
        for (id in listOf("running", "discarded", "stopped", "unanswered")) {
            val sent = ActivityTimerStore.find(context, id)!!.copy(create_attempted = true, server_id = "s-$id".takeIf { id != "unanswered" })
            ActivityTimerStore.applySyncStep(context, alice.account, TimerSyncStep.Saved(sent))
        }
        ActivityTimerStore.tap(context) { records, _ -> discardRunning(records, widgetId = 2) }
        ActivityTimerStore.tap(context) { records, _ -> stopRecordAt(records, "stopped", t0 + 60_000) }
        signIn(carol)
        assertEquals(List(3) { alice.account }, ActivityTimerStore.waitingFor(context))

        ActivityTimerStore.removeTimersOf(context, alice.account)

        assertEquals(emptyList<Any>(), ActivityTimerStore.waitingFor(context))
        assertEquals(
            listOf("running" to false, "discarded" to true, "stopped" to true, "unanswered" to true),
            ActivityTimerStore.recordsOf(context, alice.account).map { it.id to it.discarded },
        )
    }

    @Test
    fun `the timers change also when it is not known who was signed in last`() {
        startTimer(7, "reading", "r1")
        context.getSharedPreferences("AurbodaSecurePrefs", Context.MODE_PRIVATE).edit().clear().commit()
        shadowOf(context).clearBroadcastIntents()

        signIn(carol)

        assertEquals(emptyList<TimerRecord>(), ActivityTimerStore.records(context))
        assertEquals(listOf("r1"), ActivityTimerStore.recordsOf(context, alice.account).map { it.id })
        assertEquals(1, timesDrawnAnew())
    }

    @Test
    fun `removing a widget leaves another account's timer, which the next widget takes over`() = runTest {
        configure(7, "reading")
        startTimer(7, "reading", "r1")
        signIn(carol)
        ActivityTimerStore.clearWidget(context, 7)
        signIn(alice)
        assertTrue(ActivityTimerStore.records(context).single().isRunning)

        val placedSince = placeWidget()
        configure(placedSince, "reading")
        runActivityTimerSync(context, reconcile = true, server(running = STARTED))
        assertEquals(listOf("r1" to placedSince), ActivityTimerStore.records(context).map { it.id to it.widget_id })
        renderActivityTimers(context)
        assertTrue(isRunningShown(placedSince))
    }

    @Test
    fun `a sync puts the signed-in account's timers in place when the sign-in was cut short`() = runTest {
        startTimer(7, "reading", "r1")
        signIn(carol)
        startTimer(7, "yoga", "r2")
        ActivityTimerStore.showAccount(context, alice.account)

        runActivityTimerSync(context, reconcile = false, server())
        assertEquals(listOf("r2"), ActivityTimerStore.records(context).map { it.id })
        assertEquals(listOf("carol $START"), seen.filter { START in it })
    }
}
