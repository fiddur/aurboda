package net.aurboda.widget

import android.app.Application
import android.appwidget.AppWidgetManager
import android.appwidget.AppWidgetProvider
import android.appwidget.AppWidgetProviderInfo
import android.content.ComponentName
import android.content.Context
import android.os.Bundle
import android.view.View
import android.view.ViewGroup
import android.widget.FrameLayout
import android.widget.TextView
import androidx.core.view.isVisible
import androidx.test.core.app.ApplicationProvider
import androidx.work.Configuration
import androidx.work.CoroutineWorker
import androidx.work.NetworkType
import androidx.work.WorkInfo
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
import io.ktor.http.HttpStatusCode
import io.ktor.http.headersOf
import io.ktor.serialization.kotlinx.json.json
import kotlinx.coroutines.awaitCancellation
import kotlinx.coroutines.test.runTest
import net.aurboda.CredentialsManager
import net.aurboda.R
import net.aurboda.alice
import net.aurboda.api.models.SparklineCardConfig
import net.aurboda.appJson
import net.aurboda.carol
import net.aurboda.installFakeAndroidKeyStore
import org.junit.Assert.assertEquals
import org.junit.Assert.assertNull
import org.junit.Assert.assertTrue
import org.junit.Before
import org.junit.Test
import org.junit.runner.RunWith
import org.robolectric.RobolectricTestRunner
import org.robolectric.Shadows.shadowOf
import org.robolectric.annotation.Config
import java.io.File
import java.io.IOException
import java.time.Instant
import java.time.LocalDate
import java.time.ZoneId
import java.time.format.DateTimeFormatter
import java.time.temporal.ChronoUnit

private const val JULY = "https://aurboda.example/u/bob/july"
private const val MAY = "https://aurboda.example/u/bob/may"
private const val ELSEWHERE = "https://other.example/u/bob/july"
private const val HOUR = 3_600_000L

private val TIME = Regex("""\d\d:\d\d""")

/** What the data widgets show, and when they ask again, after a load that failed. */
@RunWith(RobolectricTestRunner::class)
@Config(sdk = [34], application = Application::class)
class WidgetKeepTest {
    private val context: Application = ApplicationProvider.getApplicationContext()
    private val widgets = AppWidgetManager.getInstance(context)
    private val zone = ZoneId.systemDefault()
    private val today = LocalDate.now(zone)

    private val goals = """{"success":true,"goals":[{"id":"g","title":"Steps","current":4200,"streak_days":3,"streak_state":"locked"},
        {"id":"h","title":"Sleep","current":7}]}"""
    private var steps = 4200
    private var sleepEnd: Instant = today.atStartOfDay(zone).toInstant()
    private var challengeUrl = JULY
    private var challengeEnd: Instant = Instant.now().plus(10, ChronoUnit.DAYS).minusSeconds(60)
    private var isJoined = true
    private var goalsWidget = 0

    /** How the server fails, by path; null for the answer as it should be. */
    private var failing: (path: String) -> HttpStatusCode? = { null }
    private var unreachable: (host: String, path: String) -> Boolean = { _, _ -> false }
    private var during: () -> Unit = {}

    /** Placing a widget asks for a load of it, which would go to a real server: each test draws the widgets itself. */
    private val noLoads =
        object : WorkerFactory() {
            override fun createWorker(appContext: Context, workerClassName: String, workerParameters: WorkerParameters) =
                object : CoroutineWorker(appContext, workerParameters) {
                    override suspend fun doWork(): Result = awaitCancellation()
                }
        }

    @Before
    fun setUp() {
        installFakeAndroidKeyStore()
        WorkManagerTestInitHelper.initializeTestWorkManager(
            context,
            Configuration.Builder().setExecutor(SynchronousExecutor()).setTaskExecutor(SynchronousExecutor()).setWorkerFactory(noLoads).build(),
        )
        signIn(alice)
        goalsWidget = place<HrZoneWidgetProvider>(R.layout.widget_hr_zones)
    }

    private fun signIn(who: CredentialsManager.Credentials) = CredentialsManager.saveCredentials(context, who.serverUrl, who.username, who.authToken)

    private fun signOut() = CredentialsManager.clearCredentials(context)

