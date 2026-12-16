import type { StartActivityBody, StopActivityBody, Timer, TimerCue } from '@aurboda/api-spec'

import { describe, expect, test } from 'vitest'

import type { TimerAudioRun, TimerRunSounds } from './timerAudio'

import { createTimerRunner, isPermanentStartError, retryDelayMs } from './timerRun'

const TIMER_ID = '0b9f3c1e-2a4d-4e5f-8a6b-7c8d9e0f1a2b'
const ACTIVITY_ID = '6f1c3b2a-4d5e-4f60-8a7b-9c0d1e2f3a4b'
const T0 = Date.parse('2026-12-16T08:00:00Z')

const sit = (over: Partial<Timer> = {}): Timer => ({
  at_length: 'stop',
  bells: [{ every_s: 120, sound: { sound: 'gong', strikes: 1 } }],
  count_in_s: 10,
  count_in_ticks: false,
  end_sound: { sound: 'bell', strikes: 3 },
  id: TIMER_ID,
  length_s: 720,
  start_sound: { sound: 'gong', strikes: 1 },
  vibrate: false,
  ...over,
})

const flush = () => new Promise((resolve) => setTimeout(resolve, 0))

/**
 * A runner on a fake clock: `advance` runs the timers that fall due, `jump` moves the clock without running
 * them (a throttled tab), and requests answer as told; a promise answers when it settles. With `native`, the
 * device plays whole runs (the Android app's player).
 */
const setup = ({ native }: { native?: (run: TimerAudioRun) => TimerRunSounds | undefined } = {}) => {
  let now = T0
  let pending: { at: number; id: number; run: () => void }[] = []
  let nextHandle = 1
  const calls = {
    awake: 0,
    cancelled: 0,
    changed: 0,
    discards: [] as string[],
    released: 0,
    scheduled: [] as { cues: TimerCue[]; startSoundAtMs: number }[],
    starts: [] as StartActivityBody[],
    stops: [] as { body: StopActivityBody; id: string }[],
  }
  const answers = { start: [] as unknown[] }
  const runner = createTimerRunner({
    audio: {
      playRun: native,
      schedule: (cues, startSoundAtMs) => {
        calls.scheduled.push({ cues, startSoundAtMs })
        return () => calls.cancelled++
      },
      unlock: () => undefined,
    },
    clearTimer: (handle) => {
      pending = pending.filter((p) => p.id !== handle)
    },
    discardActivity: async (id) => {
      calls.discards.push(id)
    },
    keepAwake: () => {
      calls.awake++
      return () => calls.released++
    },
    newId: () => ACTIVITY_ID,
    now: () => now,
    onChanged: () => calls.changed++,
    setTimer: (run, ms) => {
      const id = nextHandle++
      pending.push({ at: now + ms, id, run })
      return id
    },
    startActivity: async (body) => {
      calls.starts.push(body)
      const answer = answers.start.shift()
      if (answer instanceof Promise) return answer
      if (answer instanceof Error || (answer && typeof answer === 'object' && 'response' in answer)) {
        throw answer
      }
      return { success: true }
    },
    stopActivity: async (id, body) => {
      calls.stops.push({ body, id })
    },
  })
  const advance = async (ms: number) => {
    const until = now + ms
    for (;;) {
      const due = pending.filter((p) => p.at <= until).sort((a, b) => a.at - b.at)[0]
      if (!due) break
      pending = pending.filter((p) => p !== due)
      now = due.at
      due.run()
      await flush()
    }
    now = until
  }
  const jump = (ms: number) => {
    now += ms
  }
  return { advance, answers, calls, jump, runner }
}

/** A start request that answers when told to. */
const deferred = () => {
  let resolve: (value: unknown) => void = () => undefined
  let reject: (error: unknown) => void = () => undefined
  const promise = new Promise((res, rej) => {
    resolve = res
    reject = rej
  })
  return { promise, reject, resolve }
}

