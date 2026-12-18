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
import net.aurboda.fetchGoalsProgress
import net.aurboda.forgetRefusedToken
import net.aurboda.tokenRefusalPlugin
import io.ktor.client.HttpClient
import io.ktor.client.engine.android.Android
import io.ktor.client.plugins.contentnegotiation.ContentNegotiation
import io.ktor.serialization.kotlinx.json.json
import net.aurboda.appJson

// Progress bar colors matching web UI
private const val COLOR_BELOW_MIN = 0xFFF59E0B.toInt()  // Amber, the challenge chart's second member colour
private const val COLOR_MET = 0xFF4CAF50.toInt()        // Green
private const val COLOR_OVER_MAX = 0xFFF44336.toInt()   // Red
private const val COLOR_VALUE = 0xFFFFFFFF.toInt()
private const val COLOR_STREAK_OPEN = 0xFFF9AB33.toInt()  // Call-to-action orange

private const val TAG = "GoalsWidgetService"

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

class GoalsRemoteViewsFactory(private val context: Context) : RemoteViewsService.RemoteViewsFactory {

    private var goals: List<WidgetGoalProgress> = emptyList()

    override fun onCreate() {
        Log.d(TAG, "RemoteViewsFactory created")
    }

    override fun onDataSetChanged() {
        Log.d(TAG, "onDataSetChanged called")
        // Fetch goals synchronously (this runs on a binder thread, not main thread)
        goals = runBlocking { fetchGoals() }
        Log.d(TAG, "Fetched ${goals.size} goals")
    }

    private suspend fun fetchGoals(): List<WidgetGoalProgress> {
        val credentials = CredentialsManager.getCredentials(context) ?: return emptyList()

        val httpClient = HttpClient(Android) {
            install(ContentNegotiation) { json(appJson) }
            install(tokenRefusalPlugin { forgetRefusedToken(context, it, notify = true) })
        }

        return try {
            when (val result = fetchGoalsProgress(httpClient, credentials.apiUrl, credentials.authToken)) {
                is DataResult.Success -> result.data.goals
                is DataResult.Error -> {
                    Log.e(TAG, "Error fetching goals: ${result.message}")
                    emptyList()
                }
            }
        } catch (e: Exception) {
            Log.e(TAG, "Exception fetching goals", e)
            emptyList()
        } finally {
            httpClient.close()
        }
    }

    override fun onDestroy() {
        goals = emptyList()
    }

    override fun getCount(): Int = goals.size

    override fun getViewAt(position: Int): RemoteViews {
        val goal = goals.getOrNull(position)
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

        views.setTextViewText(R.id.goal_losing, hintText(goalHint(goal)))

        val target = goal.max ?: goal.min ?: 1.0
        val progressPercent = (goal.current / target) * 100
        val cappedProgress = progressPercent.coerceIn(0.0, 100.0).toInt()
        views.setProgressBar(R.id.goal_progress, 100, cappedProgress, false)

        val progressColor = getProgressColor(goal)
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

    private fun getProgressColor(goal: WidgetGoalProgress): Int {
        val min = goal.min
        val max = goal.max
        val current = goal.current

        return when {
            min != null && max != null -> when {
                current > max -> COLOR_OVER_MAX
                current >= min -> COLOR_MET
                else -> COLOR_BELOW_MIN
            }
            min != null -> if (current >= min) COLOR_MET else COLOR_BELOW_MIN
            max != null -> if (current > max) COLOR_OVER_MAX else COLOR_MET
            // No targets (shouldn't happen)
            else -> COLOR_MET
        }
    }

    override fun getLoadingView(): RemoteViews? = null

    override fun getViewTypeCount(): Int = 1

    override fun getItemId(position: Int): Long = position.toLong()

    override fun hasStableIds(): Boolean = false
}