    private fun answers(): Map<String, String> {
        val spec = """"spec":{"aggregation":"sum","bucket_size":"auto","pattern":"steps","source_type":"metric","unit":"steps"}"""
        val window = """"start_ts":"${Instant.now().minus(20, ChronoUnit.DAYS)}","end_ts":"$challengeEnd","timezone":"UTC""""
        val joined =
            """{"challenge_url":"$challengeUrl","created_at":"2026-12-01T00:00:00Z","host_identity":"https://aurboda.example/u/bob","id":"p",
               "name":"July steps",$spec,"status":"active",$window}"""
        val standing =
            """{"buckets":[],"display_name":"alice","identity_base_url":"https://aurboda.example/u/alice","last_updated":null,
               "stale":false,"status":"active","total":$steps}"""
        val standings = """{"success":true,"members":[$standing]}"""
        return mapOf(
            "/goals/progress/widget" to goals,
            "/latest-sleep" to
                """{"success":true,"data":{"activity_id":"a","start_time":"${sleepEnd.minusSeconds(28_800)}","end_time":"$sleepEnd",
                   "stages":[],"time_in_bed_min":480,"total_sleep_min":444,"sleep_score":82}}""",
            "/metrics/bucketed" to
                """{"success":true,"buckets":[{"start":"2026-12-30T00:00:00Z","end":"2026-12-31T00:00:00Z","metrics":{"steps":
                   {"avg":1,"count":1,"first_time":"2026-12-30T08:00:00Z","last_time":"2026-12-30T08:00:00Z","max":1,"min":1,"sum":$steps}}}]}""",
            "/period-summary" to
                """{"success":true,"metrics":[{"metric":"steps","avg":7000,"count":30,"min":1,"max":9000,"stddev":1,"completeness_percent":100,"unit":"steps",
                   "change_from_previous_period_percent":5.2}]}""",
            "/challenges" to """{"success":true,"challenges":[]}""",
            "/challenges/participations/mine" to """{"success":true,"participations":[${if (isJoined) joined else ""}]}""",
            "/challenges/discover" to
                """{"success":true,"peers_unreachable":0,"challenges":[{$window,"host_actor_uri":"https://peer.example/users/bo","host_display_name":"Bo",
                   "host_handle":null,"host_identity":"https://peer.example/u/bo","name":"October steps","share_url":"https://peer.example/u/bo/oct",
                   $spec,"status":"ongoing"}]}""",
            "/public/bob/july/standings" to standings,
            "/public/bob/may/standings" to standings,
            "/.well-known/aurboda" to """{"api_base":"https://other.example/api","federation":true,"product":"aurboda","version":"1"}""",
            "/status" to """{"success":true}""",
        )
    }

    private fun server(): HttpClient =
        HttpClient(
            MockEngine { request ->
                val path = request.url.encodedPath.removePrefix("/api")
                during()
                if (unreachable(request.url.host, path)) throw IOException("No route to host")
                val status = failing(path) ?: HttpStatusCode.OK
                val body = if (status == HttpStatusCode.OK) answers().getValue(path) else "<html>"
                respond(content = body, status = status, headers = headersOf(HttpHeaders.ContentType, "application/json"))
            },
        ) { install(ContentNegotiation) { json(appJson) } }

    private fun works() {
        failing = { null }
        unreachable = { _, _ -> false }
    }

    private fun answersWith(status: HttpStatusCode) {
        works()
        failing = { status }
    }

    private fun isAway() {
        works()
        unreachable = { _, _ -> true }
    }

    private val waysToFail = listOf(::isAway, { answersWith(HttpStatusCode.InternalServerError) })

    private inline fun <reified P : AppWidgetProvider> place(layout: Int): Int = shadowOf(widgets).createWidget(P::class.java, layout)

    private fun placeMetric(metric: String = "steps") =
        place<MetricWidgetProvider>(R.layout.widget_metric).also { chooseMetric(it, metric) }

    private fun chooseMetric(id: Int, metric: String) = saveMetricWidgetConfig(context, id, SparklineCardConfig(metric = metric))

    private fun placeChallenge(url: String = challengeUrl) =
        place<ChallengeWidgetProvider>(R.layout.widget_challenge).also { chooseChallenge(it, url) }

