package net.aurboda.widget

import android.app.ForegroundServiceStartNotAllowedException
import android.app.Notification
import android.app.NotificationManager
import android.app.PendingIntent
import android.app.Service
import android.content.Context
import android.content.Intent
import android.content.pm.ServiceInfo
import android.media.AudioAttributes
import android.media.AudioFocusRequest
import android.media.AudioManager
import android.media.SoundPool
import android.os.Handler
import android.os.IBinder
import android.os.Looper
import android.os.PowerManager
import android.os.SystemClock
import android.os.VibrationEffect
import android.os.Vibrator
import android.util.Log
import androidx.core.app.NotificationCompat
import kotlinx.coroutines.CoroutineScope
import kotlinx.coroutines.Dispatchers
import kotlinx.coroutines.SupervisorJob
import kotlinx.coroutines.launch
import net.aurboda.CredentialsManager
import net.aurboda.DataResult
import net.aurboda.MainActivity
import net.aurboda.R
import net.aurboda.TimerStopBody
import net.aurboda.appJson
import net.aurboda.getCachedActivityTypes
import net.aurboda.stopTimerActivity
import net.aurboda.syncHttpClient

/**
 * Plays a timer's sounds with the screen off: a foreground service of type mediaPlayback holding a partial wake lock,
 * with every sound of the run loaded into a [SoundPool] (USAGE_MEDIA, so ring-silent mode does not mute it) and each
 * cue posted on a [Handler] against [SystemClock.elapsedRealtime]. One run at a time: a new one replaces it.
 *
 * A widget run ([TimerSoundRun.record_id]) is stopped at a stop timer's length here: the record ends at start +
 * length and the sync sends it. An embedded page's run is told its activity through `attach`, and stops it on the
 * server at the length in case the page cannot; the page makes the other requests. The service ends after a stop
 * timer's last cue, when its record stops ([followTimerRecords]) or the page cancels, and after four hours at most.
 */
class TimerSoundService : Service() {
    private val handler = Handler(Looper.getMainLooper())
    private var run: TimerSoundRun? = null
    private var soundPool: SoundPool? = null
    private val soundIds = mutableMapOf<String, Int>()
    private val loaded = mutableSetOf<Int>()
    private var wakeLock: PowerManager.WakeLock? = null
    private var focusRequest: AudioFocusRequest? = null
    private var cues: List<Pair<Long, TimedCue>> = emptyList()
    private var nextCue = 0

    override fun onBind(intent: Intent?): IBinder? = null

    override fun onStartCommand(intent: Intent?, flags: Int, startId: Int): Int {
        when (intent?.action) {
            ACTION_PLAY -> {
                val next = intent.getStringExtra(EXTRA_RUN)?.let { runCatching { appJson.decodeFromString(TimerSoundRun.serializer(), it) }.getOrNull() }
                if (next == null) {
                    if (run == null) stopSelf()
                } else {
                    play(next)
                }
            }
            ACTION_ATTACH -> {
                val current = run
                val activityId = intent.getStringExtra(EXTRA_ACTIVITY_ID)
                if (current != null && activityId != null && current.run_id == intent.getStringExtra(EXTRA_RUN_ID)) {
                    run = current.copy(activity_id = activityId)
                    active = run
                }
            }
            else -> if (run == null) stopSelf()
        }
        return START_NOT_STICKY
    }

    override fun onDestroy() {
        teardown()
        soundPool?.release()
        soundPool = null
        val ended = run
        if (active?.run_id == ended?.run_id) active = null
        run = null
        // A widget run's own notification takes over again where its widget asks for one.
        if (ended?.record_id != null) renderActivityTimers(applicationContext)
        super.onDestroy()
    }

    private fun play(next: TimerSoundRun) {
        teardown()
        run = next
        active = next
        val now = System.currentTimeMillis()
        if (!startInForeground(next, now)) {
            stopSelf()
            return
        }
        acquireWakeLock(timerRunWakeLockMillis(next, now))
        loadSounds(timerRunSounds(next))
        val elapsedNow = SystemClock.elapsedRealtime()
        cues = timerRunCues(next, now).map { elapsedNow + (it.atMillis - now) to it }
        nextCue = 0
        scheduleNextCue()
        postAt(next.start_millis, now) { onStartSound() }
        timerRunLengthEnd(next)?.let { end -> postAt(end, now) { onLength(end) } }
        timerRunWakeLockReleaseAt(next)?.let { at -> postAt(at, now) { releaseWakeLock() } }
        postAt(timerRunEnd(next), now) { finish() }
    }

    private fun postAt(atMillis: Long, now: Long, action: () -> Unit) {
        handler.postDelayed({ action() }, (atMillis - now).coerceAtLeast(0))
    }

