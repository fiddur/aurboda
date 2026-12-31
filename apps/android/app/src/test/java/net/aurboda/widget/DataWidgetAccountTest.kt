package net.aurboda.widget

import android.app.Application
import android.appwidget.AppWidgetManager
import android.appwidget.AppWidgetProvider
import android.content.Context
import android.view.View
import android.widget.TextView
import androidx.core.view.isVisible
import androidx.test.core.app.ApplicationProvider
import androidx.work.Configuration
import androidx.work.CoroutineWorker
import androidx.work.WorkManager
import androidx.work.WorkerFactory
import androidx.work.WorkerParameters
import androidx.work.testing.SynchronousExecutor
import androidx.work.testing.TestListenableWorkerBuilder
import androidx.work.testing.WorkManagerTestInitHelper
import io.ktor.client.HttpClient
import io.ktor.client.engine.mock.MockEngine
import io.ktor.client.engine.mock.respond
import io.ktor.client.plugins.contentnegotiation.ContentNegotiation
import io.ktor.http.HttpHeaders
import io.ktor.http.headersOf
import io.ktor.serialization.kotlinx.json.json
import kotlinx.coroutines.awaitCancellation
import kotlinx.coroutines.test.runTest
import net.aurboda.AccountName
import net.aurboda.CredentialsManager
import net.aurboda.R
import net.aurboda.alice
import net.aurboda.api.models.SparklineCardConfig
import net.aurboda.appJson
import net.aurboda.carol
import net.aurboda.forgetRefusedToken
import net.aurboda.installFakeAndroidKeyStore
import net.aurboda.loseMasterKey
import org.junit.Assert.assertEquals
import org.junit.Assert.assertNull
import org.junit.Assert.assertTrue
import org.junit.Before
import org.junit.Test
import org.junit.runner.RunWith
import org.robolectric.RobolectricTestRunner
import org.robolectric.Shadows.shadowOf
import org.robolectric.annotation.Config
import java.time.Instant

private const val JULY = "https://aurboda.example/u/bob/july"
private const val MAY = "https://aurboda.example/u/bob/may"

private const val GOALS = """{"success":true,"goals":[{"id":"g","title":"Steps","current":4200}]}"""

private const val SLEEP =
    """{"success":true,"data":{"activity_id":"a","start_time":"2026-12-29T22:00:00Z","end_time":"2026-12-30T06:00:00Z",
       "stages":[],"time_in_bed_min":480,"sleep_score":82}}"""

private const val STEPS =
    """{"success":true,"buckets":[{"start":"2026-12-30T00:00:00Z","end":"2026-12-31T00:00:00Z","metrics":{"steps":
       {"avg":1,"count":1,"first_time":"2026-12-30T08:00:00Z","last_time":"2026-12-30T08:00:00Z","max":1,"min":1,"sum":4200}}}]}"""

/** The widgets that show an account's data, which is all but the timers ([TimerAccountTest]). */
@RunWith(RobolectricTestRunner::class)
@Config(sdk = [34], application = android.app.Application::class)
class DataWidgetAccountTest {
    private val context: Application = ApplicationProvider.getApplicationContext()
    private val widgets = AppWidgetManager.getInstance(context)
    private val everyDataWidget =
        setOf(
            HrZoneWidgetProvider::class.java,
            ChallengeWidgetProvider::class.java,
            MetricWidgetProvider::class.java,
            LastSleepWidgetProvider::class.java,
        )

    /** A WorkManager that never runs anything: each test draws the widgets itself, with [server] as its server. */
    @Before
    fun setUp() {
        installFakeAndroidKeyStore()
        WorkManagerTestInitHelper.initializeTestWorkManager(context, Configuration.Builder().setExecutor {}.setTaskExecutor {}.build())
        signIn(alice)
    }

    private fun signIn(who: CredentialsManager.Credentials) = CredentialsManager.saveCredentials(context, who.serverUrl, who.username, who.authToken)

    private fun signOut() = CredentialsManager.clearCredentials(context)

    private inline fun <reified P : AppWidgetProvider> place(layout: Int): Int = shadowOf(widgets).createWidget(P::class.java, layout)

    private fun placeMetric() = place<MetricWidgetProvider>(R.layout.widget_metric)

    private fun placeChallenge() = place<ChallengeWidgetProvider>(R.layout.widget_challenge)

    private fun placeLastSleep() = place<LastSleepWidgetProvider>(R.layout.widget_last_sleep)