    private fun chooseChallenge(id: Int, url: String) {
        challengeUrl = url
        saveChallengeWidgetConfig(context, id, ChallengeWidgetConfig(url, "July steps"))
    }

    /** The launcher's id is no widget of the app any more. */
    private fun remove(id: Int) =
        shadowOf(widgets).addBoundWidget(id, AppWidgetProviderInfo().apply { provider = ComponentName("gone", "gone") })

    private fun placeSleep() = place<LastSleepWidgetProvider>(R.layout.widget_last_sleep)

    private suspend fun drawMetric(id: Int) =
        renderMetricWidget(context, widgets, id, server(), CredentialsManager.getCredentials(context), emptyList())

    private suspend fun drawChallenge(id: Int) {
        val credentials = CredentialsManager.getCredentials(context)
        renderChallengeWidget(context, widgets, id, server(), credentials, credentials?.let { fetchChallengeWidgetLists(server(), it) })
    }

    private suspend fun drawSleep() {
        TestListenableWorkerBuilder.from(context, LastSleepWidgetWorker::class.java).build().refresh { server() }
    }

    /** The texts of each row of the goals list: the streak hint is the second of a goal's. */
    private fun goalRows(): List<List<String>> {
        val factory = GoalsRemoteViewsFactory(context) { server() }.apply { onDataSetChanged() }
        assertEquals(2, factory.viewTypeCount)
        return (0 until factory.count).map { row -> textsIn(factory.getViewAt(row).apply(context, FrameLayout(context))) }
    }

    private fun textsIn(view: View): List<String> =
        when (view) {
            is TextView -> listOf(view.text.toString())
            is ViewGroup -> (0 until view.childCount).flatMap { textsIn(view.getChildAt(it)) }
            else -> emptyList()
        }

    private fun shown(widgetId: Int, view: Int): String? {
        val text = shadowOf(widgets).getViewFor(widgetId).findViewById<TextView>(view)
        val isShown = generateSequence(text as View) { it.parent as? View }.all { it.isVisible }
        return if (isShown) text.text.toString() else null
    }

    private fun shown(widgetId: Int, vararg views: Int): List<String?> = views.map { shown(widgetId, it)?.replace(TIME, "hh:mm") }

    /** As if what is kept as [name] had been loaded [millis] earlier. */
    private fun age(name: String, millis: Long) {
        val file = File(context.noBackupFilesDir, "widget_data/$name.json")
        val aged = file.readText().replace(Regex(""""fetched_at": (\d+)""")) { """"fetched_at": ${it.groupValues[1].toLong() - millis}""" }
        file.writeText(aged)
    }

    private fun keptFiles(): Set<String> = File(context.noBackupFilesDir, "widget_data").list().orEmpty().toSet()

    @Test
    fun `a metric widget shows its last values, marked, until a load succeeds`() = runTest {
        val widget = placeMetric()
        val views = intArrayOf(R.id.metric_value, R.id.metric_change, R.id.metric_subtitle, R.id.metric_status)
        for (fail in waysToFail) {
            fail()
            signOut()
            signIn(alice)
            drawMetric(widget)
            assertEquals(listOf(null, null, null, "Couldn't load data"), shown(widget, *views))

            works()
            drawMetric(widget)
            assertEquals(listOf("4,200", "↑ 5.2%", "30-day avg 7,000", null), shown(widget, *views))
            fail()
            repeat(2) { drawMetric(widget) }
            assertEquals(listOf("4,200", "↑ 5.2%", "Updated hh:mm", null), shown(widget, *views))
            works()
            drawMetric(widget)
            assertEquals(listOf("4,200", "↑ 5.2%", "30-day avg 7,000", null), shown(widget, *views))
        }
    }

    @Test
    fun `that a metric has no data is kept as well`() = runTest {
        val widget = placeMetric()
        chooseMetric(widget, "calories_total")
        drawMetric(widget)
        assertEquals(listOf(null, "No data in the last 30 days"), shown(widget, R.id.metric_change, R.id.metric_status))
        isAway()
        drawMetric(widget)
        assertEquals(listOf("hh:mm", "No data in the last 30 days"), shown(widget, R.id.metric_change, R.id.metric_status))
    }