describe('a run', () => {
  test('schedules every cue at once and starts the activity when the start sound plays', async () => {
    const { advance, calls, runner } = setup()
    expect(runner.start({ activity_type: 'meditation', fields: { title: 'Sit' }, timer: sit() })).toBe(true)

    expect(calls.scheduled).toHaveLength(1)
    expect(calls.scheduled[0]?.startSoundAtMs).toBe(T0 + 10_000)
    expect(calls.scheduled[0]?.cues.map((c) => c.at_s)).toEqual([
      0, 120, 240, 360, 480, 600, 720, 721.4, 722.8,
    ])
    expect(calls.awake).toBe(1)
    expect(runner.run.value).toMatchObject({ count_in_started_at: T0, started: false })

    await advance(9_999)
    expect(calls.starts).toEqual([])

    await advance(1)
    expect(calls.starts).toEqual([
      {
        activity_type: 'meditation',
        id: ACTIVITY_ID,
        start_time: new Date(T0 + 10_000).toISOString(),
        timer_id: TIMER_ID,
        title: 'Sit',
      },
    ])
    expect(runner.run.value?.started).toBe(true)
    expect(calls.changed).toBe(1)
  })

  test('only one run plays at a time', () => {
    const { runner } = setup()
    runner.start({ activity_type: 'meditation', timer: sit() })
    expect(runner.start({ activity_type: 'yoga', timer: sit() })).toBe(false)
    expect(runner.run.value?.activity_type).toBe('meditation')
  })

  test('a cancel in the count-in stops the sounds and logs nothing', async () => {
    const { advance, calls, runner } = setup()
    runner.start({ activity_type: 'meditation', timer: sit() })
    await advance(5_000)

    runner.cancel()
    await advance(60_000)

    expect(runner.run.value).toBeNull()
    expect(calls.cancelled).toBe(1)
    expect(calls.released).toBe(1)
    expect(calls.starts).toEqual([])
  })

  test('stops the activity at exactly start + length, letting the end sound ring out', async () => {
    const { advance, calls, runner } = setup()
    runner.start({ activity_type: 'meditation', timer: sit() })

    await advance(10_000 + 719_000)
    expect(calls.stops).toEqual([])

    await advance(1_000)
    expect(calls.stops).toEqual([
      { body: { end_time: new Date(T0 + 10_000 + 720_000).toISOString() }, id: ACTIVITY_ID },
    ])
    expect(runner.run.value).toBeNull()
    expect(calls.cancelled).toBe(0)
    expect(calls.released).toBe(1)
  })

  test('keeps counting past the length when asked', async () => {
    const { advance, calls, runner } = setup()
    runner.start({ activity_type: 'meditation', timer: sit({ at_length: 'keep_going' }) })

    await advance(10_000 + 900_000)

    expect(calls.stops).toEqual([])
    expect(runner.run.value?.started).toBe(true)
  })

  test('a stop after the start stops the activity now and silences the run', async () => {
    const { advance, calls, runner } = setup()
    runner.start({ activity_type: 'meditation', timer: sit() })
    await advance(70_000)

    await runner.stop()

    expect(calls.stops).toEqual([{ body: {}, id: ACTIVITY_ID }])
    expect(calls.cancelled).toBe(1)
    expect(runner.run.value).toBeNull()
    await advance(3_600_000)
    expect(calls.stops).toHaveLength(1)
  })

  test('a stop in the count-in logs nothing', async () => {
    const { advance, calls, runner } = setup()
    runner.start({ activity_type: 'meditation', timer: sit() })
    await advance(3_000)

    await runner.stop()
    await advance(60_000)

    expect(calls.stops).toEqual([])
    expect(calls.starts).toEqual([])
  })

  test('a discard deletes the activity', async () => {
    const { advance, calls, runner } = setup()
    runner.start({ activity_type: 'meditation', timer: sit() })
    await advance(20_000)

    await runner.discard()

    expect(calls.discards).toEqual([ACTIVITY_ID])
    expect(runner.run.value).toBeNull()
  })

  test('a stop or discard elsewhere releases the run without a request', async () => {
    const { advance, calls, runner } = setup()
    runner.start({ activity_type: 'meditation', timer: sit() })
    await advance(20_000)

    runner.release('someone-else')
    expect(runner.run.value).not.toBeNull()
    runner.release(ACTIVITY_ID)

    expect(runner.run.value).toBeNull()
    expect(calls.cancelled).toBe(1)
    await advance(3_600_000)
    expect(calls.stops).toEqual([])
  })
})

describe('a start that fails', () => {
  test('keeps sounding, shows the error and retries with the same id', async () => {
    const { advance, answers, calls, runner } = setup()
    answers.start.push(new Error('Network Error'))
    runner.start({ activity_type: 'meditation', timer: sit() })

    await advance(10_000)
    expect(runner.run.value).toMatchObject({ error: 'Network Error', started: false })
    expect(calls.cancelled).toBe(0)

    await advance(retryDelayMs(0))
    expect(calls.starts.map((s) => s.id)).toEqual([ACTIVITY_ID, ACTIVITY_ID])
    expect(runner.run.value).toMatchObject({ started: true })
    expect(runner.run.value?.error).toBeUndefined()
  })

  test('a stop due at the length waits for the start', async () => {
    const { advance, answers, calls, runner } = setup()
    answers.start.push(...Array.from({ length: 20 }, () => new Error('Network Error')))
    runner.start({ activity_type: 'meditation', timer: sit({ length_s: 30 }) })

    await advance(10_000 + 30_000)
    expect(calls.stops).toEqual([])

    answers.start.length = 0
    await advance(120_000)
    expect(calls.stops).toEqual([
      { body: { end_time: new Date(T0 + 40_000).toISOString() }, id: ACTIVITY_ID },
    ])
  })

  test('gives up when the id names a deleted activity', async () => {
    const { advance, answers, runner } = setup()
    answers.start.push({ response: { data: { error: 'deleted' }, status: 409 } })
    runner.start({ activity_type: 'meditation', timer: sit() })

    await advance(10_000)

    expect(runner.run.value).toBeNull()
  })

  test('backs off up to a minute', () => {
    expect([0, 1, 2, 3, 4, 5].map(retryDelayMs)).toEqual([5000, 10000, 20000, 40000, 60000, 60000])
  })
})