    /** The text in a widget's [view], null when that is hidden, itself or by what it is in. */
    private fun shown(widgetId: Int, view: Int): String? {
        val text = shadowOf(widgets).getViewFor(widgetId).findViewById<TextView>(view)
        val isShown = generateSequence(text as View) { it.parent as? View }.all { it.isVisible }
        return if (isShown) text.text.toString() else null
    }

    private fun challengeOf(url: String, name: String) =
        """{"participations":[{"challenge_url":"$url","created_at":"2026-12-01T00:00:00Z","start_ts":"2026-12-01T00:00:00Z",
           "end_ts":"${Instant.now().plusSeconds(86_400)}","host_identity":"https://aurboda.example/u/bob","id":"p","name":"$name",
           "spec":{"aggregation":"sum","pattern":"steps","source_type":"metric","unit":"steps"},"status":"active","timezone":"UTC"}],
           "success":true}"""

    /** Knows one [challenge]; [during] runs while it works on a request. */
    private fun server(challenge: String = challengeOf(JULY, "July steps"), during: (path: String) -> Unit = {}): HttpClient =
        HttpClient(
            MockEngine { request ->
                val path = request.url.encodedPath.removePrefix("/api")
                during(path)
                val body =
                    when (path) {
                        "/goals/progress/widget" -> GOALS
                        "/latest-sleep" -> SLEEP
                        "/metrics/bucketed" -> STEPS
                        "/challenges" -> """{"success":true,"challenges":[]}"""
                        "/challenges/participations/mine" -> challenge
                        else -> """{"success":true}"""
                    }
                respond(content = body, headers = headersOf(HttpHeaders.ContentType, "application/json"))
            },
        ) { install(ContentNegotiation) { json(appJson) } }

    private suspend fun drawMetric(widgetId: Int, server: HttpClient = server()) =
        renderMetricWidget(context, widgets, widgetId, server, CredentialsManager.getCredentials(context), emptyList())

    private suspend fun drawChallenge(widgetId: Int, server: HttpClient = server()) {
        val credentials = CredentialsManager.getCredentials(context)
        renderChallengeWidget(context, widgets, widgetId, server, credentials, credentials?.let { fetchChallengeWidgetLists(server, it) })
    }

    private suspend fun drawLastSleep(server: HttpClient = server()) =
        TestListenableWorkerBuilder.from(context, LastSleepWidgetWorker::class.java).build().refresh { server }

    private fun goalsShown(server: HttpClient = server()): Int = GoalsRemoteViewsFactory(context) { server }.apply { onDataSetChanged() }.count

    private fun chooseMetric(widgetId: Int, metric: String) = saveMetricWidgetConfig(context, widgetId, SparklineCardConfig(metric = metric))

    private fun chosenMetric(widgetId: Int): String? = loadMetricWidgetConfig(context, widgetId)?.metric

    private fun chooseChallenge(widgetId: Int, url: String, name: String) =
        saveChallengeWidgetConfig(context, widgetId, ChallengeWidgetConfig(url, name))

    private fun chosenChallenge(widgetId: Int): String? = loadChallengeWidgetConfig(context, widgetId)?.let { "${it.name} ${it.url}" }

    private val serverThatNeverAnswers =
        object : WorkerFactory() {
            override fun createWorker(appContext: Context, workerClassName: String, workerParameters: WorkerParameters) =
                object : CoroutineWorker(appContext, workerParameters) {
                    override suspend fun doWork(): Result = awaitCancellation()
                }
        }

    /** The widgets told to load again by what [change] does. */
    private fun refreshedBy(change: () -> Unit): Set<Class<*>> {
        shadowOf(context).clearBroadcastIntents()
        change()
        return shadowOf(context).broadcastIntents.map { Class.forName(it.component!!.className) }.toSet()
    }

    @Test
    fun `a sign-out has every widget load again, and nothing of the account is left on them`() = runTest {
        val (metric, challenge, sleep) = Triple(placeMetric(), placeChallenge(), placeLastSleep())
        chooseMetric(metric, "steps")
        chooseChallenge(challenge, JULY, "July steps")
        suspend fun draw() {
            drawMetric(metric)
            drawChallenge(challenge)
            drawLastSleep()
        }
        draw()
        assertEquals(listOf("4,200", null), listOf(R.id.metric_value, R.id.metric_status).map { shown(metric, it) })
        assertEquals(listOf("No members yet", null), listOf(R.id.leaderboard_empty, R.id.challenge_status).map { shown(challenge, it) })
        assertEquals(listOf("82", null), listOf(R.id.sleep_score, R.id.sleep_status).map { shown(sleep, it) })
        assertEquals(1, goalsShown())

        assertEquals(everyDataWidget, refreshedBy { signOut() })
        draw()
        assertEquals(listOf(null, "Sign in to Aurboda to see this metric"), listOf(R.id.metric_value, R.id.metric_status).map { shown(metric, it) })
        assertEquals(
            listOf(null, "Sign in to Aurboda to see standings"),
            listOf(R.id.leaderboard_empty, R.id.challenge_status).map { shown(challenge, it) },
        )
        assertEquals(listOf(null, "Sign in to Aurboda to see your sleep"), listOf(R.id.sleep_score, R.id.sleep_status).map { shown(sleep, it) })
        assertEquals(0, goalsShown())
    }