    @Test
    fun `a metric widget of one cell's height has the mark in the corner`() = runTest {
        val widget = placeMetric()
        widgets.updateAppWidgetOptions(widget, Bundle().apply { putInt(AppWidgetManager.OPTION_APPWIDGET_MIN_HEIGHT, 50) })
        drawMetric(widget)
        assertEquals(listOf("4,200", "↑ 5.2%", null), shown(widget, R.id.metric_value, R.id.metric_change, R.id.metric_subtitle))
        isAway()
        drawMetric(widget)
        assertEquals(listOf("4,200", "hh:mm", null), shown(widget, R.id.metric_value, R.id.metric_change, R.id.metric_subtitle))
    }

    @Test
    fun `half an answer of a metric is shown, but not kept in the place of a whole one`() = runTest {
        val widget = placeMetric()
        drawMetric(widget)
        steps = 5000
        failing = { path -> if (path == "/period-summary") HttpStatusCode.InternalServerError else null }
        drawMetric(widget)
        assertEquals(listOf("5,000", null, null), shown(widget, R.id.metric_value, R.id.metric_change, R.id.metric_subtitle))
        isAway()
        drawMetric(widget)
        assertEquals(listOf("4,200", "↑ 5.2%", "Updated hh:mm"), shown(widget, R.id.metric_value, R.id.metric_change, R.id.metric_subtitle))
    }

    @Test
    fun `a metric widget set to something else does not show the old values`() = runTest {
        val widget = placeMetric()
        drawMetric(widget)
        isAway()
        chooseMetric(widget, "weight")
        drawMetric(widget)
        assertEquals("Couldn't load data", shown(widget, R.id.metric_status))
        saveMetricWidgetConfig(context, widget, SparklineCardConfig(metric = "steps", lookbackDays = 7))
        drawMetric(widget)
        assertEquals("Couldn't load data", shown(widget, R.id.metric_status))
    }

    @Test
    fun `a challenge widget shows its last standings, marked, until a load succeeds`() = runTest {
        val widget = placeChallenge()
        fun shownNow() = shown(widget, R.id.challenge_meta, R.id.challenge_status) + textsIn(leaderboard(widget)).last()
        for (fail in waysToFail) {
            fail()
            signOut()
            signIn(alice)
            drawChallenge(widget)
            assertEquals("Couldn't load challenges", shown(widget, R.id.challenge_status))

            works()
            drawChallenge(widget)
            assertEquals(listOf("steps · 10 days left", null, "4,200"), shownNow())
            fail()
            repeat(2) { drawChallenge(widget) }
            assertEquals(listOf("updated hh:mm · steps · 10 days left", null, "4,200"), shownNow())
            works()
            failing = { path -> if (path.endsWith("/standings")) HttpStatusCode.InternalServerError else null }
            drawChallenge(widget)
            assertEquals(listOf("updated hh:mm · steps · 10 days left", null, "4,200"), shownNow())
            works()
            drawChallenge(widget)
            assertEquals(listOf("steps · 10 days left", null, "4,200"), shownNow())
        }
    }

    private fun leaderboard(widgetId: Int): View = shadowOf(widgets).getViewFor(widgetId).findViewById(R.id.leaderboard)

    @Test
    fun `a challenge widget set to another challenge does not show the old one's standings`() = runTest {
        val widget = placeChallenge()
        drawChallenge(widget)
        chooseChallenge(widget, MAY)
        failing = { path -> if (path.endsWith("/standings")) HttpStatusCode.InternalServerError else null }
        drawChallenge(widget)
        assertEquals("Couldn't load standings", shown(widget, R.id.challenge_status))
        isAway()
        drawChallenge(widget)
        assertEquals("Couldn't load challenges", shown(widget, R.id.challenge_status))
    }

    @Test
    fun `standings from before a challenge's end have no winner, those from after it do`() = runTest {
        challengeEnd = Instant.now().minusSeconds(1800)
        val widget = placeChallenge()
        // Wide enough for the ranks.
        widgets.updateAppWidgetOptions(widget, Bundle().apply { putInt(AppWidgetManager.OPTION_APPWIDGET_MIN_WIDTH, 250) })
        drawChallenge(widget)
        assertEquals(listOf("steps · ended", "You won!"), shown(widget, R.id.challenge_meta, R.id.result_headline))
        isAway()
        drawChallenge(widget)
        assertEquals(listOf("updated hh:mm · steps · ended", "You won!"), shown(widget, R.id.challenge_meta, R.id.result_headline))
        assertEquals("🏆", textsIn(leaderboard(widget)).first())

        age("challenge_$widget", HOUR)
        drawChallenge(widget)
        assertNull(shown(widget, R.id.result_headline))
        assertTrue(shown(widget, R.id.challenge_meta)!!.endsWith("steps · ended"))
        assertEquals("1", textsIn(leaderboard(widget)).first())
    }

