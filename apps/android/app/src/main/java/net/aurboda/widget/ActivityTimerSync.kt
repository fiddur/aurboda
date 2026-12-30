package net.aurboda.widget

import net.aurboda.DataResult
import net.aurboda.SyncStop
import net.aurboda.TimerActivity
import net.aurboda.isPermanentRefusal
import net.aurboda.syncStopOf

/** The server calls the timer sync makes, as lambdas so tests can fake them. Times are ISO 8601. */
data class TimerApi(
    val start: suspend (id: String, activityType: String, startTime: String, timerId: String?) -> DataResult<TimerActivity>,
    val create: suspend (id: String, activityType: String, startTime: String, endTime: String?, timerId: String?) -> DataResult<TimerActivity>,
    val stop: suspend (serverId: String, endTime: String) -> DataResult<TimerActivity>,
    val delete: suspend (serverId: String) -> DataResult<Unit>,
    val running: suspend () -> DataResult<List<TimerActivity>>,
    val activitiesInRange: suspend (start: String, end: String, types: List<String>) -> DataResult<List<TimerActivity>>,
)

/** One change the sync made to a record, for the caller to store as it happens. */
sealed interface TimerSyncStep {
    /** The record's sync state changed and it stays in the list. */
    data class Saved(val record: TimerRecord) : TimerSyncStep

    /** The record left the list: settled on the server, or dropped (then [TimerRecord.discarded]). */
    data class Finished(val record: TimerRecord) : TimerSyncStep
}

/**
 * What a pass left: the [records] still in the list, those that [finished], and why it ended early, if it did:
 * [retry] after a transient failure, [stop] after a refused token or a read-only account.
 */
data class TimerSyncResult(
    val records: List<TimerRecord>,
    val finished: List<TimerRecord>,
    val retry: Boolean = false,
    val stop: SyncStop? = null,
)

private sealed interface TimerStep {
    data object Wait : TimerStep

    data object DropLocal : TimerStep

    data object Settle : TimerStep

    data class Delete(val serverId: String) : TimerStep

    data object Start : TimerStep

    data object Create : TimerStep

    data class Stop(val serverId: String, val endMillis: Long) : TimerStep
}

private fun nextTimerStep(record: TimerRecord, now: Long): TimerStep {
    val serverId = record.server_id
    val end = record.end_millis
    return when {
        record.discarded ->
            // A refused start or create left nothing on the server to delete.
            if (record.create_attempted && !(record.refused && serverId == null)) TimerStep.Delete(record.sendId) else TimerStep.DropLocal
        record.refused -> TimerStep.Wait
        record.server_done -> TimerStep.Settle
        record.single_tap -> if (serverId == null) TimerStep.Create else TimerStep.Settle
        // The count-in is not logged: a start is held until its start sound.
        end == null -> if (serverId == null && record.start_millis <= now) TimerStep.Start else TimerStep.Wait
        serverId == null -> TimerStep.Create
        else -> TimerStep.Stop(serverId, end)
    }
}

private sealed interface StepResult {
    data class Continue(val record: TimerRecord) : StepResult

    data class Finish(val record: TimerRecord) : StepResult

    data class Refuse(val record: TimerRecord) : StepResult

    data class Fail(val record: TimerRecord) : StepResult

    data class Halt(val stop: SyncStop) : StepResult
}

private fun TimerRecord.succeeded(): TimerRecord = copy(error = null, fail_count = 0)

private fun failure(record: TimerRecord, error: DataResult.Error): StepResult {
    syncStopOf(error.statusCode, error.message)?.let { return StepResult.Halt(it) }
    if (isPermanentRefusal(error.statusCode)) return StepResult.Refuse(record.copy(refused = true, error = error.message))
    return StepResult.Fail(record.copy(fail_count = record.fail_count + 1, error = error.message))
}