describe('resume', () => {
  test('schedules only the cues still ahead, from the activity start', async () => {
    const { advance, calls, runner } = setup()
    const start = new Date(T0 - 250_000)

    runner.resume({ activity_id: ACTIVITY_ID, activity_type: 'meditation', start_time: start, timer: sit() })

    expect(calls.scheduled[0]?.startSoundAtMs).toBe(start.getTime())
    expect(calls.scheduled[0]?.cues.map((c) => c.at_s)).toEqual([360, 480, 600, 720, 721.4, 722.8])
    expect(runner.run.value).toMatchObject({ activity_id: ACTIVITY_ID, started: true })

    await advance(470_000)
    expect(calls.stops).toEqual([
      { body: { end_time: new Date(start.getTime() + 720_000).toISOString() }, id: ACTIVITY_ID },
    ])
  })

  test('stops at once a timer already past its length', async () => {
    const { advance, calls, runner } = setup()
    runner.resume({
      activity_id: ACTIVITY_ID,
      activity_type: 'meditation',
      start_time: new Date(T0 - 900_000),
      timer: sit(),
    })

    await advance(0)

    expect(calls.stops).toHaveLength(1)
    expect(runner.run.value).toBeNull()
  })
})

describe('a stop or discard while the start is on its way', () => {
  test('a stop leaves the page at once and stops at that time once the start lands', async () => {
    const { advance, answers, calls, runner } = setup()
    const start = deferred()
    answers.start.push(start.promise)
    runner.start({ activity_type: 'meditation', timer: sit() })
    await advance(10_000 + 50_000)

    await runner.stop()
    expect(runner.run.value).toBeNull()
    expect(calls.cancelled).toBe(1)
    expect(calls.stops).toEqual([])

    await advance(30_000)
    start.resolve({ success: true })
    await flush()
    expect(calls.stops).toEqual([
      { body: { end_time: new Date(T0 + 60_000).toISOString() }, id: ACTIVITY_ID },
    ])
  })

  test('a stop while offline keeps retrying the start, then stops', async () => {
    const { advance, answers, calls, runner } = setup()
    answers.start.push(new Error('Network Error'), new Error('Network Error'))
    runner.start({ activity_type: 'meditation', timer: sit() })
    await advance(10_000)

    await runner.stop()
    expect(runner.run.value).toBeNull()

    await advance(retryDelayMs(0) + retryDelayMs(1))
    expect(calls.starts).toHaveLength(3)
    expect(calls.stops).toEqual([
      { body: { end_time: new Date(T0 + 10_000).toISOString() }, id: ACTIVITY_ID },
    ])
    await advance(3_600_000)
    expect(calls.starts).toHaveLength(3)
    expect(calls.stops).toHaveLength(1)
  })

  test('a stop after the length ends at the length', async () => {
    const { advance, answers, calls, runner } = setup()
    const start = deferred()
    answers.start.push(start.promise)
    runner.start({ activity_type: 'meditation', timer: sit({ length_s: 30 }) })
    await advance(10_000 + 40_000)

    await runner.stop()
    start.resolve({ success: true })
    await flush()

    expect(calls.stops).toEqual([
      { body: { end_time: new Date(T0 + 40_000).toISOString() }, id: ACTIVITY_ID },
    ])
  })

  test('a discard waits for the start, then deletes the activity', async () => {
    const { advance, answers, calls, runner } = setup()
    const start = deferred()
    answers.start.push(start.promise)
    runner.start({ activity_type: 'meditation', timer: sit() })
    await advance(10_000 + 5_000)

    await runner.discard()
    expect(runner.run.value).toBeNull()
    expect(calls.discards).toEqual([])

    start.resolve({ success: true })
    await flush()
    expect(calls.discards).toEqual([ACTIVITY_ID])
    expect(calls.stops).toEqual([])
  })

  test('a discard before any start was sent logs nothing', async () => {
    const { advance, calls, jump, runner } = setup()
    runner.start({ activity_type: 'meditation', timer: sit() })
    jump(15_000)

    await runner.discard()
    await advance(3_600_000)

    expect(runner.run.value).toBeNull()
    expect(calls.starts).toEqual([])
    expect(calls.discards).toEqual([])
  })

  test('a stop before any start was sent sends the start, then the stop', async () => {
    const { advance, calls, jump, runner } = setup()
    runner.start({ activity_type: 'meditation', timer: sit() })
    jump(15_000)

    await runner.stop()
    await advance(0)

    expect(calls.starts).toHaveLength(1)
    expect(calls.stops).toEqual([
      { body: { end_time: new Date(T0 + 15_000).toISOString() }, id: ACTIVITY_ID },
    ])
    await advance(3_600_000)
    expect(calls.starts).toHaveLength(1)
  })

  test('a start that fails for good after a stop sends nothing more', async () => {
    const { advance, answers, calls, runner } = setup()
    const start = deferred()
    answers.start.push(start.promise)
    runner.start({ activity_type: 'meditation', timer: sit() })
    await advance(20_000)

    await runner.stop()
    start.reject({ response: { data: { error: 'deleted' }, status: 409 } })
    await advance(3_600_000)

    expect(calls.starts).toHaveLength(1)
    expect(calls.stops).toEqual([])
  })
})

