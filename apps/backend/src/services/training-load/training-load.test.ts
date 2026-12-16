import type { TrainingLoadSettings } from '@aurboda/api-spec'

import { describe, expect, test, vi } from 'vitest'

import type { Activity, TimeSeriesPoint } from '../../db/types.ts'

import {
  aggregateTrainingLoadPoints,
  calculateTrimp,
  computeHourlyImpulses,
  computeHourlyLoadSeries,
  computeRecoveryZones,
  computeTrainingLoad,
  floorToHour,
  getAverageHrForSession,
  getCurrentHourStart,
  getEffectiveSettings,
  getWorkoutTrimpForHour,
  recomputeImpulseBuckets,
  resolveHrMax,
  resolveHrRest,
  summarizeImpulseBasis,
  type TrainingLoadDeps,
} from './index.ts'
import { IMPULSE_VERSION } from './recompute.ts'
import { withDirtyMark } from './state.ts'

describe('calculateTrimp', () => {
  test('computes classic Banister TRIMP for a typical workout', () => {
    const trimp = calculateTrimp({
      avg_hr: 150,
      duration_minutes: 60,
      hr_max: 190,
      hr_rest: 60,
      k_factor: 1.92,
    })
    expect(trimp).toBeCloseTo(156.9, 0)
  })

  test('returns 0 when avg HR is at or below resting HR', () => {
    expect(
      calculateTrimp({
        avg_hr: 60,
        duration_minutes: 30,
        hr_max: 190,
        hr_rest: 60,
        k_factor: 1.92,
      }),
    ).toBe(0)
  })

  test('returns 0 when duration is 0 or negative', () => {
    expect(
      calculateTrimp({
        avg_hr: 150,
        duration_minutes: 0,
        hr_max: 190,
        hr_rest: 60,
        k_factor: 1.92,
      }),
    ).toBe(0)
  })

  test('returns 0 when max HR <= resting HR', () => {
    expect(
      calculateTrimp({
        avg_hr: 150,
        duration_minutes: 30,
        hr_max: 60,
        hr_rest: 60,
        k_factor: 1.92,
      }),
    ).toBe(0)
  })

  test('clamps delta HR ratio to [0, 1]', () => {
    const trimp = calculateTrimp({
      avg_hr: 200,
      duration_minutes: 30,
      hr_max: 190,
      hr_rest: 60,
      k_factor: 1.92,
    })
    expect(trimp).toBeCloseTo(204.7, 0)
  })

  test('produces lower TRIMP with female k-factor', () => {
    const maleTrimp = calculateTrimp({
      avg_hr: 150,
      duration_minutes: 45,
      hr_max: 190,
      hr_rest: 60,
      k_factor: 1.92,
    })
    const femaleTrimp = calculateTrimp({
      avg_hr: 150,
      duration_minutes: 45,
      hr_max: 190,
      hr_rest: 60,
      k_factor: 1.67,
    })
    expect(femaleTrimp).toBeLessThan(maleTrimp)
    expect(femaleTrimp).toBeGreaterThan(0)
  })

  test('scales linearly with duration', () => {
    const trimp30 = calculateTrimp({
      avg_hr: 140,
      duration_minutes: 30,
      hr_max: 190,
      hr_rest: 60,
      k_factor: 1.92,
    })
    const trimp60 = calculateTrimp({
      avg_hr: 140,
      duration_minutes: 60,
      hr_max: 190,
      hr_rest: 60,
      k_factor: 1.92,
    })
    expect(trimp60).toBeCloseTo(trimp30 * 2, 1)
  })
})

describe('floorToHour', () => {
  test('floors to start of hour', () => {
    const result = floorToHour(new Date('2024-01-01T10:37:42.123Z'))
    expect(result.toISOString()).toBe('2024-01-01T10:00:00.000Z')
  })

  test('already at hour start remains unchanged', () => {
    const result = floorToHour(new Date('2024-01-01T10:00:00.000Z'))
    expect(result.toISOString()).toBe('2024-01-01T10:00:00.000Z')
  })
})

describe('getWorkoutTrimpForHour', () => {
  test('returns full TRIMP for workout within single hour', () => {
    const start = new Date('2024-01-01T10:00:00Z')
    const end = new Date('2024-01-01T10:30:00Z')
    const hourStart = new Date('2024-01-01T10:00:00Z')
    const result = getWorkoutTrimpForHour(start, end, 100, hourStart)
    expect(result).toBe(100)
  })

  test('splits TRIMP proportionally for 2-hour workout', () => {
    const start = new Date('2024-01-01T10:00:00Z')
    const end = new Date('2024-01-01T12:00:00Z')

    const hour10 = getWorkoutTrimpForHour(start, end, 100, new Date('2024-01-01T10:00:00Z'))
    const hour11 = getWorkoutTrimpForHour(start, end, 100, new Date('2024-01-01T11:00:00Z'))
    expect(hour10).toBeCloseTo(50)
    expect(hour11).toBeCloseTo(50)
  })

  test('handles workout starting mid-hour', () => {
    const start = new Date('2024-01-01T10:30:00Z')
    const end = new Date('2024-01-01T11:30:00Z')

    const hour10 = getWorkoutTrimpForHour(start, end, 100, new Date('2024-01-01T10:00:00Z'))
    const hour11 = getWorkoutTrimpForHour(start, end, 100, new Date('2024-01-01T11:00:00Z'))
    expect(hour10).toBeCloseTo(50) // 30 min out of 60
    expect(hour11).toBeCloseTo(50)
  })

  test('returns 0 for hour outside workout', () => {
    const start = new Date('2024-01-01T10:00:00Z')
    const end = new Date('2024-01-01T11:00:00Z')
    const result = getWorkoutTrimpForHour(start, end, 100, new Date('2024-01-01T12:00:00Z'))
    expect(result).toBe(0)
  })
})

describe('computeHourlyImpulses', () => {
  test('distributes exercise TRIMP into hourly buckets', () => {
    const exercises: Activity[] = [
      {
        activity_type: 'exercise',
        data: {},
        end_time: new Date('2024-01-01T11:00:00Z'),
        id: 'a1',
        source: 'health_connect',
        start_time: new Date('2024-01-01T10:00:00Z'),
      },
    ]
    const hrSamples: [Date, number][] = [
      [new Date('2024-01-01T10:15:00Z'), 140],
      [new Date('2024-01-01T10:45:00Z'), 160],
    ]

    const result = computeHourlyImpulses(
      exercises,
      hrSamples,
      [], // no calories
      190,
      60,
      1.92,
      0.1,
      new Date('2024-01-01T00:00:00Z'),
      new Date('2024-01-02T00:00:00Z'),
    )

    expect(result.workouts).toHaveLength(1)
    expect(result.workouts[0].trimp).toBeGreaterThan(0)

    // All TRIMP should be in the 10:00 hour since workout is 10:00-11:00
    const hour10 = result.training.get('2024-01-01T10:00:00.000Z')
    expect(hour10).toBeGreaterThan(0)
    expect(hour10).toBeCloseTo(result.workouts[0].trimp, 1)
  })

  test('aggregates active calories into hourly activity impulse', () => {
    const caloriesSamples: [Date, number][] = [
      [new Date('2024-01-01T10:05:00Z'), 5],
      [new Date('2024-01-01T10:10:00Z'), 8],
      [new Date('2024-01-01T11:05:00Z'), 3],
    ]

    const result = computeHourlyImpulses(
      [], // no exercises
      [],
      caloriesSamples,
      190,
      60,
      1.92,
      0.1, // scale factor
      new Date('2024-01-01T00:00:00Z'),
      new Date('2024-01-02T00:00:00Z'),
    )

    // (5 + 8) × 0.1 = 1.3 in hour 10
    const hour10 = result.activity.get('2024-01-01T10:00:00.000Z')
    expect(hour10).toBeCloseTo(1.3)

    // 3 × 0.1 = 0.3 in hour 11
    const hour11 = result.activity.get('2024-01-01T11:00:00.000Z')
    expect(hour11).toBeCloseTo(0.3)
  })
})

