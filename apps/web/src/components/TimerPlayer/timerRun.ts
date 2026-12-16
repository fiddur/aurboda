import { type StartActivityBody, type StopActivityBody, type Timer, timerCues } from '@aurboda/api-spec'
import { signal, type Signal } from '@preact/signals'

import type { TimerAudio, TimerRunSounds } from './timerAudio'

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
  /** The device's own player plays its sounds, with the screen off too. */
  native?: true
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
  /** Why the last run ended without being logged: a start the server refused. Cleared by the next start. */
  failure: Signal<string | null>
  /** Leaves the count-in: sounds stop and nothing is logged. */
  cancel: () => void
  /**
   * Discards the run's activity. Before its start has reached the server, the discard waits for it; before any
   * start was sent, nothing is logged.
   */
  discard: () => Promise<void>
  /** Drops the run of `activityId`, stopped or discarded elsewhere, without a request. */
  release: (activityId: string) => void
  /** Takes up a running activity of the timer after a reload: only the cues still ahead play. */
  resume: (input: { activity_id: string; activity_type: string; start_time: Date; timer: Timer }) => boolean
  /** Starts the count-in; the activity starts when the start sound plays. False while another run plays. */
  start: (input: { activity_type: string; fields?: TimerRunFields; timer: Timer }) => boolean
  /**
   * Stops the run's activity now (a stop in the count-in is a cancel). Before its start has reached the server,
   * the stop waits for it and then ends the activity at the time of the stop.
   */
  stop: () => Promise<void>
}

export const RETRY_BASE_MS = 5000
const RETRY_MAX_MS = 60_000

/** Seconds to wait before the `attempt`th retry of a start: 5, 10, 20, 40, then every 60. */
export const retryDelayMs = (attempt: number): number => Math.min(RETRY_MAX_MS, RETRY_BASE_MS * 2 ** attempt)

const errorStatus = (error: unknown): number | undefined =>
  (error as { response?: { status?: number } } | undefined)?.response?.status

/** A refusal that a retry cannot change: a 4xx other than a timeout (408) or a rate limit (429). */
export const isPermanentStartError = (error: unknown): boolean => {
  const status = errorStatus(error)
  return status !== undefined && status >= 400 && status < 500 && status !== 408 && status !== 429
}

const errorText = (error: unknown): string => {
  const data = (error as { response?: { data?: { error?: unknown } } } | undefined)?.response?.data
  if (typeof data?.error === 'string') return data.error
  return error instanceof Error ? error.message : 'Could not start the timer'
}

const stopsAtLength = (timer: Timer): boolean => timer.at_length === 'stop' && timer.length_s !== null

/** What waits for the start to reach the server: a stop at `at`, or a discard. */
type Ending = { at: number; kind: 'stop' } | { kind: 'discard' }

/** One run's sounds, timers and requests, kept until its last request is settled. */
interface RunState {
  awake?: () => void
  cancelSounds?: () => void
  /** Nothing more is sent for it. */
  done: boolean
  ending?: Ending
  lengthTimer?: unknown
  native?: TimerRunSounds
  run: TimerRun
  startAttempted: boolean
  startTimer?: unknown
  stopWhenStarted: boolean
}

/**
 * A runner holds one run at a time and drives its sounds, its start and its stop at the length. A run stopped or
 * discarded while its start is still on the way leaves the page at once and is settled once the start lands.
 */