    @Test
    fun `a suggested challenge is kept too, while it can be joined`() = runTest {
        isJoined = false
        val widget = placeChallenge()
        drawChallenge(widget)
        assertEquals(listOf("Join a challenge?", "steps · 10 days left"), shown(widget, R.id.challenge_title, R.id.challenge_meta))
        isAway()
        drawChallenge(widget)
        assertEquals(listOf("Join a challenge?", "updated hh:mm · steps · 10 days left"), shown(widget, R.id.challenge_title, R.id.challenge_meta))
        works()
        failing = { path -> if (path == "/challenges/discover") HttpStatusCode.InternalServerError else null }
        drawChallenge(widget)
        assertEquals(listOf("Join a challenge?", "updated hh:mm · steps · 10 days left"), shown(widget, R.id.challenge_title, R.id.challenge_meta))

        works()
        challengeEnd = Instant.now().minusSeconds(60)
        drawChallenge(widget)
        isAway()
        drawChallenge(widget)
        assertEquals("Couldn't load challenges", shown(widget, R.id.challenge_status))
    }

    @Test
    fun `the night is shown again, marked, until a load succeeds`() = runTest {
        val widget = placeSleep()
        val views = intArrayOf(R.id.sleep_title, R.id.sleep_score, R.id.sleep_duration_unit, R.id.sleep_status)
        for (fail in waysToFail) {
            fail()
            signOut()
            signIn(alice)
            drawSleep()
            assertEquals(listOf("Last night", null, null, "Couldn't load your sleep"), shown(widget, *views))

            works()
            drawSleep()
            assertEquals(listOf("Last night", "82", "asleep", null), shown(widget, *views))
            fail()
            repeat(2) { drawSleep() }
            assertEquals(listOf("Last night", "82", "asleep · updated hh:mm", null), shown(widget, *views))
            works()
            drawSleep()
            assertEquals(listOf("Last night", "82", "asleep", null), shown(widget, *views))
        }
    }

    @Test
    fun `an earlier night is named by its day, and not shown once the server would leave it out`() = runTest {
        val widget = placeSleep()
        val yesterday = today.minusDays(1)
        sleepEnd = yesterday.atTime(12, 30).atZone(zone).toInstant()
        drawSleep()
        assertEquals("Last night", shown(widget, R.id.sleep_title))
        isAway()
        drawSleep()
        assertEquals("Night to ${DateTimeFormatter.ofPattern("EEE").format(yesterday)}", shown(widget, R.id.sleep_title))

        works()
        sleepEnd = Instant.now().minus(37, ChronoUnit.HOURS)
        drawSleep()
        isAway()
        drawSleep()
        assertEquals("Couldn't load your sleep", shown(widget, R.id.sleep_status))
    }

    @Test
    fun `the goals stay, under a row that says when they are from`() = runTest {
        for (fail in waysToFail) {
            fail()
            signOut()
            signIn(alice)
            assertEquals(listOf(listOf("Couldn't load your goals")), goalRows())

            works()
            val fresh = goalRows()
            assertEquals(listOf("Steps", "day 3", "4200 "), fresh.first())
            assertEquals(2, fresh.size)
            fail()
            val kept = goalRows()
            assertEquals("Updated hh:mm", kept.first().single().replace(TIME, "hh:mm"))
            assertEquals(fresh, kept.drop(1))
            age("goals", 24 * HOUR)
            val old = goalRows()
            assertEquals("Updated yesterday hh:mm", old.first().single().replace(TIME, "hh:mm"))
            assertEquals(listOf("Steps", "", "4200 "), old[1])
            works()
            assertEquals(fresh, goalRows())
        }
    }

    private suspend fun drawAll(metric: Int, challenge: Int) {
        drawMetric(metric)
        drawChallenge(challenge)
        drawSleep()
        goalRows()
    }