    @Test
    fun `a sign-in and a refused token have every widget load again, a new token does not`() {
        assertEquals(everyDataWidget, refreshedBy { forgetRefusedToken(context, alice.authToken) })
        assertEquals(everyDataWidget, refreshedBy { signIn(alice) })
        assertEquals(emptySet<Class<*>>(), refreshedBy { signIn(alice.copy(authToken = "newer-token")) })
        assertTrue(refreshedBy { signIn(carol) }.containsAll(everyDataWidget))
    }

    @Test
    fun `a change of account cuts a load under way short, a sync waits for it`() {
        WorkManagerTestInitHelper.initializeTestWorkManager(
            context,
            Configuration.Builder().setExecutor(SynchronousExecutor()).setTaskExecutor(SynchronousExecutor()).setWorkerFactory(serverThatNeverAnswers).build(),
        )
        val loads =
            mapOf(
                "metric_widget_refresh" to MetricWidgetProvider(),
                "challenge_widget_refresh" to ChallengeWidgetProvider(),
                "last_sleep_widget_refresh" to LastSleepWidgetProvider(),
            )
        fun deliver(ask: () -> Unit) {
            shadowOf(context).clearBroadcastIntents()
            ask()
            for (provider in loads.values) {
                shadowOf(context).broadcastIntents.filter { it.component!!.className == provider.javaClass.name }.forEach { provider.onReceive(context, it) }
            }
        }
        fun waiting() = loads.keys.map { name -> WorkManager.getInstance(context).getWorkInfosForUniqueWork(name).get().count { !it.state.isFinished } }

        fun afterASync() = deliver { refreshDataWidgets(context) }
        for (change in listOf(::signOut, { signIn(carol) })) {
            repeat(2) { afterASync() }
            assertTrue(waiting().all { it >= 2 })
            deliver { change() }
            assertEquals(listOf(1, 1, 1), waiting())
        }
    }

    @Test
    fun `each account has its own choice for a widget, and finds it again`() = runTest {
        val (metric, challenge) = placeMetric() to placeChallenge()
        chooseMetric(metric, "steps")
        chooseChallenge(challenge, JULY, "July steps")

        signOut()
        assertEquals("steps", chosenMetric(metric))
        signIn(carol)
        drawMetric(metric)
        drawChallenge(challenge)
        assertEquals(listOf("Metric", "Tap to pick a metric"), listOf(R.id.metric_title, R.id.metric_status).map { shown(metric, it) })
        assertEquals(listOf("Challenge", "Tap to choose a challenge"), listOf(R.id.challenge_title, R.id.challenge_status).map { shown(challenge, it) })
        assertEquals(emptySet<String>(), challengeWidgetUrls(context))
        chooseMetric(metric, "weight")
        chooseChallenge(challenge, MAY, "May steps")

        signIn(alice)
        assertEquals(listOf("steps", "July steps $JULY"), listOf(chosenMetric(metric), chosenChallenge(challenge)))
        signIn(carol)
        assertEquals(listOf("weight", "May steps $MAY"), listOf(chosenMetric(metric), chosenChallenge(challenge)))
    }

    @Test
    fun `values and errors that arrive after a change of account are not shown`() = runTest {
        val (metric, challenge, sleep) = Triple(placeMetric(), placeChallenge(), placeLastSleep())
        chooseMetric(metric, "steps")
        chooseChallenge(challenge, JULY, "July steps")

        drawMetric(metric, server { signIn(carol) })
        assertEquals("Loading…", shown(metric, R.id.metric_status))
        signIn(alice)
        drawChallenge(challenge, server { path -> if (path.endsWith("/standings")) signIn(carol) })
        assertEquals("Loading…", shown(challenge, R.id.challenge_status))
        signIn(alice)
        drawChallenge(challenge, server("no JSON") { signOut() })
        assertEquals("Loading…", shown(challenge, R.id.challenge_status))
        signIn(alice)
        drawChallenge(challenge, server("no JSON"))
        assertEquals("Couldn't load challenges", shown(challenge, R.id.challenge_status))
        signIn(alice)
        drawLastSleep(server { signIn(carol) })
        assertEquals("Loading…", shown(sleep, R.id.sleep_status))
        signIn(alice)
        assertEquals(0, goalsShown(server { signIn(carol) }))
    }

