import { type StartActivityBody, type StopActivityBody, type Timer, timerCues } from '@aurboda/api-spec'
import { signal, type Signal } from '@preact/signals'

import type { TimerAudio } from './timerAudio'

/** What the activity starts with besides its type and timer: the Add page's form. */
export interface TimerRunFields {
  data?: Record<string, unknown>
  notes?: string
  people?: string[]
  title?: string
}

/** The one run playing on this page. Times are epoch ms. */
export interface TimerRun {
  activity_id: string
  activity_type: string
  count_in_started_at: number
  error?: string
  fields: TimerRunFields
  /** The activity's start reached the server. */
  started: boolean
  start_sound_at: number
  timer: Timer
}

export interface TimerRunnerDeps {
  audio: TimerAudio
  clearTimer: (handle: unknown) => void
  discardActivity: (id: string) => Promise<unknown>
  keepAwake: () => () => void
  newId: () => string
  now: () => number
  /** After the activity was started or stopped, so the views that show it refresh. */
  onChanged?: () => void
  setTimer: (run: () => void, ms: number) => unknown
  startActivity: (body: StartActivityBody) => Promise<unknown>
  stopActivity: (id: string, body: StopActivityBody) => Promise<unknown>
}

export interface TimerRunner {
  run: Signal<TimerRun | null>
  /** Leaves the count-in: sounds stop and nothing is logged. */
  cancel: () => void
  /** Discards the run's activity. */
  discard: () => Promise<void>
  /** Drops the run of `activityId`, stopped or discarded elsewhere, without a request. */
  release: (activityId: string) => void
  /** Takes up a running activity of the timer after a reload: only the cues still ahead play. */
  resume: (input: { activity_id: string; activity_type: string; start_time: Date; timer: Timer }) => boolean
  /** Starts the count-in; the activity starts when the start sound plays. False while another run plays. */
  start: (input: { activity_type: string; fields?: TimerRunFields; timer: Timer }) => boolean
  /** Stops the run's activity now (a stop in the count-in is a cancel). */
  stop: () => Promise<void>
}

export const RETRY_BASE_MS = 5000
const RETRY_MAX_MS = 60_000

/** Seconds to wait before the `attempt`th retry of a start: 5, 10, 20, 40, then every 60. */
export const retryDelayMs = (attempt: number): number => Math.min(RETRY_MAX_MS, RETRY_BASE_MS * 2 ** attempt)

const errorStatus = (error: unknown): number | undefined =>
  (error as { response?: { status?: number } } | undefined)?.response?.status

const errorText = (error: unknown): string => {
  const data = (error as { response?: { data?: { error?: unknown } } } | undefined)?.response?.data
  if (typeof data?.error === 'string') return data.error
  return error instanceof Error ? error.message : 'Could not start the timer'
}

const stopsAtLength = (timer: Timer): boolean => timer.at_length === 'stop' && timer.length_s !== null

/** A runner holds one run at a time and drives its sounds, its start and its stop at the length. */
export const createTimerRunner = (deps: TimerRunnerDeps): TimerRunner => {
  const run = signal<TimerRun | null>(null)
  let cancelAudio: (() => void) | undefined
  let releaseAwake: (() => void) | undefined
  let timers: unknown[] = []
  let stopWhenStarted = false

  const clearTimers = () => {
    for (const handle of timers) deps.clearTimer(handle)
    timers = []
  }

  const teardown = ({ keepSound = false }: { keepSound?: boolean } = {}) => {
    clearTimers()
    if (!keepSound) cancelAudio?.()
    cancelAudio = undefined
    releaseAwake?.()
    releaseAwake = undefined
    stopWhenStarted = false
    run.value = null
  }

  const isCurrent = (id: string) => run.value?.activity_id === id

  const sendStop = (current: TimerRun) => {
    const end = current.start_sound_at + (current.timer.length_s ?? 0) * 1000
    teardown({ keepSound: true })
    void deps
      .stopActivity(current.activity_id, { end_time: new Date(end).toISOString() })
      .catch(() => undefined)
      .finally(() => deps.onChanged?.())
  }

  const stopAtLength = () => {
    const current = run.value
    if (!current) return
    if (current.started) sendStop(current)
    else stopWhenStarted = true
  }

  const sendStart = (attempt: number) => {
    const current = run.value
    if (!current) return
    const { activity_id, activity_type, fields, start_sound_at, timer } = current
    deps
      .startActivity({
        activity_type,
        id: activity_id,
        start_time: new Date(start_sound_at).toISOString(),
        timer_id: timer.id,
        ...fields,
      })
      .then(() => {
        if (!isCurrent(activity_id)) return
        run.value = { ...run.value!, error: undefined, started: true }
        deps.onChanged?.()
        if (stopWhenStarted) sendStop(run.value)
      })
      .catch((error: unknown) => {
        if (!isCurrent(activity_id)) return
        if (errorStatus(error) === 409) {
          teardown()
          return
        }
        run.value = { ...run.value!, error: errorText(error) }
        timers.push(deps.setTimer(() => sendStart(attempt + 1), retryDelayMs(attempt)))
      })
  }

  const begin = (next: TimerRun, cuesFrom: number) => {
    deps.audio.unlock()
    const cues = timerCues(next.timer).filter((cue) => cue.at_s >= cuesFrom)
    cancelAudio = deps.audio.schedule(cues, next.start_sound_at, { vibrate: next.timer.vibrate })
    releaseAwake = deps.keepAwake()
    run.value = next
    if (stopsAtLength(next.timer)) {
      const at = next.start_sound_at + next.timer.length_s! * 1000
      timers.push(deps.setTimer(stopAtLength, Math.max(0, at - deps.now())))
    }
  }

  const start: TimerRunner['start'] = ({ activity_type, fields = {}, timer }) => {
    if (run.value) return false
    const now = deps.now()
    const next: TimerRun = {
      activity_id: deps.newId(),
      activity_type,
      count_in_started_at: now,
      fields,
      start_sound_at: now + timer.count_in_s * 1000,
      started: false,
      timer,
    }
    begin(next, Number.NEGATIVE_INFINITY)
    timers.push(deps.setTimer(() => sendStart(0), timer.count_in_s * 1000))
    return true
  }

  const resume: TimerRunner['resume'] = ({ activity_id, activity_type, start_time, timer }) => {
    if (run.value) return false
    const start_sound_at = start_time.getTime()
    const elapsed_s = (deps.now() - start_sound_at) / 1000
    begin(
      {
        activity_id,
        activity_type,
        count_in_started_at: start_sound_at - timer.count_in_s * 1000,
        fields: {},
        start_sound_at,
        started: true,
        timer,
      },
      elapsed_s,
    )
    return true
  }

  const cancel = () => {
    if (run.value) teardown()
  }

  const stop = async () => {
    const current = run.value
    if (!current) return
    teardown()
    if (deps.now() < current.start_sound_at) return
    await deps.stopActivity(current.activity_id, {})
    deps.onChanged?.()
  }

  const discard = async () => {
    const current = run.value
    if (!current) return
    teardown()
    if (deps.now() < current.start_sound_at) return
    await deps.discardActivity(current.activity_id)
    deps.onChanged?.()
  }

  const release = (activityId: string) => {
    if (isCurrent(activityId)) teardown()
  }

  return { cancel, discard, release, resume, run, start, stop }
}