    private fun scheduleNextCue() {
        val next = cues.getOrNull(nextCue) ?: return
        handler.postDelayed({ fireCues() }, (next.first - SystemClock.elapsedRealtime()).coerceAtLeast(0))
    }

    /** Plays every cue now due, skipping one that is too late, then waits for the next: never drifts. */
    private fun fireCues() {
        val current = run ?: return
        val elapsed = SystemClock.elapsedRealtime()
        while (nextCue < cues.size && cues[nextCue].first <= elapsed + DUE_SLACK_MILLIS) {
            val (at, timed) = cues[nextCue]
            nextCue++
            if (elapsed - at <= TIMER_CUE_LATE_MILLIS) playCue(current, timed.cue, at)
            if (timed.cue.kind != TimerCueKind.Tick && timed.cue.strike == 1) updateNotification()
        }
        scheduleNextCue()
    }

    private fun playCue(current: TimerSoundRun, cue: TimerCue, dueElapsed: Long) {
        val id = soundIds[cue.sound]
        if (id != null && id in loaded) {
            requestFocus()
            soundPool?.play(id, 1f, 1f, 1, 0, 1f)
        } else if (id != null && SystemClock.elapsedRealtime() - dueElapsed < LOAD_WAIT_MILLIS) {
            // Still loading (a run with no count-in): try again shortly rather than miss the start sound.
            handler.postDelayed({ if (run === current) playCue(current, cue, dueElapsed) }, LOAD_RETRY_MILLIS)
            return
        }
        if (timerCueVibrates(current.timer, cue)) vibrate()
    }

    private fun onStartSound() {
        updateNotification()
        if (run?.record_id != null) {
            renderActivityTimers(applicationContext)
            ActivityTimerSyncWorker.enqueue(applicationContext)
        }
    }

    /** A stop timer's length: the widget record ends at exactly [end]; an embedded page's activity is stopped too. */
    private fun onLength(end: Long) {
        val current = run ?: return
        val recordId = current.record_id
        if (recordId != null) {
            // The run lets go of the record before it stops, so a render from another thread cannot cut the end sound.
            run = current.copy(record_id = null)
            active = run
            val tap = ActivityTimerStore.tap(applicationContext) { records, _ -> stopRecordAt(records, recordId, end) }
            if (tap.status != TimerTapStatus.None) {
                renderActivityTimers(applicationContext)
                ActivityTimerSyncWorker.enqueue(applicationContext)
            }
        }
        current.activity_id?.let { stopOnServer(applicationContext, it, end) }
        updateNotification()
    }

    private fun startInForeground(next: TimerSoundRun, now: Long): Boolean =
        try {
            startForeground(NOTIFICATION_ID, buildNotification(next, now), ServiceInfo.FOREGROUND_SERVICE_TYPE_MEDIA_PLAYBACK)
            true
        } catch (e: Exception) {
            Log.w(TAG, "Could not play the timer in the foreground", e)
            false
        }

    private fun updateNotification() {
        val current = run ?: return
        try {
            getSystemService(NotificationManager::class.java)?.notify(NOTIFICATION_ID, buildNotification(current, System.currentTimeMillis()))
        } catch (e: SecurityException) {
            Log.w(TAG, "notify() denied: ${e.message}")
        }
    }

    private fun buildNotification(current: TimerSoundRun, now: Long): Notification {
        ActivityTimerNotifications.ensureChannel(this)
        val type = current.activity_type?.let { name -> timerTypeResolver(this)(name) }
        val notice = timerSoundNotice(current, type?.displayName ?: "", now)
        val builder =
            NotificationCompat
                .Builder(this, ActivityTimerNotifications.CHANNEL_ID)
                .setSmallIcon(R.mipmap.ic_launcher)
                .setContentTitle(if (notice.countingIn || type == null) notice.title else "${type.icon} ${notice.title}".trim())
                .setContentText(notice.text)
                .setSubText(timerSummary(current.timer))
                .setCategory(NotificationCompat.CATEGORY_STOPWATCH)
                .setOngoing(true)
                .setSilent(true)
                .setOnlyAlertOnce(true)
                .setUsesChronometer(true)
                .setChronometerCountDown(notice.countDown)
                .setWhen(notice.chronometerMillis)
                .setShowWhen(true)
                .setForegroundServiceBehavior(NotificationCompat.FOREGROUND_SERVICE_IMMEDIATE)
                .setContentIntent(openAppIntent())
        type?.let { builder.setColor(it.color) }
        val recordId = current.record_id
        when {
            recordId != null && notice.countingIn ->
                builder.addAction(0, getString(R.string.activity_timer_cancel), recordIntent(recordId, ActivityTimerActionReceiver.ACTION_STOP_RECORD))
            recordId != null -> {
                builder.addAction(0, getString(R.string.activity_timer_stop_and_save), recordIntent(recordId, ActivityTimerActionReceiver.ACTION_STOP_RECORD))
                builder.addAction(0, getString(R.string.activity_timer_discard), recordIntent(recordId, ActivityTimerActionReceiver.ACTION_DISCARD_RECORD))
            }
            else -> builder.addAction(0, getString(R.string.activity_timer_stop_sounds), silenceIntent(current.run_id))
        }
        return builder.build()
    }