    @Test
    fun `a challenge widget that moves on, or learns a new name, while another account signs in changes neither one's choice`() = runTest {
        val widget = placeChallenge()
        chooseChallenge(widget, JULY, "July steps")
        val changes =
            listOf(
                challengeOf("https://aurboda.example/u/bob/august", "August steps") to MAY,
                challengeOf(JULY, "Steps in July") to JULY,
            )

        for ((answer, chosenByCarol) in changes) {
            signIn(carol)
            chooseChallenge(widget, chosenByCarol, "Carol's")
            signIn(alice)
            drawChallenge(widget, server(answer) { signIn(carol) })
            assertEquals("Carol's $chosenByCarol", chosenChallenge(widget))
            signIn(alice)
            assertEquals("July steps $JULY", chosenChallenge(widget))
            drawChallenge(widget, server(answer))
            assertTrue(chosenChallenge(widget) != "July steps $JULY")
            chooseChallenge(widget, JULY, "July steps")
        }
    }

    @Test
    fun `when the store cannot be read any more a load ends without showing anything`() = runTest {
        val sleep = placeLastSleep()
        drawLastSleep(server { loseMasterKey() })
        assertEquals("Loading…", shown(sleep, R.id.sleep_status))
    }

    @Test
    fun `what was chosen in an older version is the account's that was signed in`() {
        chooseMetric(7, "steps")
        chooseChallenge(7, JULY, "July steps")
        for (prefs in listOf(metricWidgetPrefs(context), challengeWidgetPrefs(context))) prefs.edit().remove("account").commit()
        signOut()

        signIn(carol)
        assertNull(chosenMetric(7))
        assertNull(chosenChallenge(7))
        assertEquals(setOf("account", "https://aurboda.example/alice/config_7"), metricWidgetPrefs(context).all.keys)
        signIn(alice)
        assertEquals("steps", chosenMetric(7))
        assertEquals(setOf("account", "url_7", "name_7"), challengeWidgetPrefs(context).all.keys)
    }

    @Test
    fun `the timers' sync puts the signed-in account's choices in place when the sign-in was cut short`() = runTest {
        chooseMetric(7, "steps")
        showWidgetsOf(context, carol.account)
        assertNull(chosenMetric(7))
        runActivityTimerSync(context, reconcile = false, { server() })
        assertEquals("steps", chosenMetric(7))
    }

    @Test
    fun `after a change of the server's address the choices can be taken over, but for a widget set up again`() {
        val atHome = alice.copy(serverUrl = "http://192.168.1.5:8080")
        signIn(atHome)
        for (widget in listOf(7, 8)) {
            chooseMetric(widget, "steps")
            chooseChallenge(widget, JULY, "July steps")
        }
        signIn(alice)
        chooseMetric(8, "weight")
        chooseChallenge(8, MAY, "May steps")

        takeOverWidgetsOf(context, atHome.account)
        assertEquals(listOf("steps", "weight"), listOf(7, 8).map(::chosenMetric))
        assertEquals(listOf("July steps $JULY", "May steps $MAY"), listOf(7, 8).map(::chosenChallenge))
        assertEquals(setOf("account", "config_7", "config_8"), metricWidgetPrefs(context).all.keys)
    }

    @Test
    fun `another account's settings can be brought to the widgets on the home screen that have none now`() {
        val atHome = alice.copy(serverUrl = "http://192.168.1.5:8080")
        val (metric, challenge) = placeMetric() to placeChallenge()
        val timer = place<ActivityTimerWidgetProvider>(R.layout.widget_activity_timer)
        val choices =
            listOf<() -> Unit>(
                { chooseMetric(metric, "steps") },
                { chooseChallenge(challenge, JULY, "July steps") },
                { ActivityTimerStore.saveConfig(context, TimerWidgetConfig(widget_id = timer, activity_types = listOf("reading"))) },
            )
        for (choose in choices) {
            signIn(atHome)
            assertEquals(emptySet<AccountName>(), accountsWithWidgetSettings(context))
            choose()
            signIn(alice)
            assertEquals(setOf(atHome.account), accountsWithWidgetSettings(context))
            choose()
            assertEquals(emptySet<AccountName>(), accountsWithWidgetSettings(context))
        }

        signIn(atHome)
        chooseMetric(metric + 100, "steps")
        signIn(alice)
        assertEquals(emptySet<AccountName>(), accountsWithWidgetSettings(context))
    }
}