private suspend fun perform(step: TimerStep, record: TimerRecord, api: TimerApi): StepResult =
    when (step) {
        TimerStep.Wait -> StepResult.Continue(record)
        TimerStep.DropLocal -> StepResult.Finish(record)
        TimerStep.Settle -> StepResult.Finish(record.succeeded().copy(server_done = true))
        is TimerStep.Delete ->
            when (val result = api.delete(step.serverId)) {
                is DataResult.Success -> StepResult.Finish(record.succeeded())
                is DataResult.Error ->
                    if (isPermanentRefusal(result.statusCode)) StepResult.Finish(record.succeeded()) else failure(record, result)
            }
        TimerStep.Start ->
            when (val result = api.start(record.id, record.activity_type, timerIso(record.start_millis), record.timer_id)) {
                is DataResult.Success -> StepResult.Continue(record.succeeded().copy(server_id = result.data.id ?: record.id))
                is DataResult.Error ->
                    if (result.statusCode == 409) StepResult.Finish(record.copy(discarded = true)) else failure(record, result)
            }
        TimerStep.Create ->
            when (val result = api.create(record.id, record.activity_type, timerIso(record.start_millis), record.end_millis?.let(::timerIso), record.timer_id)) {
                is DataResult.Success -> {
                    val serverId = result.data.id ?: record.id
                    if (!record.single_tap && result.data.endTime == null) {
                        // An earlier start reached the server and it answered with that running activity: stop it next.
                        StepResult.Continue(record.succeeded().copy(server_id = serverId))
                    } else {
                        StepResult.Finish(record.succeeded().copy(server_id = serverId, server_done = true))
                    }
                }
                is DataResult.Error ->
                    if (result.statusCode == 409) StepResult.Finish(record.copy(discarded = true)) else failure(record, result)
            }
        is TimerStep.Stop ->
            when (val result = api.stop(step.serverId, timerIso(step.endMillis))) {
                is DataResult.Success -> StepResult.Finish(record.succeeded().copy(server_done = true))
                is DataResult.Error ->
                    if (result.statusCode == 404) StepResult.Finish(record.copy(discarded = true)) else failure(record, result)
            }
    }

/**
 * One pass over [records] in order, bringing each to the server:
 * - discarded: dropped if no create was attempted or the server refused it, else deleted (a 404, or any other
 *   permanent refusal of the delete, counts as done);
 * - single-tap log: created as a point;
 * - running: started, with its timer (a 409 means it was discarded elsewhere and it is dropped); not before its
 *   start sound, [now]: a run in its count-in waits;
 * - stopped and never sent: created whole, with its end;
 * - stopped and started on the server: stopped (a 404 means it was deleted elsewhere and it is dropped).
 *
 * [TimerRecord.create_attempted] is reported through [onStep] before the create goes out, and every other change
 * after its request, so the caller stores each as it happens. A permanent refusal marks the record refused and
 * the pass goes on; a transient failure, a refused token or a read-only account ends it.
 */
suspend fun syncTimers(
    records: List<TimerRecord>,
    api: TimerApi,
    now: Long = System.currentTimeMillis(),
    onStep: (TimerSyncStep) -> Unit = {},
): TimerSyncResult {
    val kept = mutableListOf<TimerRecord>()
    val finished = mutableListOf<TimerRecord>()
    for ((index, original) in records.withIndex()) {
        var record = original
        while (true) {
            val step = nextTimerStep(record, now)
            if (step == TimerStep.Wait) {
                kept += record
                break
            }
            if ((step == TimerStep.Start || step == TimerStep.Create) && !record.create_attempted) {
                record = record.copy(create_attempted = true)
                onStep(TimerSyncStep.Saved(record))
            }
            when (val result = perform(step, record, api)) {
                is StepResult.Continue -> {
                    record = result.record
                    onStep(TimerSyncStep.Saved(record))
                }
                is StepResult.Finish -> {
                    finished += result.record
                    onStep(TimerSyncStep.Finished(result.record))
                    break
                }
                is StepResult.Refuse -> {
                    kept += result.record
                    onStep(TimerSyncStep.Saved(result.record))
                    break
                }
                is StepResult.Fail -> {
                    onStep(TimerSyncStep.Saved(result.record))
                    return TimerSyncResult(kept + result.record + records.drop(index + 1), finished, retry = true)
                }
                is StepResult.Halt ->
                    return TimerSyncResult(kept + record + records.drop(index + 1), finished, stop = result.stop)
            }
        }
    }
    return TimerSyncResult(kept, finished)
}

