import { describe, expect, test } from 'vitest'

import { heartRateRecovery, longestSteadyMinutes, workoutEffortPoints } from './efforts.ts'

const start = new Date('2026-11-01T10:00:00Z')
const at = (seconds: number) => new Date(start.getTime() + seconds * 1000)

/** One bin per 10 seconds from the window start; null leaves a bin out. */
const series = (values: (number | null)[], spacingSeconds = 10): [Date, number][] =>
  values.flatMap((v, i) => (v === null ? [] : [[at(i * spacingSeconds), v] as [Date, number]]))

const repeat = (value: number | null, count: number): (number | null)[] =>
  Array.from({ length: count }, () => value)

const HARD = 160
const HOUR = 60 * 60_000
const STEADY = 120

describe('heartRateRecovery', () => {
  test('3 hard minutes then a fall gives the drop 60 seconds after the effort', () => {
    const bins = series([...repeat(170, 18), 160, 155, 150, 145, 140, 135, 130, 125])
    expect(heartRateRecovery(bins, start, HARD)).toBe(35)
  })

  test('fewer than 12 hard bins in a row give none', () => {
    const bins = series([...repeat(170, 11), ...repeat(120, 10)])
    expect(heartRateRecovery(bins, start, HARD)).toBeUndefined()
  })

  test('a missing bin inside the 2 minutes gives none', () => {
    const bins = series([...repeat(170, 6), null, ...repeat(170, 6), ...repeat(120, 10)])
    expect(heartRateRecovery(bins, start, HARD)).toBeUndefined()
  })

  test('the reading falls back to 70 seconds, then to 50 seconds', () => {
    const effort = repeat(170, 12)
    expect(heartRateRecovery(series([...effort, null, null, null, null, null, null, 130]), start, HARD)).toBe(
      40,
    )
    expect(heartRateRecovery(series([...effort, null, null, null, null, 140, null, null]), start, HARD)).toBe(
      30,
    )
    expect(heartRateRecovery(series([...effort, null, null, null, null, 140, 135, 130]), start, HARD)).toBe(
      35,
    )
  })

  test('no reading after the effort gives none', () => {
    expect(heartRateRecovery(series([...repeat(170, 12), 150, 140, 135]), start, HARD)).toBeUndefined()
  })

  test('the largest of several efforts wins', () => {
    const bins = series([...repeat(170, 12), ...repeat(150, 8), ...repeat(180, 12), ...repeat(130, 8)])
    expect(heartRateRecovery(bins, start, HARD)).toBe(50)
  })

  test('bins outside 30..230 bpm count as missing', () => {
    const glitch = series([...repeat(170, 6), 250, ...repeat(170, 5), ...repeat(120, 8)])
    expect(heartRateRecovery(glitch, start, HARD)).toBeUndefined()
    const lowAfter = series([...repeat(170, 12), null, null, null, null, 140, 20, 130])
    expect(heartRateRecovery(lowAfter, start, HARD)).toBe(40)
  })

  test('a workout never hard gives none', () => {
    expect(heartRateRecovery(series(repeat(140, 60)), start, HARD)).toBeUndefined()
    expect(heartRateRecovery([], start, HARD)).toBeUndefined()
  })

  test('a heart rate that rises after the effort gives none', () => {
    expect(heartRateRecovery(series([...repeat(170, 12), ...repeat(175, 8)]), start, HARD)).toBeUndefined()
  })
})

const minutes = (perMinute: (number | null)[]): [Date, number][] =>
  perMinute.flatMap((v, m) =>
    v === null ? [] : repeat(v, 6).map((bpm, i) => [at(m * 60 + i * 10), bpm as number] as [Date, number]),
  )