    private fun recordIntent(recordId: String, action: String): PendingIntent =
        PendingIntent.getBroadcast(
            this,
            (action + recordId).hashCode(),
            Intent(this, ActivityTimerActionReceiver::class.java)
                .setAction(action)
                .putExtra(ActivityTimerActionReceiver.EXTRA_RECORD_ID, recordId),
            PendingIntent.FLAG_UPDATE_CURRENT or PendingIntent.FLAG_IMMUTABLE,
        )

    private fun silenceIntent(runId: String): PendingIntent =
        PendingIntent.getBroadcast(
            this,
            (ActivityTimerActionReceiver.ACTION_SILENCE + runId).hashCode(),
            Intent(this, ActivityTimerActionReceiver::class.java)
                .setAction(ActivityTimerActionReceiver.ACTION_SILENCE)
                .putExtra(EXTRA_RUN_ID, runId),
            PendingIntent.FLAG_UPDATE_CURRENT or PendingIntent.FLAG_IMMUTABLE,
        )

    private fun openAppIntent(): PendingIntent =
        PendingIntent.getActivity(
            this,
            NOTIFICATION_ID,
            Intent(this, MainActivity::class.java)
                .setAction(ACTION_OPEN_FROM_PLAYER)
                .addFlags(Intent.FLAG_ACTIVITY_SINGLE_TOP),
            PendingIntent.FLAG_UPDATE_CURRENT or PendingIntent.FLAG_IMMUTABLE,
        )

    private fun loadSounds(sounds: Set<String>) {
        val pool =
            soundPool ?: SoundPool
                .Builder()
                .setMaxStreams(MAX_STREAMS)
                .setAudioAttributes(audioAttributes)
                .build()
                .also { created ->
                    created.setOnLoadCompleteListener { _, sampleId, status -> if (status == 0) loaded += sampleId }
                    soundPool = created
                }
        for (sound in sounds - soundIds.keys) {
            try {
                assets.openFd("timer/$sound.mp3").use { soundIds[sound] = pool.load(it, 1) }
            } catch (e: Exception) {
                Log.w(TAG, "Could not load the $sound sound", e)
            }
        }
    }

    private fun requestFocus() {
        val audio = getSystemService(AudioManager::class.java) ?: return
        val request =
            focusRequest ?: AudioFocusRequest
                .Builder(AudioManager.AUDIOFOCUS_GAIN_TRANSIENT_MAY_DUCK)
                .setAudioAttributes(audioAttributes)
                .build()
                .also { focusRequest = it }
        audio.requestAudioFocus(request)
        handler.removeCallbacks(abandonFocus)
        handler.postDelayed(abandonFocus, FOCUS_HOLD_MILLIS)
    }

    private val abandonFocus = Runnable {
        focusRequest?.let { getSystemService(AudioManager::class.java)?.abandonAudioFocusRequest(it) }
    }

    private fun vibrate() {
        try {
            getSystemService(Vibrator::class.java)?.vibrate(VibrationEffect.createOneShot(VIBRATE_MILLIS, VibrationEffect.DEFAULT_AMPLITUDE))
        } catch (e: Exception) {
            Log.d(TAG, "Vibration failed: ${e.message}")
        }
    }

    private fun acquireWakeLock(timeoutMillis: Long) {
        wakeLock?.let { if (it.isHeld) it.release() }
        wakeLock =
            getSystemService(PowerManager::class.java)
                ?.newWakeLock(PowerManager.PARTIAL_WAKE_LOCK, WAKE_LOCK_TAG)
                ?.apply {
                    setReferenceCounted(false)
                    acquire(timeoutMillis)
                }
    }

    private fun releaseWakeLock() {
        wakeLock?.let { if (it.isHeld) it.release() }
        wakeLock = null
    }

    /** Stops what the current run scheduled and holds; the sounds stay loaded for the next run. */
    private fun teardown() {
        handler.removeCallbacksAndMessages(null)
        abandonFocus.run()
        soundPool?.autoPause()
        releaseWakeLock()
        cues = emptyList()
        nextCue = 0
    }

