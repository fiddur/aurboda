package net.aurboda.ui.screens

import android.webkit.JavascriptInterface
import net.aurboda.widget.TimerSoundRun
import net.aurboda.widget.parseTimerPlayRequest

internal const val TIMER_BRIDGE = "AurbodaTimer"

/**
 * Exposed to the embedded web app as `window.AurbodaTimer`, so a timer with sounds started on an embedded page plays
 * through the app's player ([net.aurboda.widget.TimerSoundService]) and keeps ringing with the screen off (see
 * apps/web/src/components/TimerPlayer/timerAudio.ts). The page still makes the start and stop requests:
 * - `play(json)` with `{run_id, timer, count_in_from_ms, start_sound_at_ms, activity_type?}` plays the run, replacing
 *   any other, and answers "ok", or why not ("invalid", "refused") so the page plays the sounds itself;
 * - `attach(run_id, activity_id)` tells the run its activity, which the player stops at a stop timer's length;
 * - `cancel(run_id)` stops the run's sounds.
 *
 * Security: like the keep-awake bridge, it is only added for a page on the signed-in server's origin. Its methods
 * are called on the WebView's JavaBridge thread.
 */
internal class TimerSoundsBridge(
    private val onPlay: (TimerSoundRun) -> Boolean,
    private val onAttach: (runId: String, activityId: String) -> Unit,
    private val onCancel: (runId: String) -> Unit,
) {
    @JavascriptInterface
    fun play(json: String): String {
        val run = parseTimerPlayRequest(json) ?: return "invalid"
        return if (onPlay(run)) "ok" else "refused"
    }

    @JavascriptInterface
    fun attach(runId: String, activityId: String) {
        onAttach(runId, activityId)
    }

    @JavascriptInterface
    fun cancel(runId: String) {
        onCancel(runId)
    }
}