describe('computeHourlyLoadSeries', () => {
  test('produces correct number of hourly points', () => {
    const points = computeHourlyLoadSeries({
      activityImpulses: new Map(),
      end: new Date('2024-01-01T23:00:00Z'),
      start: new Date('2024-01-01T00:00:00Z'),
      tauAcuteDays: 7,
      tauChronicDays: 42,
      trainingImpulses: new Map(),
    })
    expect(points).toHaveLength(24) // 00:00 to 23:00 inclusive
  })

  test('all values are 0 when no impulses', () => {
    const points = computeHourlyLoadSeries({
      activityImpulses: new Map(),
      end: new Date('2024-01-01T05:00:00Z'),
      start: new Date('2024-01-01T00:00:00Z'),
      tauAcuteDays: 7,
      tauChronicDays: 42,
      trainingImpulses: new Map(),
    })
    for (const p of points) {
      expect(p.atl).toBe(0)
      expect(p.ctl).toBe(0)
      expect(p.tsb).toBe(0)
    }
  })

  test('ATL responds faster than CTL to a training impulse', () => {
    const impulses = new Map([['2024-01-01T10:00:00.000Z', 100]])
    const points = computeHourlyLoadSeries({
      activityImpulses: new Map(),
      end: new Date('2024-01-03T00:00:00Z'),
      start: new Date('2024-01-01T00:00:00Z'),
      tauAcuteDays: 7,
      tauChronicDays: 42,
      trainingImpulses: impulses,
    })

    const impulseHour = points.find((p) => p.time === '2024-01-01T10:00:00.000Z')!
    expect(impulseHour.atl).toBeGreaterThan(0)
    expect(impulseHour.ctl).toBeGreaterThan(0)
    expect(impulseHour.atl).toBeGreaterThan(impulseHour.ctl) // ATL gains faster

    expect(impulseHour.tsb).toBeLessThan(0)

    // 24 hours later, ATL should have decayed (CTL barely moves with tau=42d)
    const nextDay = points.find((p) => p.time === '2024-01-02T10:00:00.000Z')!
    expect(nextDay.atl).toBeLessThan(impulseHour.atl)
    // CTL with tau=1008h decays very slowly — use <= since rounding may make them equal
    expect(nextDay.ctl).toBeLessThanOrEqual(impulseHour.ctl)
    // ATL decays faster, so ATL/CTL ratio should decrease
    expect(nextDay.atl / nextDay.ctl).toBeLessThan(impulseHour.atl / impulseHour.ctl)
  })

  test('includes both training and activity impulses', () => {
    const hour = '2024-01-01T10:00:00.000Z'
    const points = computeHourlyLoadSeries({
      activityImpulses: new Map([[hour, 5]]),
      end: new Date('2024-01-01T12:00:00Z'),
      start: new Date('2024-01-01T09:00:00Z'),
      tauAcuteDays: 7,
      tauChronicDays: 42,
      trainingImpulses: new Map([[hour, 50]]),
    })

    const impulsePoint = points.find((p) => p.time === hour)!
    expect(impulsePoint.training_impulse).toBe(50)
    expect(impulsePoint.activity_impulse).toBe(5)
    // ATL should reflect the combined impulse (50 + 5 = 55)
    expect(impulsePoint.atl).toBeGreaterThan(0)
  })
})

describe('computeRecoveryZones', () => {
  test('returns undefined during bootstrapping (too few points)', () => {
    const points = Array.from({ length: 100 }, (_, i) => ({
      activity_impulse: 0,
      atl: 10,
      ctl: 10,
      time: `2024-01-01T${String(i % 24).padStart(2, '0')}:00:00.000Z`,
      training_impulse: 0,
      tsb: 0,
    }))
    expect(computeRecoveryZones(points)).toBeUndefined()
  })

  test('computes zone thresholds from average CTL', () => {
    // Need at least 42 * 24 = 1008 points
    const points = Array.from({ length: 1100 }, (_, i) => ({
      activity_impulse: 0,
      atl: 20,
      ctl: 25, // average CTL = 25
      time: new Date(Date.UTC(2024, 0, 1) + i * 3600000).toISOString(),
      training_impulse: 0,
      tsb: 5,
    }))

    const zones = computeRecoveryZones(points)
    expect(zones).toBeDefined()
    // balanced_min = 25 × 0.8 = 20
    expect(zones!.balanced_min).toBeCloseTo(20, 0)
    // balanced_max = 25 × 1.3 = 32.5
    expect(zones!.balanced_max).toBeCloseTo(32.5, 0)
    // strained_max = 25 × 1.7 = 42.5
    expect(zones!.strained_max).toBeCloseTo(42.5, 0)
  })
})

describe('getAverageHrForSession', () => {
  test('returns average of HR samples within session window', () => {
    const start = new Date('2024-01-01T10:00:00Z')
    const end = new Date('2024-01-01T11:00:00Z')
    const samples: [Date, number][] = [
      [new Date('2024-01-01T10:00:00Z'), 120],
      [new Date('2024-01-01T10:15:00Z'), 140],
      [new Date('2024-01-01T10:30:00Z'), 160],
      [new Date('2024-01-01T10:45:00Z'), 150],
    ]
    expect(getAverageHrForSession(start, end, samples)).toBeCloseTo(142.5)
  })

  test('excludes HR samples outside session window', () => {
    const start = new Date('2024-01-01T10:00:00Z')
    const end = new Date('2024-01-01T11:00:00Z')
    const samples: [Date, number][] = [
      [new Date('2024-01-01T09:00:00Z'), 70],
      [new Date('2024-01-01T10:30:00Z'), 150],
      [new Date('2024-01-01T12:00:00Z'), 80],
    ]
    expect(getAverageHrForSession(start, end, samples)).toBeCloseTo(150)
  })

  test('returns null when no HR samples in session', () => {
    const start = new Date('2024-01-01T10:00:00Z')
    const end = new Date('2024-01-01T11:00:00Z')
    const samples: [Date, number][] = [
      [new Date('2024-01-01T08:00:00Z'), 70],
      [new Date('2024-01-01T12:00:00Z'), 80],
    ]
    expect(getAverageHrForSession(start, end, samples)).toBeNull()
  })

  test('returns null for empty samples', () => {
    const start = new Date('2024-01-01T10:00:00Z')
    const end = new Date('2024-01-01T11:00:00Z')
    expect(getAverageHrForSession(start, end, [])).toBeNull()
  })
})

describe('getEffectiveSettings', () => {
  test('returns defaults for male with no user settings', () => {
    const settings = getEffectiveSettings(undefined, 'male')
    expect(settings.k_factor).toBe(1.92)
    expect(settings.tau_acute).toBe(7)
    expect(settings.tau_chronic).toBe(42)
    expect(settings.activity_impulse_scale).toBe(0.1)
  })

  test('returns female k-factor default', () => {
    const settings = getEffectiveSettings(undefined, 'female')
    expect(settings.k_factor).toBe(1.67)
  })

  test('uses user overrides when provided', () => {
    const settings = getEffectiveSettings(
      { activity_impulse_scale: 0.2, k_factor: 2.0, tau_acute: 5, tau_chronic: 30 },
      'male',
    )
    expect(settings.k_factor).toBe(2.0)
    expect(settings.tau_acute).toBe(5)
    expect(settings.tau_chronic).toBe(30)
    expect(settings.activity_impulse_scale).toBe(0.2)
  })

  test('falls back to male k-factor when sex is undefined', () => {
    const settings = getEffectiveSettings(undefined, undefined)
    expect(settings.k_factor).toBe(1.92)
  })
})

describe('resolveHrMax', () => {
  test('prefers settings override', () => {
    expect(resolveHrMax(185, 195, '1985-01-01')).toBe(185)
  })

  test('falls back to observed max HR', () => {
    expect(resolveHrMax(undefined, 195, '1985-01-01')).toBe(195)
  })

  test('falls back to age-based estimate', () => {
    const result = resolveHrMax(undefined, undefined, '1985-01-01')
    expect(result).toBe(179) // 220 - 41
  })

  test('uses ultimate fallback when nothing available', () => {
    expect(resolveHrMax(undefined, undefined, undefined)).toBe(190)
  })

  test('ignores observed HR below 100 (probably resting data)', () => {
    expect(resolveHrMax(undefined, 72, '1985-01-01')).toBe(179)
  })
})

describe('resolveHrRest', () => {
  test('prefers settings override', () => {
    expect(resolveHrRest(55, 62)).toBe(55)
  })

  test('falls back to latest observed resting HR', () => {
    expect(resolveHrRest(undefined, 62)).toBe(62)
  })

  test('uses fallback when nothing available', () => {
    expect(resolveHrRest(undefined, undefined)).toBe(60)
  })

  test('ignores resting HR below 30 (invalid data)', () => {
    expect(resolveHrRest(undefined, 25)).toBe(60)
  })
})

const makeActivity = (id: string, startStr: string, endStr: string, title?: string): Activity => ({
  activity_type: 'exercise',
  data: {},
  end_time: new Date(endStr),
  id,
  source: 'health_connect',
  start_time: new Date(startStr),
  title,
})

/** Settings that the stubbed `mutateTrainingLoadSettings` changes atomically, as the real one does. */
const statefulSettings = (training_load: TrainingLoadSettings = {}) => {
  const state: { training_load: TrainingLoadSettings } = { training_load: structuredClone(training_load) }
  return {
    getUserSettings: async () => ({
      birth_date: '1985-06-15',
      sex: 'male' as const,
      training_load: structuredClone(state.training_load),
    }),
    mutateTrainingLoadSettings: vi.fn<TrainingLoadDeps['mutateTrainingLoadSettings']>(
      async (_user, mutate) => {
        state.training_load = mutate(structuredClone(state.training_load)) ?? {}
        return structuredClone(state.training_load)
      },
    ),
    state,
  }
}

/** The values a settings field took over the stubbed writes. */
const writtenValues = <K extends keyof TrainingLoadSettings>(
  mutate: { mock: { results: { value: unknown }[] } },
  key: K,
) => Promise.all(mutate.mock.results.map(async (r) => ((await r.value) as TrainingLoadSettings)[key]))