describe('longestSteadyMinutes', () => {
  test('25 minutes in a row give 25', () => {
    expect(longestSteadyMinutes(minutes([100, ...repeat(130, 25), 100]), start, STEADY, HOUR)).toBe(25)
  })

  test('one minute below is bridged, two are not', () => {
    expect(
      longestSteadyMinutes(minutes([...repeat(130, 8), 100, ...repeat(130, 8)]), start, STEADY, HOUR),
    ).toBe(17)
    expect(
      longestSteadyMinutes(minutes([...repeat(130, 8), null, ...repeat(130, 8)]), start, STEADY, HOUR),
    ).toBe(17)
    expect(
      longestSteadyMinutes(minutes([...repeat(130, 12), 100, 100, ...repeat(130, 8)]), start, STEADY, HOUR),
    ).toBe(12)
  })

  test('a dip at an end is not counted', () => {
    expect(longestSteadyMinutes(minutes([...repeat(130, 12), 100]), start, STEADY, HOUR)).toBe(12)
    expect(longestSteadyMinutes(minutes([100, ...repeat(130, 12)]), start, STEADY, HOUR)).toBe(12)
  })

  test('9 minutes give none', () => {
    expect(longestSteadyMinutes(minutes(repeat(130, 9)), start, STEADY, HOUR)).toBeUndefined()
  })

  test('the minute average counts, not single bins', () => {
    const bins = series(repeat(130, 60).map((v, i) => (i % 6 === 0 ? 100 : v)))
    expect(longestSteadyMinutes(bins, start, STEADY, HOUR)).toBe(10)
  })

  test('only whole minutes of the session count', () => {
    const throughout = series(repeat(130, 6 * 40))
    expect(longestSteadyMinutes(throughout, start, STEADY, 33 * 60_000 + 20_000)).toBe(33)
    expect(longestSteadyMinutes(throughout, start, STEADY, 33 * 60_000)).toBe(33)
  })

  test('steady heart rate in the 90 seconds after the session adds nothing', () => {
    const withTail = series([...repeat(130, 6 * 20), ...repeat(130, 9)])
    expect(longestSteadyMinutes(withTail, start, STEADY, 20 * 60_000)).toBe(20)
  })

  test('samples every 15 seconds and one a minute both work', () => {
    expect(longestSteadyMinutes(series(repeat(130, 4 * 20), 15), start, STEADY, HOUR)).toBe(20)
    expect(longestSteadyMinutes(series(repeat(130, 20), 60), start, STEADY, HOUR)).toBe(20)
  })
})

describe('workoutEffortPoints', () => {
  const rules = { hard_bpm: HARD, steady_bpm: STEADY }
  const hardThenSteady = series([...repeat(170, 12), ...repeat(130, 6 * 15)])

  test('gives both metrics at the workout start', () => {
    expect(
      workoutEffortPoints(
        [{ end_time: at(3600), endurance: true, start_time: start }],
        [hardThenSteady],
        rules,
      ),
    ).toEqual([
      { metric: 'heart_rate_recovery', source: 'workout_heart_rate', time: start, unit: 'bpm', value: 40 },
      {
        metric: 'longest_steady_effort',
        source: 'workout_heart_rate',
        time: start,
        unit: 'min',
        value: 17,
      },
    ])
  })

  test('of two workouts with the same start, the larger value is kept', () => {
    const shorter = series([...repeat(170, 12), ...repeat(150, 6 * 10)])
    const points = workoutEffortPoints(
      [
        { end_time: at(3600), endurance: true, start_time: start },
        { end_time: at(3600), endurance: true, start_time: start },
      ],
      [shorter, hardThenSteady],
      rules,
    )
    expect(points.map((p) => [p.metric, p.value])).toEqual([
      ['heart_rate_recovery', 40],
      ['longest_steady_effort', 17],
    ])
  })

  test('the steady effort ends with the workout, the heart rate after it is not counted', () => {
    const steadyWithTail = series(repeat(130, Math.ceil((2000 + 90) / 10)))
    const points = workoutEffortPoints(
      [{ end_time: at(2000), endurance: true, start_time: start }],
      [steadyWithTail],
      rules,
    )
    expect(points.find((p) => p.metric === 'longest_steady_effort')?.value).toBe(33)
  })

  test('a workout that is not an endurance workout gives the recovery only', () => {
    const points = workoutEffortPoints(
      [{ end_time: at(3600), endurance: false, start_time: start }],
      [hardThenSteady],
      rules,
    )
    expect(points.map((p) => [p.metric, p.value])).toEqual([['heart_rate_recovery', 40]])
  })

  test('a workout without an end is skipped', () => {
    expect(workoutEffortPoints([{ endurance: true, start_time: start }], [hardThenSteady], rules)).toEqual([])
  })
})
