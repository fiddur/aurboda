import { describe, expect, test } from 'vitest'

import {
  breakdownOfTimeline,
  breakdownOfTotals,
  judgeHrv,
  judgeSleepStages,
  PLAUSIBILITY_LIMITS,
  withoutStageSplit,
} from './plausibility.ts'

const MIN = 60_000
const START = Date.parse('2026-12-01T22:00:00Z')

/** Consecutive stage entries from START, each `[stage, minutes]`. */
const timeline = (...entries: [number, number][]) => {
  let at = START
  return entries.map(([stage, minutes]) => {
    const startTime = new Date(at).toISOString()
    at += minutes * MIN
    return { endTime: new Date(at).toISOString(), stage, startTime }
  })
}

describe('PLAUSIBILITY_LIMITS', () => {
  test('match the table in docs/health-connect.md#plausibility-limits', () => {
    expect(PLAUSIBILITY_LIMITS).toEqual({
      hrv_rmssd: { max_ms: 300, min_ms: 1 },
      hrv_sdnn: { max_ms: 300, min_ms: 1 },
      sleep_stages: { max_deep_share: 0.5, min_asleep_minutes: 180 },
    })
  })
})

describe('judgeHrv', () => {
  test.each([1, 40, 300])('%d ms passes', (ms) => {
    expect(judgeHrv('hrv_rmssd', ms)).toBeNull()
    expect(judgeHrv('hrv_sdnn', ms)).toBeNull()
  })

  test('below 1 ms is rejected with the lower bound', () => {
    expect(judgeHrv('hrv_rmssd', 0.99)).toEqual({ kind: 'hrv_rmssd', limit: 1, value: 0.99 })
  })

  test('above 300 ms is rejected with the upper bound', () => {
    expect(judgeHrv('hrv_sdnn', 300.01)).toEqual({ kind: 'hrv_sdnn', limit: 300, value: 300.01 })
  })

  test.each([Number.NaN, Number.POSITIVE_INFINITY, Number.NEGATIVE_INFINITY])('%d is not judged', (ms) => {
    expect(judgeHrv('hrv_rmssd', ms)).toBeNull()
  })
})

describe('judgeSleepStages', () => {
  test('exactly half deep passes', () => {
    expect(judgeSleepStages({ asleep_ms: 400 * MIN, deep_ms: 200 * MIN })).toBeNull()
  })

  test('just over half deep is rejected with the share and the limit', () => {
    expect(judgeSleepStages({ asleep_ms: 1000 * MIN, deep_ms: 501 * MIN })).toEqual({
      kind: 'sleep_stages',
      limit: 0.5,
      value: 0.501,
    })
  })

  test('under 180 minutes asleep is not judged', () => {
    expect(judgeSleepStages({ asleep_ms: 179 * MIN, deep_ms: 161 * MIN })).toBeNull()
  })

  test('180 minutes asleep at 51 % is rejected', () => {
    expect(judgeSleepStages({ asleep_ms: 180 * MIN, deep_ms: 0.51 * 180 * MIN })?.kind).toBe('sleep_stages')
  })
})

describe('breakdownOfTimeline', () => {
  test('counts light, deep, REM and plain sleeping as asleep', () => {
    expect(breakdownOfTimeline(timeline([4, 60], [5, 90], [6, 30], [2, 20]))).toEqual({
      asleep_ms: 200 * MIN,
      deep_ms: 90 * MIN,
    })
  })

  test('an all-sleeping night has no deep sleep', () => {
    expect(breakdownOfTimeline(timeline([2, 400]))).toEqual({ asleep_ms: 400 * MIN, deep_ms: 0 })
  })

  test('awake, out of bed, awake in bed and unknown are not asleep', () => {
    expect(breakdownOfTimeline(timeline([1, 30], [3, 10], [7, 15], [0, 5], [5, 60]))).toEqual({
      asleep_ms: 60 * MIN,
      deep_ms: 60 * MIN,
    })
    expect(breakdownOfTimeline(timeline([1, 30], [3, 10]))).toBeNull()
  })

  test('skips malformed entries', () => {
    expect(
      breakdownOfTimeline([
        null,
        'deep',
        { stage: 5 },
        { endTime: 'not a time', stage: 5, startTime: '2026-12-01T22:00:00Z' },
        { endTime: '2026-12-01T22:00:00Z', stage: 5, startTime: '2026-12-01T23:00:00Z' },
        { endTime: '2026-12-01T23:00:00Z', stage: '5', startTime: '2026-12-01T22:00:00Z' },
        ...timeline([4, 60]),
      ]),
    ).toEqual({ asleep_ms: 60 * MIN, deep_ms: 0 })
  })

  test('is null for anything but an array', () => {
    expect(breakdownOfTimeline(undefined)).toBeNull()
    expect(breakdownOfTimeline({})).toBeNull()
    expect(breakdownOfTimeline([])).toBeNull()
  })
})

describe('breakdownOfTotals', () => {
  test('a VeryFit night of about 25 % deep passes', () => {
    const breakdown = breakdownOfTotals({
      deep_sleep_seconds: 6600,
      light_sleep_seconds: 16800,
      rem_sleep_seconds: 3360,
    })
    expect(breakdown).toEqual({ asleep_ms: 26_760_000, deep_ms: 6_600_000 })
    expect(breakdown && judgeSleepStages(breakdown)).toBeNull()
  })

  test('a night mostly deep is rejected', () => {
    const breakdown = breakdownOfTotals({ deep_sleep_seconds: 18000, light_sleep_seconds: 7200 })
    expect(breakdown && judgeSleepStages(breakdown)).toMatchObject({
      kind: 'sleep_stages',
      value: 18000 / 25200,
    })
  })

  test('is null without a deep total', () => {
    expect(breakdownOfTotals({ light_sleep_seconds: 7200 })).toBeNull()
    expect(breakdownOfTotals({ deep_sleep_seconds: Number.NaN })).toBeNull()
  })
})

describe('withoutStageSplit', () => {
  test('turns light, deep and REM into sleeping and leaves the rest', () => {
    const stages = [...timeline([1, 10], [4, 20], [5, 30], [6, 40], [2, 5], [3, 5], [7, 5]), 'odd']
    expect(
      withoutStageSplit(stages).map((s) => (typeof s === 'string' ? s : (s as { stage: number }).stage)),
    ).toEqual([1, 2, 2, 2, 2, 3, 7, 'odd'])
    expect(withoutStageSplit(stages)[1]).toEqual({ ...(stages[1] as object), stage: 2 })
  })
})