/** The start of each recompute run: a training delete that does not continue where the previous one ended. */
const runStarts = (deleteImpulseBuckets: {
  mock: { calls: Parameters<TrainingLoadDeps['deleteImpulseBuckets']>[] }
}) => {
  const calls = deleteImpulseBuckets.mock.calls.filter(([, metric]) => metric === 'training_impulse')
  return calls
    .filter(([, , , start], i) => i === 0 || start.getTime() !== calls[i - 1]![4].getTime())
    .map(([, , , start]) => start)
}

const deferred = <T = void>() => {
  let resolve!: (value: T) => void
  let reject!: (error: unknown) => void
  const promise = new Promise<T>((res, rej) => {
    resolve = res
    reject = rej
  })
  return { promise, reject, resolve }
}

const HOUR_MS = 3600_000
const DAY_MS = 24 * HOUR_MS

describe('summarizeImpulseBasis', () => {
  const workout = (trimp: number, trimp_basis: 'hr' | 'duration_estimate') => ({
    activity_type: 'exercise',
    date: '2024-01-01',
    duration_minutes: 30,
    end_time: '2024-01-01T10:30:00.000Z',
    start_time: '2024-01-01T10:00:00.000Z',
    trimp,
    trimp_basis,
  })

  test('counts the estimated workouts and their share of the workout TRIMP', () => {
    expect(
      summarizeImpulseBasis([
        workout(60, 'hr'),
        workout(15, 'duration_estimate'),
        workout(25, 'duration_estimate'),
      ]),
    ).toEqual({
      estimated_share: 0.4,
      estimated_trimp: 40,
      estimated_workouts: 2,
      trimp: 100,
      workouts: 3,
    })
  })

  test('has no share without workout TRIMP', () => {
    expect(summarizeImpulseBasis([])).toEqual({
      estimated_share: null,
      estimated_trimp: 0,
      estimated_workouts: 0,
      trimp: 0,
      workouts: 0,
    })
  })
})

