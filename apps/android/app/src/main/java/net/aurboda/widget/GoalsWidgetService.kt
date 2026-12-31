package net.aurboda.widget

import android.content.Context
import android.content.Intent
import android.content.res.ColorStateList
import android.graphics.Typeface
import android.text.SpannableStringBuilder
import android.text.Spanned
import android.text.style.ForegroundColorSpan
import android.text.style.StyleSpan
import android.util.Log
import android.util.TypedValue
import android.view.View
import android.widget.RemoteViews
import android.widget.RemoteViewsService
import kotlinx.coroutines.runBlocking
import net.aurboda.CredentialsManager
import net.aurboda.DataResult
import net.aurboda.R
import net.aurboda.WidgetGoalProgress
import net.aurboda.WidgetGoalsProgressResponse
import net.aurboda.fetchGoalsProgress
import net.aurboda.forgetRefusedToken
import net.aurboda.isUnreachable
import net.aurboda.syncHttpClient
import io.ktor.client.HttpClient
import java.time.ZoneId

private const val COLOR_VALUE = 0xFFFFFFFF.toInt()
private const val COLOR_STREAK_OPEN = 0xFFF9AB33.toInt()  // Call-to-action orange

private const val TAG = "GoalsWidgetService"
internal val KEPT_GOALS = KeptName("goals", HrZoneWidgetProvider::class.java)

/** The rows of the list. [note], a row of its own above the goals, says that the last load failed. */
private data class GoalsList(val goals: List<WidgetGoalProgress>, val note: String? = null, val isToday: Boolean = true)

private val NO_GOALS = GoalsList(emptyList())

/** The streak part bold and coloured by its tone, then the grey losing text. */
private fun hintText(hint: GoalHint): CharSequence {
    val text = SpannableStringBuilder()
    if (hint.streak != null) {
        val color = if (hint.tone == StreakTone.OPEN) COLOR_STREAK_OPEN else COLOR_MET
        text.append(hint.streak)
        text.setSpan(StyleSpan(Typeface.BOLD), 0, text.length, Spanned.SPAN_EXCLUSIVE_EXCLUSIVE)
        text.setSpan(ForegroundColorSpan(color), 0, text.length, Spanned.SPAN_EXCLUSIVE_EXCLUSIVE)
        if (hint.losing.isNotEmpty()) text.append(" ")
    }
    text.append(hint.losing)
    return text
}

class GoalsWidgetService : RemoteViewsService() {
    override fun onGetViewFactory(intent: Intent): RemoteViewsFactory {
        return GoalsRemoteViewsFactory(applicationContext)
    }
}