describe('a start the server refuses', () => {
  test('ends the run and says why, without retrying', async () => {
    const { advance, answers, calls, runner } = setup()
    answers.start.push({ response: { data: { error: 'Unknown timer' }, status: 400 } })
    runner.start({ activity_type: 'meditation', timer: sit() })

    await advance(10_000)

    expect(runner.run.value).toBeNull()
    expect(runner.failure.value).toBe('Unknown timer')
    expect(calls.cancelled).toBe(1)
    await advance(3_600_000)
    expect(calls.starts).toHaveLength(1)

    runner.start({ activity_type: 'meditation', timer: sit() })
    expect(runner.failure.value).toBeNull()
  })

  test('retries a timeout, a rate limit, a server error and a network error', () => {
    expect(isPermanentStartError({ response: { status: 400 } })).toBe(true)
    expect(isPermanentStartError({ response: { status: 404 } })).toBe(true)
    expect(isPermanentStartError({ response: { status: 408 } })).toBe(false)
    expect(isPermanentStartError({ response: { status: 429 } })).toBe(false)
    expect(isPermanentStartError({ response: { status: 503 } })).toBe(false)
    expect(isPermanentStartError(new Error('Network Error'))).toBe(false)
  })
})

describe("the device's own player", () => {
  const nativePlayer = () => {
    const played: TimerAudioRun[] = []
    const events: string[] = []
    const native = (run: TimerAudioRun): TimerRunSounds => {
      played.push(run)
      return {
        attach: (activityId) => events.push(`attach ${activityId}`),
        cancel: () => events.push('cancel'),
      }
    }
    return { events, native, played }
  }

  test('plays the whole run, attaches the started activity and is cancelled by a stop', async () => {
    const { events, native, played } = nativePlayer()
    const { advance, calls, runner } = setup({ native })
    runner.start({ activity_type: 'meditation', timer: sit() })

    expect(played).toEqual([
      {
        activity_type: 'meditation',
        count_in_from_ms: T0,
        run_id: ACTIVITY_ID,
        start_sound_at_ms: T0 + 10_000,
        timer: sit(),
      },
    ])
    expect(calls.scheduled).toEqual([])
    expect(calls.awake).toBe(0)
    expect(runner.run.value?.native).toBe(true)

    await advance(10_000)
    expect(events).toEqual([`attach ${ACTIVITY_ID}`])

    await advance(60_000)
    await runner.stop()
    expect(events).toEqual([`attach ${ACTIVITY_ID}`, 'cancel'])
  })

  test('lets the end ring out when it stops at the length', async () => {
    const { events, native } = nativePlayer()
    const { advance, calls, runner } = setup({ native })
    runner.start({ activity_type: 'meditation', timer: sit() })

    await advance(10_000 + 720_000)

    expect(calls.stops).toHaveLength(1)
    expect(events).toEqual([`attach ${ACTIVITY_ID}`])
  })

  test('attaches a resumed activity at once', () => {
    const { events, native, played } = nativePlayer()
    const { runner } = setup({ native })
    runner.resume({
      activity_id: ACTIVITY_ID,
      activity_type: 'meditation',
      start_time: new Date(T0 - 60_000),
      timer: sit(),
    })
    expect(played[0]?.start_sound_at_ms).toBe(T0 - 60_000)
    expect(events).toEqual([`attach ${ACTIVITY_ID}`])
  })

  test('the page plays the cues itself when the device will not', () => {
    const { calls, runner } = setup({ native: () => undefined })
    runner.start({ activity_type: 'meditation', timer: sit() })
    expect(calls.scheduled).toHaveLength(1)
    expect(calls.awake).toBe(1)
    expect(runner.run.value?.native).toBeUndefined()
  })
})