describe('computeTrainingLoad', () => {
  const makeDeps = (overrides: Partial<TrainingLoadDeps> = {}): TrainingLoadDeps => ({
    deleteImpulseBuckets: async () => 0,
    getActiveCalories: async () => [],
    getActivityTypeDefinitions: async () => [],
    getEarliestExerciseStart: async () => undefined,
    getEarliestImpulseBucket: async () => undefined,
    getExercises: async () => [],
    getHourlyCalorieSums: async () => [],
    getHrSamples: async () => [],
    getHrSamplesForWindows: async (_user, windows) => windows.map(() => []),
    getImpulseBuckets: async () => [],
    getLatestRestingHr: async () => 60,
    getMaxObservedHr: async () => 190,
    getUserSettings: async () => ({ birth_date: '1985-06-15', sex: 'male' as const }),
    onRecomputeError: vi.fn(),
    recomputeWaitMs: 5000,
    leaseHolder: 'process-a',
    mutateTrainingLoadSettings: async (_user, mutate) => mutate(undefined),
    recomputing: new Map(),
    writeImpulseBuckets: async () => {},
    ...overrides,
  })

  test('returns empty results when no exercises', async () => {
    const deps = makeDeps()
    const result = await computeTrainingLoad(
      deps,
      'testuser',
      new Date('2024-01-01T00:00:00Z'),
      new Date('2024-01-07T00:00:00Z'),
    )

    expect(result.workouts).toHaveLength(0)
    expect(result.points.length).toBeGreaterThan(0)
    expect(result.points.every((p) => p.atl === 0 && p.ctl === 0)).toBe(true)
    // With hourly EMA, the extended lookback (3×42 days) produces >1008 hours,
    // so bootstrapping may be false even for a short query range
    expect(typeof result.bootstrapping).toBe('boolean')
  })

  test('computes TRIMP for exercises with HR data', async () => {
    const exercises = [makeActivity('a1', '2024-01-03T10:00:00Z', '2024-01-03T11:00:00Z', 'Running')]
    const hrSamples: [Date, number][] = [
      [new Date('2024-01-03T10:00:00Z'), 140],
      [new Date('2024-01-03T10:30:00Z'), 160],
      [new Date('2024-01-03T11:00:00Z'), 150],
    ]

    // Provide pre-computed impulse buckets matching the exercise hour
    // (in the new architecture, exercises feed into the EMA only via stored impulse buckets)
    const impulseBuckets: [Date, number][] = [[new Date('2024-01-03T10:00:00Z'), 80]]

    const deps = makeDeps({
      getExercises: async () => exercises,
      getHrSamplesForWindows: async (_user, windows) => windows.map(() => hrSamples),
      getImpulseBuckets: async (_user, metric) => (metric === 'training_impulse' ? impulseBuckets : []),
    })

    const result = await computeTrainingLoad(
      deps,
      'testuser',
      new Date('2024-01-01T00:00:00Z'),
      new Date('2024-01-07T00:00:00Z'),
    )

    expect(result.workouts).toHaveLength(1)
    expect(result.workouts[0]!.trimp).toBeGreaterThan(0)
    expect(result.workouts[0]!.avg_hr).toBeCloseTo(150)
    expect(result.workouts[0]!.title).toBe('Running')
    expect(result.workouts[0]!.duration_minutes).toBe(60)
    expect(result.workouts[0]!.trimp_basis).toBe('hr')

    const postWorkout = result.points.filter((p) => p.time >= '2024-01-03T10:00:00.000Z')
    expect(postWorkout.some((p) => p.atl > 0)).toBe(true)
  })

  test('uses duration-based fallback when no HR data', async () => {
    const exercises = [makeActivity('a1', '2024-01-03T10:00:00Z', '2024-01-03T10:30:00Z', 'Strength')]

    const deps = makeDeps({
      getExercises: async () => exercises,
    })

    const result = await computeTrainingLoad(
      deps,
      'testuser',
      new Date('2024-01-01T00:00:00Z'),
      new Date('2024-01-07T00:00:00Z'),
    )

    expect(result.workouts).toHaveLength(1)
    // Fallback: 30 min × 0.5 = 15
    expect(result.workouts[0].trimp).toBe(15)
    expect(result.workouts[0].avg_hr).toBeUndefined()
    expect(result.workouts[0].trimp_basis).toBe('duration_estimate')
    expect(result.estimated_impulse).toEqual({
      estimated_share: 1,
      estimated_trimp: 15,
      estimated_workouts: 1,
      trimp: 15,
      workouts: 1,
    })
  })

  test('a workout with HR only at or below resting is estimated from duration', async () => {
    const exercises = [makeActivity('a1', '2024-01-03T10:00:00Z', '2024-01-03T10:30:00Z', 'Yoga')]
    const deps = makeDeps({
      getExercises: async () => exercises,
      getHrSamplesForWindows: async (_user, windows) =>
        windows.map(() => [[new Date('2024-01-03T10:10:00Z'), 55]] as [Date, number][]),
    })

    const result = await computeTrainingLoad(
      deps,
      'testuser',
      new Date('2024-01-01T00:00:00Z'),
      new Date('2024-01-07T00:00:00Z'),
    )

    expect(result.workouts[0].avg_hr).toBe(55)
    expect(result.workouts[0].trimp_basis).toBe('duration_estimate')
  })

  test('applies effective settings from user configuration', async () => {
    const deps = makeDeps({
      getUserSettings: async () => ({
        birth_date: '1985-06-15',
        sex: 'female' as const,
        training_load: {
          hr_max: 185,
          hr_rest: 50,
          k_factor: 1.67,
          tau_acute: 5,
          tau_chronic: 30,
        },
      }),
    })

    const result = await computeTrainingLoad(
      deps,
      'testuser',
      new Date('2024-01-01T00:00:00Z'),
      new Date('2024-01-07T00:00:00Z'),
    )

    expect(result.settings.hr_max).toBe(185)
    expect(result.settings.hr_rest).toBe(50)
    expect(result.settings.k_factor).toBe(1.67)
    expect(result.settings.tau_acute).toBe(5)
    expect(result.settings.tau_chronic).toBe(30)
  })

  test('includes pre-computed impulse buckets from storage', async () => {
    const storedTraining: [Date, number][] = [
      [new Date('2024-01-02T14:00:00Z'), 80], // 80 TRIMP at 14:00
    ]
    const storedActivity: [Date, number][] = [
      [new Date('2024-01-02T14:00:00Z'), 5], // 5 impulse at 14:00
    ]

    const deps = makeDeps({
      getImpulseBuckets: async (_user, metric) => {
        if (metric === 'training_impulse') return storedTraining
        if (metric === 'activity_impulse') return storedActivity
        return []
      },
    })

    const result = await computeTrainingLoad(
      deps,
      'testuser',
      new Date('2024-01-01T00:00:00Z'),
      new Date('2024-01-07T00:00:00Z'),
    )

    const postImpulse = result.points.filter((p) => p.time >= '2024-01-02T14:00:00.000Z')
    expect(postImpulse.some((p) => p.atl > 0)).toBe(true)
  })

  test('computes live hour impulses when query includes current time', async () => {
    // Query range that includes "now" — triggers mergeLiveHourImpulses
    const now = new Date()
    const currentHour = floorToHour(now)
    const oneWeekAgo = new Date(now.getTime() - 7 * 24 * 3600_000)
    const tomorrow = new Date(now.getTime() + 24 * 3600_000)

    // Calorie sample within the current hour (must be >= currentHour)
    const midHour = new Date(currentHour.getTime() + 30 * 60_000)

    const getActiveCalories = vi.fn(async () => [[midHour, 50] as [Date, number]])

    const deps = makeDeps({
      getActiveCalories,
      getExercises: async () => [],
      getHrSamples: async () => [],
    })

    const result = await computeTrainingLoad(deps, 'testuser', oneWeekAgo, tomorrow)

    expect(getActiveCalories).toHaveBeenCalled()
    expect(result.points.length).toBeGreaterThan(0)
  })

  test('triggers recomputation when watermark is set', async () => {
    const writeImpulseBuckets = vi.fn(async () => {})
    const deleteImpulseBuckets = vi.fn(async () => 0)
    const { getUserSettings, mutateTrainingLoadSettings } = statefulSettings({
      impulse_watermark: '2024-01-02T00:00:00Z',
    })

    const deps = makeDeps({
      deleteImpulseBuckets,
      getUserSettings,
      mutateTrainingLoadSettings,
      writeImpulseBuckets,
    })

    await computeTrainingLoad(
      deps,
      'testuser',
      new Date('2024-01-01T00:00:00Z'),
      new Date('2024-01-07T00:00:00Z'),
    )

    expect(deleteImpulseBuckets).toHaveBeenCalled()
  })

  test('reads HR for all workouts in one call, an open-ended one as an hour', async () => {
    const open: Activity = { ...makeActivity('a2', '2024-01-04T08:00:00Z', '2024-01-04T09:00:00Z') }
    delete open.end_time
    const exercises = [makeActivity('a1', '2024-01-03T10:00:00Z', '2024-01-03T10:30:00Z'), open]
    const getHrSamplesForWindows = vi.fn(async (_user: string, windows: { start: Date; end: Date }[]) =>
      windows.map(() => []),
    )
    const getHrSamples = vi.fn(async () => [])

    await computeTrainingLoad(
      makeDeps({ getExercises: async () => exercises, getHrSamples, getHrSamplesForWindows }),
      'testuser',
      new Date('2024-01-01T00:00:00Z'),
      new Date('2024-01-07T00:00:00Z'),
    )

    const workoutCalls = getHrSamplesForWindows.mock.calls.filter(([, windows]) =>
      windows.some((w) => w.start.getTime() === exercises[1]!.start_time.getTime()),
    )
    expect(workoutCalls[0]![1]).toEqual([
      { end: new Date('2024-01-03T10:30:00Z'), start: new Date('2024-01-03T10:00:00Z') },
      { end: new Date('2024-01-04T09:00:00Z'), start: new Date('2024-01-04T08:00:00Z') },
    ])
    expect(getHrSamples).not.toHaveBeenCalled()
  })

  test('names an untitled workout after its type, except the generic exercise', async () => {
    const exercises: Activity[] = [
      { ...makeActivity('a1', '2024-01-02T10:00:00Z', '2024-01-02T10:30:00Z'), activity_type: 'running' },
      makeActivity('a2', '2024-01-03T10:00:00Z', '2024-01-03T10:30:00Z'),
      {
        ...makeActivity('a3', '2024-01-04T10:00:00Z', '2024-01-04T10:30:00Z', 'Evening flow'),
        activity_type: 'yoga',
      },
    ]
    const deps = makeDeps({
      getActivityTypeDefinitions: async () =>
        [
          ['exercise', 'Exercise'],
          ['running', 'Running'],
          ['yoga', 'Yoga'],
        ].map(([name, display_name]) => ({
          color: '#000000',
          display_category: 'exercise' as const,
          display_name: display_name!,
          is_builtin: true,
          name: name!,
          show_on_timeline: true,
          timers: [],
        })),
      getExercises: async () => exercises,
    })

    const result = await computeTrainingLoad(
      deps,
      'testuser',
      new Date('2024-01-01T00:00:00Z'),
      new Date('2024-01-07T00:00:00Z'),
    )

    expect(result.workouts.map((w) => [w.activity_type, w.title])).toEqual([
      ['running', 'Running'],
      ['exercise', undefined],
      ['yoga', 'Evening flow'],
    ])
  })

  describe('impulse version', () => {
    const settingsWith = (training_load: Record<string, unknown>) => async () => ({
      birth_date: '1985-06-15',
      sex: 'male' as const,
      training_load,
    })
    const range = [new Date('2024-03-01T00:00:00Z'), new Date('2024-03-07T00:00:00Z')] as const
    const trainingDeleteStarts = (deleteImpulseBuckets: ReturnType<typeof vi.fn>) =>
      deleteImpulseBuckets.mock.calls
        .filter(([, metric]) => metric === 'training_impulse')
        .map(([, , , start]) => (start as Date).toISOString())

    test('behind: marks everything from the first workout dirty and recomputes from there', async () => {
      const earliest = new Date('2023-05-04T07:42:00Z')
      const { getUserSettings, mutateTrainingLoadSettings } = statefulSettings({ observed_hr_max: 190 })
      const deleteImpulseBuckets = vi.fn<TrainingLoadDeps['deleteImpulseBuckets']>(async () => 0)
      const deps = makeDeps({
        deleteImpulseBuckets,
        getEarliestExerciseStart: async () => earliest,
        getUserSettings,
        mutateTrainingLoadSettings,
      })

      await computeTrainingLoad(deps, 'testuser', ...range)

      expect(await mutateTrainingLoadSettings.mock.results[0]!.value).toEqual({
        impulse_dirty_rev: 1,
        impulse_version: IMPULSE_VERSION,
        impulse_watermark: earliest.toISOString(),
        observed_hr_max: 190,
      })
      expect(trainingDeleteStarts(deleteImpulseBuckets)[0]).toBe(floorToHour(earliest).toISOString())
    })

    test('behind: an existing earlier watermark is kept', async () => {
      const { getUserSettings, mutateTrainingLoadSettings } = statefulSettings({
        impulse_watermark: '2023-01-02T03:00:00.000Z',
        observed_hr_max: 190,
      })
      const deleteImpulseBuckets = vi.fn<TrainingLoadDeps['deleteImpulseBuckets']>(async () => 0)
      const deps = makeDeps({
        deleteImpulseBuckets,
        getEarliestExerciseStart: async () => new Date('2023-05-04T07:42:00Z'),
        getUserSettings,
        mutateTrainingLoadSettings,
      })

      await computeTrainingLoad(deps, 'testuser', ...range)

      expect(await mutateTrainingLoadSettings.mock.results[0]!.value).toMatchObject({
        impulse_version: IMPULSE_VERSION,
        impulse_watermark: '2023-01-02T03:00:00.000Z',
      })
      expect(trainingDeleteStarts(deleteImpulseBuckets)[0]).toBe('2023-01-02T03:00:00.000Z')
    })

    test('behind without any workout: only the version is written', async () => {
      const { getUserSettings, mutateTrainingLoadSettings } = statefulSettings({
        impulse_computed_from: '2020-01-01T00:00:00.000Z',
        observed_hr_max: 190,
      })
      const deleteImpulseBuckets = vi.fn<TrainingLoadDeps['deleteImpulseBuckets']>(async () => 0)
      const deps = makeDeps({
        deleteImpulseBuckets,
        getImpulseBuckets: async () => [[new Date('2024-03-02T10:00:00Z'), 1]],
        getUserSettings,
        mutateTrainingLoadSettings,
      })

      await computeTrainingLoad(deps, 'testuser', ...range)

      expect(mutateTrainingLoadSettings).toHaveBeenCalledTimes(1)
      expect(await mutateTrainingLoadSettings.mock.results[0]!.value).toEqual({
        impulse_computed_from: '2020-01-01T00:00:00.000Z',
        impulse_version: IMPULSE_VERSION,
        observed_hr_max: 190,
      })
      expect(deleteImpulseBuckets).not.toHaveBeenCalled()
    })

    test('current: the earliest workout is not looked up', async () => {
      const getEarliestExerciseStart = vi.fn(async () => new Date('2023-05-04T07:42:00Z'))
      const mutateTrainingLoadSettings = vi.fn<TrainingLoadDeps['mutateTrainingLoadSettings']>(
        async () => undefined,
      )
      const deps = makeDeps({
        getEarliestExerciseStart,
        getImpulseBuckets: async () => [[new Date('2024-03-02T10:00:00Z'), 1]],
        getUserSettings: settingsWith({
          impulse_computed_from: '2020-01-01T00:00:00.000Z',
          impulse_version: IMPULSE_VERSION,
          observed_hr_max: 190,
        }),
        mutateTrainingLoadSettings,
      })

      await computeTrainingLoad(deps, 'testuser', ...range)

      expect(getEarliestExerciseStart).not.toHaveBeenCalled()
      expect(mutateTrainingLoadSettings).not.toHaveBeenCalled()
    })
  })

  describe('background recompute', () => {
    const range = [new Date('2024-03-01T00:00:00Z'), new Date('2024-03-07T00:00:00Z')] as const
    const recentWatermark = () => new Date(getCurrentHourStart().getTime() - 10 * DAY_MS).toISOString()
    const exercises = [makeActivity('a1', '2024-03-03T10:00:00Z', '2024-03-03T10:30:00Z', 'Run')]

    test('two reads at once run one recompute and both get the full result', async () => {
      const deleteImpulseBuckets = vi.fn<TrainingLoadDeps['deleteImpulseBuckets']>(async () => 0)
      const { getUserSettings, mutateTrainingLoadSettings } = statefulSettings({
        impulse_version: IMPULSE_VERSION,
        impulse_watermark: recentWatermark(),
      })
      const deps = makeDeps({ deleteImpulseBuckets, getUserSettings, mutateTrainingLoadSettings })

      const results = await Promise.all([
        computeTrainingLoad(deps, 'testuser', ...range),
        computeTrainingLoad(deps, 'testuser', ...range),
      ])

      expect(runStarts(deleteImpulseBuckets)).toHaveLength(1)
      for (const result of results) {
        expect(result.points.length).toBeGreaterThan(0)
        expect('recomputing' in result).toBe(false)
      }
      expect(deps.recomputing.size).toBe(0)
    })

    test('a recompute that outlasts the wait answers recomputing, then the full result', async () => {
      const gate = deferred()
      const { getUserSettings, mutateTrainingLoadSettings } = statefulSettings({
        impulse_version: IMPULSE_VERSION,
        impulse_watermark: recentWatermark(),
      })
      const deps = makeDeps({
        getExercises: async () => exercises,
        getHourlyCalorieSums: async () => {
          await gate.promise
          return []
        },
        getUserSettings,
        recomputeWaitMs: 20,
        mutateTrainingLoadSettings,
      })

      const waiting = await computeTrainingLoad(deps, 'testuser', ...range)

      expect(waiting.recomputing).toBe(true)
      expect(waiting.points).toEqual([])
      expect(waiting.zones).toBeUndefined()
      expect(waiting.bootstrapping).toBe(false)
      expect(waiting.workouts).toHaveLength(1)
      expect(waiting.estimated_impulse.workouts).toBe(1)
      expect(waiting.settings.hr_rest).toBe(60)

      gate.resolve()
      await deps.recomputing.get('testuser')
      const done = await computeTrainingLoad(deps, 'testuser', ...range)

      expect('recomputing' in done).toBe(false)
      expect(done.points.length).toBeGreaterThan(0)
      expect(deps.recomputing.size).toBe(0)
    })

    test('a run in flight without a watermark is still waited for', async () => {
      const gate = deferred<boolean>()
      const deps = makeDeps({
        getImpulseBuckets: async () => [[new Date('2024-03-02T10:00:00Z'), 1]],
        getUserSettings: async () => ({
          birth_date: '1985-06-15',
          sex: 'male' as const,
          training_load: {
            impulse_computed_from: '2020-01-01T00:00:00.000Z',
            impulse_version: IMPULSE_VERSION,
          },
        }),
        recomputeWaitMs: 20,
      })
      deps.recomputing.set('testuser', gate.promise)

      const result = await computeTrainingLoad(deps, 'testuser', ...range)

      expect(result.recomputing).toBe(true)
      gate.resolve(true)
    })

    test('a run that fails after the read gave up is reported and forgotten', async () => {
      const gate = deferred()
      const onRecomputeError = vi.fn()
      const failure = new Error('db gone')
      const { getUserSettings, mutateTrainingLoadSettings } = statefulSettings({
        impulse_version: IMPULSE_VERSION,
        impulse_watermark: recentWatermark(),
      })
      const deps = makeDeps({
        getHourlyCalorieSums: async () => {
          await gate.promise
          return []
        },
        getUserSettings,
        onRecomputeError,
        recomputeWaitMs: 20,
        mutateTrainingLoadSettings,
      })

      const result = await computeTrainingLoad(deps, 'testuser', ...range)
      expect(result.recomputing).toBe(true)

      const run = deps.recomputing.get('testuser')
      gate.reject(failure)
      await expect(run).rejects.toBe(failure)

      expect(onRecomputeError).toHaveBeenCalledWith('testuser', failure)
      expect(deps.recomputing.size).toBe(0)
    })

    test('a run that fails within the wait fails the read', async () => {
      const failure = new Error('db gone')
      const onRecomputeError = vi.fn()
      const { getUserSettings, mutateTrainingLoadSettings } = statefulSettings({
        impulse_version: IMPULSE_VERSION,
        impulse_watermark: recentWatermark(),
      })
      const deps = makeDeps({
        getHourlyCalorieSums: async () => {
          throw failure
        },
        getUserSettings,
        onRecomputeError,
        mutateTrainingLoadSettings,
      })

      await expect(computeTrainingLoad(deps, 'testuser', ...range)).rejects.toBe(failure)
      expect(onRecomputeError).toHaveBeenCalledWith('testuser', failure)
      expect(deps.recomputing.size).toBe(0)
    })

    test('a bootstrap that outlasts the wait answers recomputing and is not remembered', async () => {
      const gate = deferred()
      const deps = makeDeps({
        getHourlyCalorieSums: async () => {
          await gate.promise
          return []
        },
        recomputeWaitMs: 20,
      })

      const result = await computeTrainingLoad(deps, 'testuser', ...range)

      expect(result.recomputing).toBe(true)
      expect(result.points).toEqual([])

      gate.resolve()
      await deps.recomputing.get('testuser')
    })
  })

  describe('auto-bootstrap and older hours', () => {
    const deleteSpy = () => vi.fn<TrainingLoadDeps['deleteImpulseBuckets']>(async () => 0)
    const end = new Date('2024-01-07T00:00:00Z')
    const shortStart = new Date('2024-01-01T00:00:00Z')
    const longStart = new Date('2023-06-01T00:00:00Z')
    const extendedStartOf = (start: Date) => floorToHour(new Date(start.getTime() - 126 * DAY_MS))

    test('a user without data bootstraps once', async () => {
      const deleteImpulseBuckets = deleteSpy()
      const { getUserSettings, mutateTrainingLoadSettings, state } = statefulSettings({
        impulse_version: IMPULSE_VERSION,
      })
      const deps = makeDeps({ deleteImpulseBuckets, getUserSettings, mutateTrainingLoadSettings })

      await computeTrainingLoad(deps, 'testuser', shortStart, end)
      await computeTrainingLoad(deps, 'testuser', shortStart, end)
      await computeTrainingLoad(deps, 'testuser', new Date('2024-02-01T00:00:00Z'), end)

      expect(runStarts(deleteImpulseBuckets)).toHaveLength(1)
      expect(state.training_load.impulse_computed_from).toBe(extendedStartOf(shortStart).toISOString())
    })

    test('stored buckets without the field set it from the earliest bucket and start no recompute', async () => {
      const deleteImpulseBuckets = deleteSpy()
      const { getUserSettings, mutateTrainingLoadSettings, state } = statefulSettings({
        impulse_version: IMPULSE_VERSION,
      })
      const deps = makeDeps({
        deleteImpulseBuckets,
        getEarliestImpulseBucket: async () => new Date('2022-03-04T05:06:00Z'),
        getUserSettings,
        mutateTrainingLoadSettings,
      })

      await computeTrainingLoad(deps, 'testuser', shortStart, end)

      expect(deleteImpulseBuckets).not.toHaveBeenCalled()
      expect(state.training_load.impulse_computed_from).toBe('2022-03-04T05:00:00.000Z')
    })

    test('a longer range fills in the older hours once, newest chunk first, without moving the watermark', async () => {
      const deleteImpulseBuckets = deleteSpy()
      const computedFrom = extendedStartOf(shortStart)
      const { getUserSettings, mutateTrainingLoadSettings, state } = statefulSettings({
        impulse_computed_from: computedFrom.toISOString(),
        impulse_version: IMPULSE_VERSION,
      })
      const deps = makeDeps({ deleteImpulseBuckets, getUserSettings, mutateTrainingLoadSettings })

      await computeTrainingLoad(deps, 'testuser', shortStart, end)
      expect(deleteImpulseBuckets).not.toHaveBeenCalled()

      await computeTrainingLoad(deps, 'testuser', longStart, end)
      await computeTrainingLoad(deps, 'testuser', longStart, end)

      const ranges = deleteImpulseBuckets.mock.calls
        .filter(([, metric]) => metric === 'training_impulse')
        .map(([, , , start, until]) => [start.getTime(), until.getTime()])
      const longFrom = extendedStartOf(longStart)
      expect(ranges[0]![1]).toBe(computedFrom.getTime())
      expect(ranges.at(-1)![0]).toBe(longFrom.getTime())
      for (let i = 1; i < ranges.length; i++) expect(ranges[i]![1]).toBe(ranges[i - 1]![0])
      expect(state.training_load.impulse_computed_from).toBe(longFrom.toISOString())
      expect(state.training_load.impulse_watermark).toBeUndefined()
    })

    test('an interrupted fill resumes from the lowered value', async () => {
      const computedFrom = extendedStartOf(shortStart)
      const longFrom = extendedStartOf(longStart)
      const { getUserSettings, mutateTrainingLoadSettings, state } = statefulSettings({
        impulse_computed_from: computedFrom.toISOString(),
        impulse_version: IMPULSE_VERSION,
      })
      const failure = new Error('db gone')
      let calorieReads = 0
      const deleteImpulseBuckets = vi.fn<TrainingLoadDeps['deleteImpulseBuckets']>(async () => 0)
      const deps = makeDeps({
        deleteImpulseBuckets,
        getHourlyCalorieSums: async () => {
          if (++calorieReads === 2) throw failure
          return []
        },
        getUserSettings,
        mutateTrainingLoadSettings,
      })

      await expect(computeTrainingLoad(deps, 'testuser', longStart, end)).rejects.toBe(failure)
      const lowered = state.training_load.impulse_computed_from!
      expect(new Date(lowered).getTime()).toBe(computedFrom.getTime() - 28 * DAY_MS)
      expect(state.training_load.impulse_recompute_lease).toBeUndefined()

      deleteImpulseBuckets.mockClear()
      await computeTrainingLoad(deps, 'testuser', longStart, end)

      const firstEnd = deleteImpulseBuckets.mock.calls.find(([, metric]) => metric === 'training_impulse')![4]
      expect(firstEnd.toISOString()).toBe(lowered)
      expect(state.training_load.impulse_computed_from).toBe(longFrom.toISOString())
    })

    test('a watermark recompute that starts before the stored hours lowers the field', async () => {
      const computedFrom = getCurrentHourStart().getTime() - 5 * DAY_MS
      const watermark = new Date(computedFrom - 10 * DAY_MS)
      const { getUserSettings, mutateTrainingLoadSettings, state } = statefulSettings({
        impulse_computed_from: new Date(computedFrom).toISOString(),
        impulse_version: IMPULSE_VERSION,
        impulse_watermark: watermark.toISOString(),
        tau_chronic: 1,
      })
      const deps = makeDeps({ getUserSettings, mutateTrainingLoadSettings })
      const start = new Date(getCurrentHourStart().getTime() - DAY_MS)

      await computeTrainingLoad(deps, 'testuser', start, getCurrentHourStart())

      expect(state.training_load.impulse_computed_from).toBe(watermark.toISOString())
      expect(state.training_load.impulse_watermark).toBeUndefined()
    })
  })

  describe('recompute lease', () => {
    const range = [new Date('2024-03-01T00:00:00Z'), new Date('2024-03-07T00:00:00Z')] as const
    const recentWatermark = () => new Date(getCurrentHourStart().getTime() - 10 * DAY_MS).toISOString()

    test('a second process does not start a run while the first holds the lease', async () => {
      const gate = deferred()
      const store = statefulSettings({
        impulse_version: IMPULSE_VERSION,
        impulse_watermark: recentWatermark(),
      })
      const deleteA = vi.fn<TrainingLoadDeps['deleteImpulseBuckets']>(async () => 0)
      const deleteB = vi.fn<TrainingLoadDeps['deleteImpulseBuckets']>(async () => 0)
      const shared = {
        getUserSettings: store.getUserSettings,
        mutateTrainingLoadSettings: store.mutateTrainingLoadSettings,
      }
      const a = makeDeps({
        ...shared,
        deleteImpulseBuckets: deleteA,
        getHourlyCalorieSums: async () => {
          await gate.promise
          return []
        },
        leaseHolder: 'process-a',
        recomputeWaitMs: 20,
      })
      const b = makeDeps({
        ...shared,
        deleteImpulseBuckets: deleteB,
        leaseHolder: 'process-b',
        recomputeWaitMs: 20,
      })

      expect((await computeTrainingLoad(a, 'testuser', ...range)).recomputing).toBe(true)
      expect(store.state.training_load.impulse_recompute_lease?.holder).toBe('process-a')

      expect((await computeTrainingLoad(b, 'testuser', ...range)).recomputing).toBe(true)
      expect(deleteB).not.toHaveBeenCalled()
      expect(b.recomputing.size).toBe(0)

      gate.resolve()
      await a.recomputing.get('testuser')
      expect(store.state.training_load.impulse_recompute_lease).toBeUndefined()
      expect(store.state.training_load.impulse_watermark).toBeUndefined()

      const done = await computeTrainingLoad(b, 'testuser', ...range)
      expect('recomputing' in done).toBe(false)
      expect(deleteB).not.toHaveBeenCalled()
    })

    test('an expired lease is taken over and the run resumes from the stored watermark', async () => {
      const watermark = recentWatermark()
      const store = statefulSettings({
        impulse_computed_from: '2020-01-01T00:00:00.000Z',
        impulse_recompute_lease: { holder: 'process-dead', until: new Date(Date.now() - 1000).toISOString() },
        impulse_version: IMPULSE_VERSION,
        impulse_watermark: watermark,
      })
      const deleteImpulseBuckets = vi.fn<TrainingLoadDeps['deleteImpulseBuckets']>(async () => 0)
      const deps = makeDeps({
        deleteImpulseBuckets,
        getUserSettings: store.getUserSettings,
        leaseHolder: 'process-b',
        mutateTrainingLoadSettings: store.mutateTrainingLoadSettings,
      })

      const result = await computeTrainingLoad(deps, 'testuser', ...range)

      expect('recomputing' in result).toBe(false)
      expect(runStarts(deleteImpulseBuckets).map((d) => d.toISOString())).toEqual([watermark])
      expect(store.state.training_load.impulse_recompute_lease).toBeUndefined()
    })

    test('a live lease of another process answers recomputing at once', async () => {
      const store = statefulSettings({
        impulse_recompute_lease: { holder: 'process-a', until: new Date(Date.now() + 60_000).toISOString() },
        impulse_version: IMPULSE_VERSION,
        impulse_watermark: recentWatermark(),
      })
      const deleteImpulseBuckets = vi.fn<TrainingLoadDeps['deleteImpulseBuckets']>(async () => 0)
      const deps = makeDeps({
        deleteImpulseBuckets,
        getUserSettings: store.getUserSettings,
        leaseHolder: 'process-b',
        mutateTrainingLoadSettings: store.mutateTrainingLoadSettings,
        recomputeWaitMs: 60_000,
      })

      const started = Date.now()
      const result = await computeTrainingLoad(deps, 'testuser', ...range)

      expect(result.recomputing).toBe(true)
      expect(Date.now() - started).toBeLessThan(5_000)
      expect(deleteImpulseBuckets).not.toHaveBeenCalled()
      expect(store.state.training_load.impulse_recompute_lease?.holder).toBe('process-a')
    })
  })

  test('uses cached observed_hr_max from settings instead of scanning', async () => {
    const getMaxObservedHr = vi.fn(async () => 195)

    const deps = makeDeps({
      getMaxObservedHr,
      getUserSettings: async () => ({
        birth_date: '1985-06-15',
        sex: 'male' as const,
        training_load: { observed_hr_max: 192 },
      }),
    })

    const result = await computeTrainingLoad(
      deps,
      'testuser',
      new Date('2024-01-01T00:00:00Z'),
      new Date('2024-01-07T00:00:00Z'),
    )

    expect(getMaxObservedHr).not.toHaveBeenCalled()
    expect(result.settings.hr_max).toBe(192)
  })

  test('falls back to expensive scan when no cached observed_hr_max', async () => {
    const getMaxObservedHr = vi.fn(async () => 195)
    const { getUserSettings, mutateTrainingLoadSettings, state } = statefulSettings()

    const deps = makeDeps({ getMaxObservedHr, getUserSettings, mutateTrainingLoadSettings })

    const result = await computeTrainingLoad(
      deps,
      'testuser',
      new Date('2024-01-01T00:00:00Z'),
      new Date('2024-01-07T00:00:00Z'),
    )

    expect(getMaxObservedHr).toHaveBeenCalled()
    expect(result.settings.hr_max).toBe(195)
    // Wait a tick for the fire-and-forget to resolve
    await new Promise((resolve) => setTimeout(resolve, 10))
    expect(state.training_load.observed_hr_max).toBe(195)
  })

  test('does not cache observed_hr_max when value is <= 100', async () => {
    const getMaxObservedHr = vi.fn(async () => 80)
    const { getUserSettings, mutateTrainingLoadSettings, state } = statefulSettings()

    const deps = makeDeps({ getMaxObservedHr, getUserSettings, mutateTrainingLoadSettings })

    await computeTrainingLoad(
      deps,
      'testuser',
      new Date('2024-01-01T00:00:00Z'),
      new Date('2024-01-07T00:00:00Z'),
    )

    // Should NOT cache a low value (likely resting HR, not max)
    await new Promise((resolve) => setTimeout(resolve, 10))
    expect(state.training_load.observed_hr_max).toBeUndefined()
  })
})