    private fun finish() {
        teardown()
        stopForeground(STOP_FOREGROUND_REMOVE)
        stopSelf()
    }

    companion object {
        private const val TAG = "TimerSoundService"
        private const val NOTIFICATION_ID = 0x7153
        private const val WAKE_LOCK_TAG = "aurboda:timer_sounds"
        private const val ACTION_PLAY = "net.aurboda.action.TIMER_SOUND_PLAY"
        private const val ACTION_ATTACH = "net.aurboda.action.TIMER_SOUND_ATTACH"
        private const val ACTION_OPEN_FROM_PLAYER = "net.aurboda.action.OPEN_FROM_TIMER_PLAYER"
        private const val EXTRA_RUN = "net.aurboda.timer_sound_run"
        const val EXTRA_RUN_ID = "net.aurboda.timer_sound_run_id"
        private const val EXTRA_ACTIVITY_ID = "net.aurboda.timer_sound_activity_id"
        private const val MAX_STREAMS = 4
        private const val DUE_SLACK_MILLIS = 15L
        private const val LOAD_WAIT_MILLIS = 1_500L
        private const val LOAD_RETRY_MILLIS = 50L
        private const val FOCUS_HOLD_MILLIS = 6_000L
        private const val VIBRATE_MILLIS = 200L

        private val audioAttributes: AudioAttributes =
            AudioAttributes
                .Builder()
                .setUsage(AudioAttributes.USAGE_MEDIA)
                .setContentType(AudioAttributes.CONTENT_TYPE_SONIFICATION)
                .build()

        private val ioScope = CoroutineScope(SupervisorJob() + Dispatchers.IO)

        /** The run playing, or handed to the service and about to: set before the service starts, so a render sees it. */
        @Volatile
        var active: TimerSoundRun? = null
            private set

        /**
         * Plays [run], replacing any other. False when Android refused to start the service in the foreground: the
         * timer still runs and logs, without sounds.
         */
        fun play(context: Context, run: TimerSoundRun): Boolean {
            val previous = active
            active = run
            return try {
                context.startForegroundService(
                    Intent(context, TimerSoundService::class.java)
                        .setAction(ACTION_PLAY)
                        .putExtra(EXTRA_RUN, appJson.encodeToString(TimerSoundRun.serializer(), run)),
                )
                true
            } catch (e: ForegroundServiceStartNotAllowedException) {
                Log.w(TAG, "Not allowed to play the timer's sounds now; it runs and logs without them", e)
                active = previous
                false
            } catch (e: Exception) {
                Log.w(TAG, "Could not start the timer's sounds", e)
                active = previous
                false
            }
        }

        /** Plays the sounds of the widget [record]'s timer, when the cached types still have it. */
        fun playRecord(context: Context, record: TimerRecord): Boolean {
            val timer = typeTimer(getCachedActivityTypes(context), record.activity_type, record.timer_id) ?: return false
            return play(context, timerSoundRunOf(record, timer))
        }

        /** Tells the run [runId] its activity on the server, which it stops at a stop timer's length. */
        fun attach(context: Context, runId: String, activityId: String) {
            if (active?.run_id != runId) return
            active = active?.copy(activity_id = activityId)
            try {
                context.startService(
                    Intent(context, TimerSoundService::class.java)
                        .setAction(ACTION_ATTACH)
                        .putExtra(EXTRA_RUN_ID, runId)
                        .putExtra(EXTRA_ACTIVITY_ID, activityId),
                )
            } catch (e: Exception) {
                Log.w(TAG, "Could not attach the activity to the timer's sounds", e)
            }
        }

        /** Stops the run [runId] (any run when null) and its sounds. */
        fun cancel(context: Context, runId: String?) {
            val current = active ?: return
            if (runId != null && current.run_id != runId) return
            active = null
            context.stopService(Intent(context, TimerSoundService::class.java))
        }

        /** Stops the player when the widget run it plays was stopped, discarded or cleared: see [timerSoundRunEnded]. */
        fun followTimerRecords(context: Context, records: List<TimerRecord>) {
            val current = active ?: return
            if (timerSoundRunEnded(current, records)) cancel(context, current.run_id)
        }

        private fun stopOnServer(context: Context, activityId: String, end: Long) {
            ioScope.launch {
                val credentials = CredentialsManager.getCredentials(context) ?: return@launch
                val client = syncHttpClient()
                try {
                    val result = stopTimerActivity(client, credentials.apiUrl, credentials.authToken, activityId, TimerStopBody(timerIso(end)))
                    if (result is DataResult.Error) Log.w(TAG, "Stopping the timer's activity: ${result.message}")
                } finally {
                    client.close()
                }
            }
        }
    }
}