export const createTimerRunner = (deps: TimerRunnerDeps): TimerRunner => {
  const run = signal<TimerRun | null>(null)
  const failure = signal<string | null>(null)
  let active: RunState | undefined

  const clear = (handle: unknown) => {
    if (handle !== undefined) deps.clearTimer(handle)
  }

  /** Stops its sounds (unless they should ring out) and lets the screen sleep. */
  const silence = (state: RunState, { keepSound = false }: { keepSound?: boolean } = {}) => {
    if (!keepSound) state.cancelSounds?.()
    state.cancelSounds = undefined
    state.awake?.()
    state.awake = undefined
  }

  /** Takes the run off the page; its requests may still go on. */
  const detach = (state: RunState) => {
    clear(state.lengthTimer)
    state.lengthTimer = undefined
    if (active === state) {
      active = undefined
      run.value = null
    }
  }

  const end = (state: RunState, options: { keepSound?: boolean } = {}) => {
    state.done = true
    clear(state.startTimer)
    state.startTimer = undefined
    silence(state, options)
    detach(state)
  }

  const update = (state: RunState, patch: Partial<TimerRun>) => {
    state.run = { ...state.run, ...patch }
    if (active === state) run.value = state.run
  }

  const lengthEnd = (state: RunState) => state.run.start_sound_at + (state.run.timer.length_s ?? 0) * 1000

  const sendStop = (state: RunState, endAt: number, keepSound: boolean) => {
    end(state, { keepSound })
    void deps
      .stopActivity(state.run.activity_id, { end_time: new Date(endAt).toISOString() })
      .catch(() => undefined)
      .finally(() => deps.onChanged?.())
  }

  const stopAtLength = (state: RunState) => {
    state.lengthTimer = undefined
    if (state.run.started) sendStop(state, lengthEnd(state), true)
    else state.stopWhenStarted = true
  }

  /** The start landed: ends what waited for it. */
  const settle = (state: RunState) => {
    const { ending } = state
    if (ending?.kind === 'discard') {
      end(state)
      void deps
        .discardActivity(state.run.activity_id)
        .catch(() => undefined)
        .finally(() => deps.onChanged?.())
      return
    }
    if (ending?.kind === 'stop') {
      const at = stopsAtLength(state.run.timer) ? Math.min(ending.at, lengthEnd(state)) : ending.at
      sendStop(state, at, false)
      return
    }
    if (state.stopWhenStarted) sendStop(state, lengthEnd(state), true)
  }

  const sendStart = (state: RunState, attempt: number) => {
    state.startTimer = undefined
    if (state.done) return
    state.startAttempted = true
    const { activity_id, activity_type, fields, start_sound_at, timer } = state.run
    deps
      .startActivity({
        activity_type,
        id: activity_id,
        start_time: new Date(start_sound_at).toISOString(),
        timer_id: timer.id,
        ...fields,
      })
      .then(() => {
        if (state.done) return
        update(state, { error: undefined, started: true })
        state.native?.attach(activity_id)
        deps.onChanged?.()
        settle(state)
      })
      .catch((error: unknown) => {
        if (state.done) return
        if (errorStatus(error) === 409) {
          end(state)
          return
        }
        if (isPermanentStartError(error)) {
          end(state)
          failure.value = errorText(error)
          return
        }
        update(state, { error: errorText(error) })
        state.startTimer = deps.setTimer(() => sendStart(state, attempt + 1), retryDelayMs(attempt))
      })
  }

  const begin = (next: TimerRun, cuesFrom: number): RunState => {
    const state: RunState = { done: false, run: next, startAttempted: false, stopWhenStarted: false }
    deps.audio.unlock()
    state.native = deps.audio.playRun?.({
      activity_type: next.activity_type,
      count_in_from_ms: next.count_in_started_at,
      run_id: next.activity_id,
      start_sound_at_ms: next.start_sound_at,
      timer: next.timer,
    })
    if (state.native) {
      // The app's player rings with the screen off: the screen need not stay on.
      state.cancelSounds = state.native.cancel
      state.run = { ...next, native: true }
    } else {
      const cues = timerCues(next.timer).filter((cue) => cue.at_s >= cuesFrom)
      state.cancelSounds = deps.audio.schedule(cues, next.start_sound_at, { vibrate: next.timer.vibrate })
      state.awake = deps.keepAwake()
    }
    active = state
    failure.value = null
    run.value = state.run
    if (stopsAtLength(next.timer)) {
      const at = lengthEnd(state)
      state.lengthTimer = deps.setTimer(() => stopAtLength(state), Math.max(0, at - deps.now()))
    }
    return state
  }

  const start: TimerRunner['start'] = ({ activity_type, fields = {}, timer }) => {
    if (active) return false
    const now = deps.now()
    const state = begin(
      {
        activity_id: deps.newId(),
        activity_type,
        count_in_started_at: now,
        fields,
        start_sound_at: now + timer.count_in_s * 1000,
        started: false,
        timer,
      },
      Number.NEGATIVE_INFINITY,
    )
    state.startTimer = deps.setTimer(() => sendStart(state, 0), timer.count_in_s * 1000)
    return true
  }

  const resume: TimerRunner['resume'] = ({ activity_id, activity_type, start_time, timer }) => {
    if (active) return false
    const start_sound_at = start_time.getTime()
    const elapsed_s = (deps.now() - start_sound_at) / 1000
    const state = begin(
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
    state.native?.attach(activity_id)
    return true
  }

  const cancel = () => {
    if (active) end(active)
  }

  /** A stop or discard with the start still on its way: the run leaves the page and waits for the start. */
  const deferEnding = (state: RunState, ending: Ending) => {
    state.ending = ending
    silence(state)
    detach(state)
    if (!state.startAttempted) {
      clear(state.startTimer)
      sendStart(state, 0)
    }
  }

  const stop = async () => {
    const state = active
    if (!state) return
    const now = deps.now()
    if (now < state.run.start_sound_at) {
      end(state)
      return
    }
    if (!state.run.started) {
      deferEnding(state, { at: now, kind: 'stop' })
      return
    }
    end(state)
    await deps.stopActivity(state.run.activity_id, {})
    deps.onChanged?.()
  }

  const discard = async () => {
    const state = active
    if (!state) return
    if (deps.now() < state.run.start_sound_at || !state.startAttempted) {
      end(state)
      return
    }
    if (!state.run.started) {
      deferEnding(state, { kind: 'discard' })
      return
    }
    end(state)
    await deps.discardActivity(state.run.activity_id)
    deps.onChanged?.()
  }

  const release = (activityId: string) => {
    if (active?.run.activity_id === activityId) end(active)
  }

  return { cancel, discard, failure, release, resume, run, start, stop }
}