describe('recomputeImpulseBuckets', () => {
  const makeDeps = (overrides: Partial<TrainingLoadDeps> = {}): TrainingLoadDeps => ({
    deleteImpulseBuckets: async () => 0,
    getActiveCalories: async () => [],
    getActivityTypeDefinitions: async () => [],
    getEarliestExerciseStart: async () => undefined,
    getEarliestImpulseBucket: async () => undefined,
    getExercises: async () => [],
    getHourlyCalorieSums: async () => [],
    getHrSamples: async () => [],
    getHrSamplesForWindows: async (_user, windows) => windows.map(() => []),
    getImpulseBuckets: async () => [],
    getLatestRestingHr: async () => 60,
    getMaxObservedHr: async () => 190,
    getUserSettings: async () => ({ birth_date: '1985-06-15', sex: 'male' as const }),
    onRecomputeError: vi.fn(),
    recomputeWaitMs: 5000,
    leaseHolder: 'process-a',
    mutateTrainingLoadSettings: async (_user, mutate) => mutate(undefined),
    recomputing: new Map(),
    writeImpulseBuckets: async () => {},
    ...overrides,
  })

  test('returns 0 hours when fromHour is in the future', async () => {
    const deps = makeDeps()
    const futureHour = new Date(Date.now() + 2 * 3600_000)
    const result = await recomputeImpulseBuckets(deps, 'testuser', futureHour)
    expect(result.hours_computed).toBe(0)
  })

  test('computes training impulse from exercises with per-exercise HR', async () => {
    const writtenPoints: TimeSeriesPoint[] = []
    const { getUserSettings, mutateTrainingLoadSettings, state } = statefulSettings({
      impulse_watermark: '2024-01-03T00:00:00.000Z',
    })

    const exerciseStart = new Date('2024-01-03T10:00:00Z')
    const exerciseEnd = new Date('2024-01-03T11:00:00Z')
    const getHrSamplesForWindows = vi.fn(async (_user: string, windows: { start: Date; end: Date }[]) =>
      windows.map((w) =>
        w.start.getTime() === exerciseStart.getTime()
          ? [
              [new Date('2024-01-03T10:00:00Z'), 150] as [Date, number],
              [new Date('2024-01-03T10:30:00Z'), 160] as [Date, number],
            ]
          : [],
      ),
    )

    const deps = makeDeps({
      getExercises: async (_, start, end) => {
        if (start <= exerciseStart && end >= exerciseEnd) {
          return [makeActivity('ex1', '2024-01-03T10:00:00Z', '2024-01-03T11:00:00Z', 'Running')]
        }
        return []
      },
      getHrSamplesForWindows,
      getUserSettings,
      mutateTrainingLoadSettings,
      writeImpulseBuckets: async (_, points) => {
        writtenPoints.push(...points)
      },
    })

    // Use a fromHour just before the exercise
    const result = await recomputeImpulseBuckets(deps, 'testuser', new Date('2024-01-03T00:00:00Z'))

    expect(result.hours_computed).toBeGreaterThan(0)

    const trainingPoints = writtenPoints.filter((p) => p.metric === 'training_impulse')
    expect(trainingPoints.length).toBeGreaterThan(0)
    expect(trainingPoints.some((p) => p.value > 0)).toBe(true)

    expect(state.training_load.impulse_watermark).toBeUndefined()
    // One HR read for the chunk holding the exercise, none for chunks without exercises
    expect(getHrSamplesForWindows).toHaveBeenCalledTimes(1)
    expect(getHrSamplesForWindows).toHaveBeenCalledWith('testuser', [
      { end: exerciseEnd, start: exerciseStart },
    ])
  })

  test('computes activity impulse from hourly calorie sums', async () => {
    const writtenPoints: TimeSeriesPoint[] = []

    const deps = makeDeps({
      getHourlyCalorieSums: async () => [
        [new Date('2024-01-03T10:00:00Z'), 200] as [Date, number],
        [new Date('2024-01-03T14:00:00Z'), 150] as [Date, number],
      ],
      writeImpulseBuckets: async (_, points) => {
        writtenPoints.push(...points)
      },
    })

    const result = await recomputeImpulseBuckets(deps, 'testuser', new Date('2024-01-03T00:00:00Z'))

    expect(result.hours_computed).toBeGreaterThan(0)
    const activityPoints = writtenPoints.filter((p) => p.metric === 'activity_impulse')
    expect(activityPoints.length).toBe(2)
    expect(activityPoints.every((p) => p.value > 0)).toBe(true)
  })

  test('processes large ranges in chunks without loading all data at once', async () => {
    const exerciseCalls: [Date, Date][] = []
    const calorieCalls: [Date, Date][] = []

    const deps = makeDeps({
      getExercises: async (_, start, end) => {
        exerciseCalls.push([start, end])
        return []
      },
      getHourlyCalorieSums: async (_, start, end) => {
        calorieCalls.push([start, end])
        return []
      },
    })

    // 120 days / 28 days per chunk = 5 chunks
    await recomputeImpulseBuckets(deps, 'testuser', floorToHour(new Date(Date.now() - 120 * DAY_MS)))

    expect(exerciseCalls.length).toBeGreaterThanOrEqual(4)
    expect(calorieCalls.length).toBeGreaterThanOrEqual(4)

    // Verify chunk boundaries don't overlap (each call has distinct start/end)
    for (let i = 1; i < exerciseCalls.length; i++) {
      expect(exerciseCalls[i]![0].getTime()).toBe(exerciseCalls[i - 1]![1].getTime())
    }
  })

  test('replaces each 28-day chunk and moves the watermark past it; the last one clears it', async () => {
    const fromHour = new Date(getCurrentHourStart().getTime() - 60 * DAY_MS)
    const events: string[] = []
    const store = statefulSettings({ impulse_watermark: fromHour.toISOString(), observed_hr_max: 190 })
    const deps = makeDeps({
      deleteImpulseBuckets: async (_user, metric, _source, start, end) => {
        if (metric === 'training_impulse') events.push(`delete ${start.toISOString()} ${end.toISOString()}`)
        return 0
      },
      getHourlyCalorieSums: async (_user, start) => [[start, 100]],
      getUserSettings: store.getUserSettings,
      mutateTrainingLoadSettings: async (user, mutate) => {
        const stored = await store.mutateTrainingLoadSettings(user, mutate)
        events.push(`watermark ${stored?.impulse_watermark}`)
        return stored
      },
      writeImpulseBuckets: async (_user, points) => {
        events.push(`write ${points.map((p) => p.time.toISOString()).join(',')}`)
      },
    })

    const result = await recomputeImpulseBuckets(deps, 'testuser', fromHour)

    const at = (days: number) => new Date(fromHour.getTime() + days * DAY_MS).toISOString()
    const currentHour = getCurrentHourStart().toISOString()
    expect(events).toEqual([
      `delete ${at(0)} ${at(28)}`,
      `write ${at(0)}`,
      `watermark ${at(28)}`,
      `delete ${at(28)} ${at(56)}`,
      `write ${at(28)}`,
      `watermark ${at(56)}`,
      `delete ${at(56)} ${currentHour}`,
      `write ${at(56)}`,
      'watermark undefined',
    ])
    expect(result.hours_computed).toBe(3)
  })

  describe('dirty marks made during a run', () => {
    const markDuring = (
      state: { training_load: TrainingLoadSettings },
      callIndex: number,
      from: Date,
    ): TrainingLoadDeps['deleteImpulseBuckets'] => {
      let calls = 0
      return async (_user, metric) => {
        if (metric === 'training_impulse' && calls++ === callIndex) {
          state.training_load = withDirtyMark(state.training_load, from)
        }
        return 0
      }
    }

    test('one set before the chunk start moves the run back and is not overwritten', async () => {
      const currentHour = getCurrentHourStart()
      const fromHour = new Date(currentHour.getTime() - 40 * DAY_MS)
      const movedBack = new Date(fromHour.getTime() - 10 * DAY_MS + 30 * 60_000)
      const { getUserSettings, mutateTrainingLoadSettings, state } = statefulSettings({
        impulse_watermark: fromHour.toISOString(),
        observed_hr_max: 190,
      })
      const deleteImpulseBuckets = vi.fn(markDuring(state, 0, movedBack))
      const deps = makeDeps({ deleteImpulseBuckets, getUserSettings, mutateTrainingLoadSettings })

      const result = await recomputeImpulseBuckets(deps, 'testuser', fromHour)

      const restart = floorToHour(movedBack)
      expect(runStarts(deleteImpulseBuckets).map((d) => d.toISOString())).toEqual([
        fromHour.toISOString(),
        restart.toISOString(),
      ])
      expect(await writtenValues(mutateTrainingLoadSettings, 'impulse_watermark')).toEqual([
        movedBack.toISOString(),
        new Date(restart.getTime() + 28 * DAY_MS).toISOString(),
        undefined,
      ])
      expect(state.training_load.impulse_watermark).toBeUndefined()
      expect(result.covered_from).toEqual(restart)
    })

    test('one set inside the chunk while it is computed is not overwritten: the chunk is redone', async () => {
      const currentHour = getCurrentHourStart()
      const fromHour = new Date(currentHour.getTime() - 40 * DAY_MS)
      const inside = new Date(fromHour.getTime() + 5 * DAY_MS)
      const { getUserSettings, mutateTrainingLoadSettings, state } = statefulSettings({
        impulse_watermark: fromHour.toISOString(),
        observed_hr_max: 190,
      })
      const deleteImpulseBuckets = vi.fn(markDuring(state, 0, inside))
      const deps = makeDeps({ deleteImpulseBuckets, getUserSettings, mutateTrainingLoadSettings })

      await recomputeImpulseBuckets(deps, 'testuser', fromHour)

      const firstStored = (await mutateTrainingLoadSettings.mock.results[0]!.value) as TrainingLoadSettings
      expect(firstStored.impulse_watermark).toBe(fromHour.toISOString())
      const trainingStarts = deleteImpulseBuckets.mock.calls
        .filter(([, metric]) => metric === 'training_impulse')
        .map(([, , , start]) => start.toISOString())
      expect(trainingStarts.slice(0, 2)).toEqual([fromHour.toISOString(), fromHour.toISOString()])
      expect(state.training_load.impulse_watermark).toBeUndefined()
    })

    test('one at exactly the stored watermark is still seen', async () => {
      const currentHour = getCurrentHourStart()
      const fromHour = new Date(currentHour.getTime() - 40 * DAY_MS)
      const secondChunk = new Date(fromHour.getTime() + 28 * DAY_MS)
      const { getUserSettings, mutateTrainingLoadSettings, state } = statefulSettings({
        impulse_watermark: fromHour.toISOString(),
        observed_hr_max: 190,
      })
      const deleteImpulseBuckets = vi.fn(markDuring(state, 1, secondChunk))
      const deps = makeDeps({ deleteImpulseBuckets, getUserSettings, mutateTrainingLoadSettings })

      await recomputeImpulseBuckets(deps, 'testuser', fromHour)

      const trainingStarts = deleteImpulseBuckets.mock.calls
        .filter(([, metric]) => metric === 'training_impulse')
        .map(([, , , start]) => start.toISOString())
      expect(trainingStarts).toEqual([
        fromHour.toISOString(),
        secondChunk.toISOString(),
        secondChunk.toISOString(),
      ])
      expect(state.training_load.impulse_watermark).toBeUndefined()
    })

    test('a redone chunk counts its hours once', async () => {
      const currentHour = getCurrentHourStart()
      const fromHour = new Date(currentHour.getTime() - 10 * DAY_MS)
      const { getUserSettings, mutateTrainingLoadSettings, state } = statefulSettings({
        impulse_watermark: fromHour.toISOString(),
        observed_hr_max: 190,
      })
      const deps = makeDeps({
        deleteImpulseBuckets: markDuring(state, 0, fromHour),
        getHourlyCalorieSums: async (_user, start) => [[start, 100]],
        getUserSettings,
        mutateTrainingLoadSettings,
      })

      const result = await recomputeImpulseBuckets(deps, 'testuser', fromHour)

      expect(result.hours_computed).toBe(1)
    })
  })

  test('a fromHour in the current hour clears a set watermark', async () => {
    const { getUserSettings, mutateTrainingLoadSettings, state } = statefulSettings({
      impulse_watermark: getCurrentHourStart().toISOString(),
    })
    const deleteImpulseBuckets = vi.fn(async () => 0)
    const deps = makeDeps({ deleteImpulseBuckets, getUserSettings, mutateTrainingLoadSettings })

    await recomputeImpulseBuckets(deps, 'testuser', getCurrentHourStart())

    expect(state.training_load.impulse_watermark).toBeUndefined()
    expect(deleteImpulseBuckets).not.toHaveBeenCalled()
  })

  test('uses cached observed_hr_max and skips expensive scan', async () => {
    const getMaxObservedHr = vi.fn(async () => 195)

    const deps = makeDeps({
      getMaxObservedHr,
      getUserSettings: async () => ({
        birth_date: '1985-06-15',
        sex: 'male' as const,
        training_load: { observed_hr_max: 188 },
      }),
    })

    await recomputeImpulseBuckets(deps, 'testuser', new Date('2024-01-03T00:00:00Z'))

    expect(getMaxObservedHr).not.toHaveBeenCalled()
  })

  test('caches observed_hr_max after expensive scan', async () => {
    const getMaxObservedHr = vi.fn(async () => 195)
    const { getUserSettings, mutateTrainingLoadSettings, state } = statefulSettings({
      impulse_watermark: '2024-01-03T00:00:00.000Z',
    })
    const deps = makeDeps({ getMaxObservedHr, getUserSettings, mutateTrainingLoadSettings })

    await recomputeImpulseBuckets(deps, 'testuser', new Date('2024-01-03T00:00:00Z'))

    expect(getMaxObservedHr).toHaveBeenCalled()
    expect(state.training_load.observed_hr_max).toBe(195)
    expect(state.training_load.impulse_watermark).toBeUndefined()
  })
})