    @Test
    fun `nothing is kept over a sign-out or for another account`() = runTest {
        val (metric, challenge) = placeMetric() to placeChallenge()
        val sleep = placeSleep()
        val everything = setOf("goals.json", "last_sleep.json", "metric_$metric.json", "challenge_$challenge.json")
        for (change in listOf({ signOut(); signIn(alice) }, { signIn(carol); signIn(alice) })) {
            works()
            drawAll(metric, challenge)
            assertEquals(everything, keptFiles())
            change()
            assertEquals(emptySet<String>(), keptFiles())
            isAway()
            drawAll(metric, challenge)
            assertEquals("Couldn't load data", shown(metric, R.id.metric_status))
            assertEquals("Couldn't load challenges", shown(challenge, R.id.challenge_status))
            assertEquals("Couldn't load your sleep", shown(sleep, R.id.sleep_status))
        }
        works()
        drawAll(metric, challenge)
        signIn(alice.copy(authToken = "newer-token"))
        assertEquals(everything, keptFiles())
    }

    @Test
    fun `a file of another account is not read`() {
        val x = KeptName("x", HrZoneWidgetProvider::class.java)
        CredentialsManager.whileSignedInTo(context, alice) {
            keepForWidget(context, alice, x, SparklineCardConfig.serializer(), SparklineCardConfig(metric = "steps"), fetchedAt = 5)
        }
        assertEquals(KeptValue(SparklineCardConfig(metric = "steps"), 5), keptForWidget(context, alice, x, SparklineCardConfig.serializer()))
        assertNull(keptForWidget(context, carol, x, SparklineCardConfig.serializer()))
        assertEquals(setOf("x.json"), keptFiles())
        File(context.noBackupFilesDir, "widget_data/x.json").writeText("{\"account\"")
        assertNull(keptForWidget(context, alice, x, SparklineCardConfig.serializer()))
    }

    @Test
    fun `a load that ends after a sign-out keeps nothing`() = runTest {
        val (metric, challenge) = placeMetric() to placeChallenge()
        placeSleep()
        for (draw in listOf<suspend () -> Unit>({ drawMetric(metric) }, { drawChallenge(challenge) }, { drawSleep() }, { goalRows() })) {
            during = { signOut() }
            signIn(alice)
            draw()
            assertEquals(emptySet<String>(), keptFiles())
        }
    }

    /** Every data widget, all with something kept: what loads it, and what removes it. */
    private suspend fun removals(): List<Pair<suspend () -> Unit, () -> Unit>> {
        val (metric, challenge) = placeMetric() to placeChallenge()
        val sleep = placeSleep()
        drawAll(metric, challenge)
        return listOf(
            suspend { drawMetric(metric) } to { remove(metric).also { MetricWidgetProvider().onDeleted(context, intArrayOf(metric)) } },
            suspend { drawChallenge(challenge) } to { remove(challenge).also { ChallengeWidgetProvider().onDeleted(context, intArrayOf(challenge)) } },
            suspend { drawSleep() } to { remove(sleep).also { LastSleepWidgetProvider().onDisabled(context) } },
            suspend { goalRows().let {} } to { remove(goalsWidget).also { HrZoneWidgetProvider().onDisabled(context) } },
        )
    }

    @Test
    fun `a removed widget keeps nothing, also when it is loaded once more`() = runTest {
        val removals = removals()
        removals.forEachIndexed { index, (load, removal) ->
            assertEquals(removals.size - index, keptFiles().size)
            removal()
            val left = keptFiles()
            assertEquals(removals.size - index - 1, left.size)
            load()
            assertEquals(left, keptFiles())
        }
    }

    @Test
    fun `a widget removed during a load keeps nothing`() = runTest {
        val removals = removals()
        removals.forEachIndexed { index, (load, removal) ->
            assertEquals(removals.size - index, keptFiles().size)
            var isRemoved = false
            during = {
                if (!isRemoved) removal()
                isRemoved = true
            }
            load()
            assertTrue(isRemoved)
            assertEquals(removals.size - index - 1, keptFiles().size)
        }
    }

    private fun retries(): List<WorkInfo> = WorkManager.getInstance(context).getWorkInfosForUniqueWork(WidgetRetryWorker.WORK_NAME).get()