class GoalsRemoteViewsFactory(
    private val context: Context,
    private val newClient: () -> HttpClient = { syncHttpClient(onTokenRefused = { forgetRefusedToken(context, it, notify = true) }) },
) : RemoteViewsService.RemoteViewsFactory {

    private var list = NO_GOALS

    override fun onCreate() {
        Log.d(TAG, "RemoteViewsFactory created")
    }

    override fun onDataSetChanged() {
        Log.d(TAG, "onDataSetChanged called")
        // Fetch goals synchronously (this runs on a binder thread, not main thread)
        list = runBlocking { fetchGoals() }
        Log.d(TAG, "Fetched ${list.goals.size} goals")
    }

    private suspend fun fetchGoals(): GoalsList {
        val credentials = CredentialsManager.getCredentials(context) ?: return NO_GOALS
        val httpClient = newClient()
        return try {
            when (val result = fetchGoalsProgress(httpClient, credentials.apiUrl, credentials.authToken)) {
                is DataResult.Success -> {
                    val isShown =
                        CredentialsManager.whileSignedInTo(context, credentials) {
                            keepForWidget(context, credentials, KEPT_GOALS, WidgetGoalsProgressResponse.serializer(), result.data)
                        }
                    if (isShown) GoalsList(result.data.goals) else NO_GOALS
                }
                is DataResult.Error -> {
                    Log.e(TAG, "Error fetching goals: ${result.message}")
                    val kept = keptGoals(credentials)
                    if (!CredentialsManager.whileSignedInTo(context, credentials) {}) return NO_GOALS
                    if (result.isUnreachable) WidgetRetryWorker.enqueue(context)
                    kept
                }
            }
        } catch (e: Exception) {
            Log.e(TAG, "Exception fetching goals", e)
            NO_GOALS
        } finally {
            httpClient.close()
        }
    }

    /** The goals of the last good load, marked with its time; without one, that they could not be loaded. */
    private fun keptGoals(credentials: CredentialsManager.Credentials): GoalsList {
        val kept =
            keptForWidget(context, credentials, KEPT_GOALS, WidgetGoalsProgressResponse.serializer())
                ?: return GoalsList(emptyList(), note = "Couldn't load your goals")
        if (kept.value.goals.isEmpty()) return NO_GOALS
        val now = System.currentTimeMillis()
        val zone = ZoneId.systemDefault()
        return GoalsList(
            kept.value.goals,
            note = updatedLine(kept.fetchedAt, now, zone),
            isToday = isFromToday(kept.fetchedAt, now, zone),
        )
    }

    override fun onDestroy() {
        list = NO_GOALS
    }

    override fun getCount(): Int = list.goals.size + noteRows()

    private fun noteRows(): Int = if (list.note != null) 1 else 0

    private fun noteViews(note: String): RemoteViews =
        RemoteViews(context.packageName, R.layout.widget_goals_updated).apply {
            setTextViewText(R.id.goals_updated, note)
            setOnClickFillInIntent(R.id.goals_updated, Intent())
        }

    override fun getViewAt(position: Int): RemoteViews {
        list.note?.let { if (position == 0) return noteViews(it) }
        val goal = list.goals.getOrNull(position - noteRows())
            ?: return RemoteViews(context.packageName, R.layout.widget_goal_item)

        val views = RemoteViews(context.packageName, R.layout.widget_goal_item)

        val fillInIntent = Intent()
        views.setOnClickFillInIntent(R.id.goal_item_container, fillInIntent)

        views.setTextViewText(R.id.goal_label, goal.title)

        val valueText = formatGoalValue(goal.current, goal.unit)
        if (isGoalKeptAtZero(goal.min, goal.max, goal.current)) {
            views.setTextViewText(R.id.goal_value, "★ $valueText")
            views.setTextColor(R.id.goal_value, COLOR_MET)
        } else {
            views.setTextViewText(R.id.goal_value, valueText)
            views.setTextColor(R.id.goal_value, COLOR_VALUE)
        }

        views.setTextViewText(R.id.goal_losing, hintText(goalHint(goal, list.isToday)))

        val target = goal.max ?: goal.min ?: 1.0
        val progressPercent = (goal.current / target) * 100
        val cappedProgress = progressPercent.coerceIn(0.0, 100.0).toInt()
        views.setProgressBar(R.id.goal_progress, 100, cappedProgress, false)

        val progressColor = goalProgressColor(goal.min, goal.max, goal.current)
        views.setColorStateList(
            R.id.goal_progress,
            "setProgressTintList",
            ColorStateList.valueOf(progressColor)
        )

        if (goal.min != null && goal.max != null && goal.max > 0) {
            val minPercent = (goal.min / goal.max).toFloat()
            views.setViewVisibility(R.id.min_marker, View.VISIBLE)
            // COMPLEX_UNIT_FRACTION_PARENT doesn't work correctly in RemoteViews
            // Calculate an approximate dp position based on typical widget width
            // (widget width ~280dp minus padding, progress bar takes full width)
            val estimatedProgressBarWidthDp = 260f
            val markerPositionDp = minPercent * estimatedProgressBarWidthDp
            views.setViewLayoutMargin(
                R.id.min_marker,
                RemoteViews.MARGIN_START,
                markerPositionDp,
                TypedValue.COMPLEX_UNIT_DIP
            )
        } else {
            views.setViewVisibility(R.id.min_marker, View.GONE)
        }

        if (progressPercent > 100) {
            val overflow = (progressPercent - 100).coerceIn(0.0, 100.0).toInt()
            views.setViewVisibility(R.id.goal_overflow, View.VISIBLE)
            views.setProgressBar(R.id.goal_overflow, 100, overflow, false)
            views.setColorStateList(
                R.id.goal_overflow,
                "setProgressTintList",
                ColorStateList.valueOf(progressColor)
            )
        } else {
            views.setViewVisibility(R.id.goal_overflow, View.GONE)
        }

        return views
    }

    override fun getLoadingView(): RemoteViews? = null

    override fun getViewTypeCount(): Int = 2

    override fun getItemId(position: Int): Long = position.toLong()

    override fun hasStableIds(): Boolean = false
}