describe('aggregateTrainingLoadPoints', () => {
  const makePoint = (
    hourIso: string,
    trainingImpulse: number,
    activityImpulse: number,
    atl: number,
    ctl: number,
    tsb: number,
  ) => ({
    activity_impulse: activityImpulse,
    atl,
    ctl,
    time: hourIso,
    training_impulse: trainingImpulse,
    tsb,
  })

  test('returns points unchanged for 1h bucket size', () => {
    const points = [
      makePoint('2024-01-01T00:00:00.000Z', 10, 5, 3, 2, -1),
      makePoint('2024-01-01T01:00:00.000Z', 0, 2, 3.1, 2.1, -1),
    ]
    const result = aggregateTrainingLoadPoints(points, '1h')
    expect(result).toBe(points) // same reference, not a copy
  })

  test('returns empty array for empty input', () => {
    expect(aggregateTrainingLoadPoints([], '1d')).toEqual([])
  })

  test('aggregates hourly points into daily buckets', () => {
    const points = [
      makePoint('2024-01-01T00:00:00.000Z', 10, 5, 2, 10, 8),
      makePoint('2024-01-01T06:00:00.000Z', 20, 3, 5, 11, 6),
      makePoint('2024-01-01T12:00:00.000Z', 0, 8, 4, 12, 8),
      makePoint('2024-01-01T23:00:00.000Z', 5, 2, 3, 13, 10),
      makePoint('2024-01-02T00:00:00.000Z', 15, 4, 6, 14, 8),
      makePoint('2024-01-02T12:00:00.000Z', 0, 1, 5, 15, 10),
    ]

    const result = aggregateTrainingLoadPoints(points, '1d')
    expect(result).toHaveLength(2)

    // Day 1: sums impulses, peak ATL=5 (06:00), last CTL/TSB from 23:00
    expect(result[0]!.time).toBe('2024-01-01T00:00:00.000Z')
    expect(result[0]!.training_impulse).toBe(35) // 10+20+0+5
    expect(result[0]!.activity_impulse).toBe(18) // 5+3+8+2
    expect(result[0]!.atl).toBe(5) // peak
    expect(result[0]!.ctl).toBe(13) // from 23:00 point
    expect(result[0]!.tsb).toBe(10) // from 23:00 point

    // Day 2: sums impulses, peak ATL=6, last CTL/TSB from 12:00
    expect(result[1]!.time).toBe('2024-01-02T00:00:00.000Z')
    expect(result[1]!.training_impulse).toBe(15) // 15+0
    expect(result[1]!.activity_impulse).toBe(5) // 4+1
    expect(result[1]!.atl).toBe(6) // peak
    expect(result[1]!.ctl).toBe(15) // from 12:00 point
    expect(result[1]!.tsb).toBe(10) // from 12:00 point
  })

  test('aggregates into weekly buckets', () => {
    const points = [
      // Week starting 2024-01-01 (Monday)
      makePoint('2024-01-01T00:00:00.000Z', 10, 5, 3, 10, 7),
      makePoint('2024-01-03T12:00:00.000Z', 20, 8, 7, 12, 5),
      makePoint('2024-01-07T23:00:00.000Z', 5, 2, 4, 14, 10),
      // Week starting 2024-01-08 (Monday)
      makePoint('2024-01-08T06:00:00.000Z', 30, 10, 8, 16, 8),
    ]

    const result = aggregateTrainingLoadPoints(points, '1w')
    expect(result).toHaveLength(2)

    // Week 1: training=35, activity=15, peak ATL=7, last from Jan 7 23:00
    expect(result[0]!.training_impulse).toBe(35)
    expect(result[0]!.activity_impulse).toBe(15)
    expect(result[0]!.atl).toBe(7)
    expect(result[0]!.ctl).toBe(14)

    // Week 2: single point
    expect(result[1]!.training_impulse).toBe(30)
    expect(result[1]!.atl).toBe(8)
  })

  test('rounds aggregated impulses to 2 decimal places', () => {
    const points = [
      makePoint('2024-01-01T00:00:00.000Z', 1.111, 2.222, 1, 1, 0),
      makePoint('2024-01-01T12:00:00.000Z', 3.333, 4.444, 2, 2, 0),
    ]
    const result = aggregateTrainingLoadPoints(points, '1d')
    expect(result[0]!.training_impulse).toBe(4.44) // 1.111+3.333=4.444 → rounded
    expect(result[0]!.activity_impulse).toBe(6.67) // 2.222+4.444=6.666 → rounded
  })
})