/**
 * [synced]'s sync state on the stored [current], which may have changed meanwhile (stopped, discarded): the
 * user's fields stay as stored.
 */
fun mergeSyncedFields(current: TimerRecord, synced: TimerRecord): TimerRecord =
    current.copy(
        create_attempted = current.create_attempted || synced.create_attempted,
        server_id = synced.server_id ?: current.server_id,
        server_done = current.server_done || synced.server_done,
        error = synced.error,
        refused = synced.refused,
        fail_count = synced.fail_count,
    )

/** The local list after comparing it with the server's running activities. */
data class TimerReconcile(
    val records: List<TimerRecord>,
    val cleared: List<TimerRecord>,
    val adopted: List<TimerRecord>,
)

/**
 * Clears each local running record the server no longer lists as running (stopped or discarded elsewhere), and
 * gives each idle timer widget the newest running activity of one of its types that no record or last result
 * tracks yet. Only the records in [startedBefore], those already started on the server when [running] was
 * fetched, can be cleared: a start that landed after the fetch is missing from it. A run whose widget is not among
 * [configs], since it was removed while another account was signed in, goes to such a widget as it is.
 */
fun reconcileTimers(
    records: List<TimerRecord>,
    lasts: Collection<TimerRecord>,
    configs: List<TimerWidgetConfig>,
    running: List<TimerActivity>,
    startedBefore: Set<String> = startedTimerIds(records),
): TimerReconcile {
    val runningIds = running.mapNotNull { it.id }.toSet()
    val (cleared, kept) =
        records.partition {
            it.isRunning && !it.refused && it.id in startedBefore && it.server_id != null && it.server_id !in runningIds
        }
    val stranded = kept.filter { run -> run.isRunning && !run.refused && configs.none { it.widget_id == run.widget_id } }
    val tracked = (records - stranded.toSet() + lasts).flatMap { listOfNotNull(it.id, it.server_id) }.toMutableSet()
    val adopted = mutableListOf<TimerRecord>()
    for (config in configs) {
        if (config.single_tap) continue
        if ((kept + adopted).any { it.widget_id == config.widget_id && it.isRunning }) continue
        val candidate =
            running
                .mapNotNull { activity ->
                    val id = activity.id ?: return@mapNotNull null
                    val start = parseTimerInstant(activity.startTime) ?: return@mapNotNull null
                    if (id in tracked || activity.activityType !in config.activity_types) null else Triple(id, activity, start)
                }.maxByOrNull { it.third } ?: continue
        val (id, activity, start) = candidate
        adopted +=
            stranded.find { it.sendId == id }?.copy(widget_id = config.widget_id) ?: TimerRecord(
                id = id,
                widget_id = config.widget_id,
                activity_type = activity.activityType,
                start_millis = start,
                create_attempted = true,
                server_id = id,
            )
        tracked += id
    }
    val moved = adopted.map { it.id }.toSet()
    return TimerReconcile(kept.filterNot { it.id in moved } + adopted, cleared.map { it.copy(discarded = true) }, adopted)
}

/** The earliest start sound of a run held in its count-in at [now], when the sync must run again; or null. */
fun nextHeldStart(records: List<TimerRecord>, now: Long): Long? =
    records.filter { it.server_id == null && it.isCountingIn(now) }.minOfOrNull { it.start_millis }

/** The ids of the [records] the server has started, for [reconcileTimers]. */
fun startedTimerIds(records: List<TimerRecord>): Set<String> = records.filter { it.server_id != null }.map { it.id }.toSet()

/** The finished activities among [activities] as spans; running ones and points have no end and are left out. */
fun timerSpans(activities: List<TimerActivity>): List<TimerSpan> =
    activities.mapNotNull { activity ->
        val end = activity.endTime?.let(::parseTimerInstant) ?: return@mapNotNull null
        val start = parseTimerInstant(activity.startTime) ?: return@mapNotNull null
        TimerSpan(activity.activityType, start, end)
    }