    private fun forgetRetries() {
        WorkManager.getInstance(context).cancelUniqueWork(WidgetRetryWorker.WORK_NAME)
        WorkManager.getInstance(context).pruneWork()
    }

    @Test
    fun `every widget asks for a retry when the server cannot be reached, and only then`() = runTest {
        val (metric, challenge) = placeMetric() to placeChallenge()
        placeSleep()
        val draws = listOf<suspend () -> Unit>({ drawMetric(metric) }, { drawChallenge(challenge) }, { drawSleep() }, { goalRows() })
        val unreachableServer = listOf(::isAway, { answersWith(HttpStatusCode.ServiceUnavailable) }, { answersWith(HttpStatusCode.BadGateway) })
        for ((i, draw) in draws.withIndex()) {
            for (fail in unreachableServer) {
                fail()
                draw()
                assertEquals("widget $i", 1, retries().size)
                forgetRetries()
            }
            for (status in listOf(HttpStatusCode.InternalServerError, HttpStatusCode.Unauthorized, HttpStatusCode.NotFound)) {
                answersWith(status)
                draw()
                assertEquals("widget $i, $status", 0, retries().size)
            }
            works()
            draw()
            assertEquals("widget $i", 0, retries().size)
        }
    }

    @Test
    fun `an answer that is not the server's asks for a retry`() = runTest {
        placeSleep()
        TestListenableWorkerBuilder.from(context, LastSleepWidgetWorker::class.java).build().refresh {
            HttpClient(MockEngine { respond("<html>Sign in to the hotel's Wi-Fi</html>") })
        }
        assertEquals(1, retries().size)
    }

    @Test
    fun `a challenge's own server being away asks for no retry`() = runTest {
        val widget = placeChallenge(ELSEWHERE)
        drawChallenge(widget)
        unreachable = { host, _ -> host == "other.example" }
        drawChallenge(widget)
        assertTrue(shown(widget, R.id.challenge_meta)!!.startsWith("updated"))
        assertEquals(0, retries().size)

        chooseChallenge(widget, JULY)
        unreachable = { _, path -> path.endsWith("/standings") }
        drawChallenge(widget)
        assertEquals(1, retries().size)
    }

    @Test
    fun `a retry waits for a network and half a minute, and a second failure leaves it as it is`() = runTest {
        placeSleep()
        isAway()
        drawSleep()
        val first = retries().single()
        assertEquals(NetworkType.CONNECTED, first.constraints.requiredNetworkType)
        assertEquals(30_000L, first.initialDelayMillis)
        drawSleep()
        assertEquals(first.id, retries().single().id)
    }

    @Test
    fun `soon after a retry that reached the server the next one waits longer`() {
        val now = 100 * HOUR
        assertEquals(30L, retryDelaySeconds(reachedAt = 0, now = now))
        assertEquals(900L, retryDelaySeconds(reachedAt = now - 60_000, now = now))
        assertEquals(30L, retryDelaySeconds(reachedAt = now - 300_000, now = now))
        assertEquals(30L, retryDelaySeconds(reachedAt = now + HOUR, now = now))
    }

    private suspend fun runRetry(attempt: Int = 0): Pair<String, Boolean> {
        shadowOf(context).clearBroadcastIntents()
        val result = TestListenableWorkerBuilder.from(context, WidgetRetryWorker::class.java).setRunAttemptCount(attempt).build().retry { server() }
        return result.javaClass.simpleName to shadowOf(context).broadcastIntents.isNotEmpty()
    }

    @Test
    fun `a retry has the widgets load again once the server answers, and gives up after an hour`() = runTest {
        remove(goalsWidget)
        assertEquals("nothing on the home screen", "Success" to false, runRetry())
        placeSleep()
        assertEquals("Success" to true, runRetry())
        val waysToBeAway = listOf(::isAway, { answersWith(HttpStatusCode.ServiceUnavailable) })
        for (fail in waysToBeAway) {
            fail()
            assertEquals("Retry" to false, runRetry())
            assertEquals("Retry" to false, runRetry(attempt = 6))
            assertEquals("Failure" to false, runRetry(attempt = 7))
        }
        signOut()
        assertEquals("Success" to false, runRetry())
    }
}
