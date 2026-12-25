import { beforeEach, describe, expect, test, vi } from 'vitest'

import * as db from '../../db/index.ts'
import { inProcessUserRegex } from '../../test/in-process-user-regex.ts'
import { getGenericCorrelation } from './generic.ts'

vi.mock('../../db', () => ({
  getEffectiveActivitiesInRange: vi.fn(),
  getProductivity: vi.fn(),
  getTimeSeries: vi.fn(),
}))

describe('getGenericCorrelation', () => {
  beforeEach(() => {
    vi.clearAllMocks()
  })

  describe('single trigger with tag outcome', () => {
    test('correlates tag trigger with tag outcome', async () => {
      // Use dates relative to now so they fall within the period
      const now = new Date()
      const day1 = new Date(now.getTime() - 10 * 24 * 60 * 60 * 1000) // 10 days ago
      day1.setHours(10, 0, 0, 0)
      const day1Later = new Date(day1.getTime() + 8 * 60 * 60 * 1000) // 8 hours later
      const day2 = new Date(now.getTime() - 9 * 24 * 60 * 60 * 1000) // 9 days ago
      day2.setHours(10, 0, 0, 0)

      vi.mocked(db.getEffectiveActivitiesInRange).mockResolvedValue([
        { external_id: 't1', source: 'manual' as const, start_time: day1, activity_type: 'meditation' },
        { external_id: 't2', source: 'manual' as const, start_time: day2, activity_type: 'meditation' },
        { external_id: 'o1', source: 'manual' as const, start_time: day1Later, activity_type: 'fatcoffee' },
      ])
      vi.mocked(db.getProductivity).mockResolvedValue([])
      vi.mocked(db.getTimeSeries).mockResolvedValue([])

      const result = await getGenericCorrelation(
        'testuser',
        [{ pattern: 'meditation', type: 'tag' }],
        { pattern: 'fatcoffee', type: 'tag' },
        ['24h'],
        90,
      )

      expect(result.triggers).toHaveLength(1)
      expect(result.triggers[0].type).toBe('tag')
      expect(result.outcome.type).toBe('tag')
      expect(result.windows_matched).toBe(2)
      expect(result.post_trigger['24h']).toBeDefined()
    })
  })

  describe('single trigger with metric outcome', () => {
    test('correlates activity trigger with weight metric', async () => {
      const now = new Date()

      // Week 1: Exercise 3 times, then weight measured
      const week1Day1 = new Date(now.getTime() - 20 * 24 * 60 * 60 * 1000) // 20 days ago
      week1Day1.setHours(10, 0, 0, 0)
      const week1Day2 = new Date(week1Day1.getTime() + 24 * 60 * 60 * 1000)
      const week1Day3 = new Date(week1Day1.getTime() + 2 * 24 * 60 * 60 * 1000)
      const week1WeightDay = new Date(week1Day1.getTime() + 4 * 24 * 60 * 60 * 1000)
      week1WeightDay.setHours(8, 0, 0, 0)

      // Week 2: No exercise, weight measured (baseline)
      const week2WeightDay = new Date(week1Day1.getTime() + 11 * 24 * 60 * 60 * 1000)
      week2WeightDay.setHours(8, 0, 0, 0)

      vi.mocked(db.getEffectiveActivitiesInRange).mockResolvedValue([
        {
          activity_type: 'exercise' as const,
          end_time: new Date(week1Day1.getTime() + 3600000),
          id: 'e1',
          source: 'health_connect' as const,
          start_time: week1Day1,
        },
        {
          activity_type: 'exercise' as const,
          end_time: new Date(week1Day2.getTime() + 3600000),
          id: 'e2',
          source: 'health_connect' as const,
          start_time: week1Day2,
        },
        {
          activity_type: 'exercise' as const,
          end_time: new Date(week1Day3.getTime() + 3600000),
          id: 'e3',
          source: 'health_connect' as const,
          start_time: week1Day3,
        },
      ])
      vi.mocked(db.getEffectiveActivitiesInRange).mockResolvedValue([])
      vi.mocked(db.getProductivity).mockResolvedValue([])
      vi.mocked(db.getTimeSeries).mockResolvedValue([
        [week1WeightDay, 80.5],
        [week2WeightDay, 81.2],
      ] as [Date, number][])

      const result = await getGenericCorrelation(
        'testuser',
        [{ min_count: 3, pattern: 'exercise', type: 'activity', window_days: 7 }],
        { metric: 'weight', type: 'metric' },
        ['7d'],
        30,
      )

      expect(result.triggers).toHaveLength(1)
      expect(result.outcome.type).toBe('metric')
      if (result.outcome.type === 'metric') {
        expect(result.outcome.metric).toBe('weight')
      }
      expect(result.post_trigger['7d']).toBeDefined()
      expect(result.baseline).toBeDefined()
    })
  })

  describe('compound triggers', () => {
    test('correlates multiple conditions (exercise 3x AND fatcoffee 5x in a week)', async () => {
      // Set up a week with both conditions met, using relative dates
      const now = new Date()
      const baseDate = new Date(now.getTime() - 20 * 24 * 60 * 60 * 1000) // 20 days ago
      baseDate.setHours(10, 0, 0, 0)

      const exercises = []
      const tags = []

      // 3 exercise sessions over 3 days
      for (let i = 0; i < 3; i++) {
        const day = new Date(baseDate.getTime() + i * 24 * 60 * 60 * 1000)
        exercises.push({
          activity_type: 'exercise' as const,
          end_time: new Date(day.getTime() + 3600000),
          id: `e${i}`,
          source: 'health_connect' as const,
          start_time: day,
        })
      }

      // 5 fatcoffee tags over 5 days
      for (let i = 0; i < 5; i++) {
        const day = new Date(baseDate.getTime() + i * 24 * 60 * 60 * 1000)
        tags.push({
          external_id: `fc${i}`,
          source: 'manual' as const,
          start_time: new Date(day.getTime() + 6 * 60 * 60 * 1000), // Morning coffee
          activity_type: 'fatcoffee',
        })
      }

      // Weight measurement after the week
      const weightDay = new Date(baseDate.getTime() + 10 * 24 * 60 * 60 * 1000)

      vi.mocked(db.getEffectiveActivitiesInRange).mockResolvedValue([...exercises, ...tags])
      vi.mocked(db.getProductivity).mockResolvedValue([])
      vi.mocked(db.getTimeSeries).mockResolvedValue([[weightDay, 79.5]] as [Date, number][])

      const result = await getGenericCorrelation(
        'testuser',
        [
          { min_count: 3, pattern: 'exercise', type: 'activity', window_days: 7 },
          { min_count: 5, pattern: 'fatcoffee', type: 'tag', window_days: 7 },
        ],
        { metric: 'weight', type: 'metric' },
        ['7d', '14d'],
        90,
      )

      expect(result.triggers).toHaveLength(2)
      expect(result.windows_matched).toBeGreaterThanOrEqual(1)
      expect(result.post_trigger['7d']).toBeDefined()
      expect(result.post_trigger['14d']).toBeDefined()
    })

    test('returns zero windows when compound conditions not all met', async () => {
      const now = new Date()
      const baseDate = new Date(now.getTime() - 15 * 24 * 60 * 60 * 1000) // 15 days ago
      baseDate.setHours(10, 0, 0, 0)

      // Only 2 exercise sessions (need 3)
      vi.mocked(db.getEffectiveActivitiesInRange).mockResolvedValue([
        {
          activity_type: 'exercise' as const,
          end_time: new Date(baseDate.getTime() + 3600000),
          id: 'e1',
          source: 'health_connect' as const,
          start_time: baseDate,
        },
        {
          activity_type: 'exercise' as const,
          end_time: new Date(baseDate.getTime() + 24 * 60 * 60 * 1000 + 3600000),
          id: 'e2',
          source: 'health_connect' as const,
          start_time: new Date(baseDate.getTime() + 24 * 60 * 60 * 1000),
        },
      ])
      // 5 fatcoffee tags (this condition is met)
      const tags = []
      for (let i = 0; i < 5; i++) {
        tags.push({
          external_id: `fc${i}`,
          source: 'manual' as const,
          start_time: new Date(baseDate.getTime() + i * 24 * 60 * 60 * 1000),
          activity_type: 'fatcoffee',
        })
      }
      vi.mocked(db.getEffectiveActivitiesInRange).mockResolvedValue(tags)
      vi.mocked(db.getProductivity).mockResolvedValue([])
      vi.mocked(db.getTimeSeries).mockResolvedValue([])

      const result = await getGenericCorrelation(
        'testuser',
        [
          { min_count: 3, pattern: 'exercise', type: 'activity', window_days: 7 },
          { min_count: 5, pattern: 'fatcoffee', type: 'tag', window_days: 7 },
        ],
        { metric: 'weight', type: 'metric' },
        ['7d'],
        30,
      )

      expect(result.windows_matched).toBe(0)
    })
  })

  describe('productivity outcome', () => {
    test('correlates meditation with productive time', async () => {
      const now = new Date()
      const day1 = new Date(now.getTime() - 5 * 24 * 60 * 60 * 1000) // 5 days ago
      day1.setHours(7, 0, 0, 0)
      const day1Work = new Date(day1.getTime() + 2 * 60 * 60 * 1000) // 2 hours later (9am)

      vi.mocked(db.getEffectiveActivitiesInRange).mockResolvedValue([
        { external_id: 't1', source: 'manual' as const, start_time: day1, activity_type: 'meditation' },
      ])
      vi.mocked(db.getProductivity).mockResolvedValue([
        {
          activity: 'vscode',
          category: 'Software Development',
          duration_sec: 7200, // 2 hours
          end_time: new Date(day1Work.getTime() + 7200000),
          productivity: 2,
          start_time: day1Work,
        },
      ])
      vi.mocked(db.getTimeSeries).mockResolvedValue([])

      const result = await getGenericCorrelation(
        'testuser',
        [{ pattern: 'meditation', type: 'tag' }],
        { category: 'Software Development', type: 'productivity' },
        ['12h', '24h'],
        30,
      )

      expect(result.outcome.type).toBe('productivity')
      if (result.outcome.type === 'productivity') {
        expect(result.outcome.category).toBe('Software Development')
      }
      expect(result.post_trigger['12h']).toBeDefined()
      const lag12h = result.post_trigger['12h'] as { total_minutes: number }
      expect(lag12h.total_minutes).toBeGreaterThan(0)
    })
  })

  describe('metric baseline comparison', () => {
    test('calculates delta from baseline for metric outcomes', async () => {
      const now = new Date()

      // Week with exercise -> weight measured
      const exerciseDay = new Date(now.getTime() - 15 * 24 * 60 * 60 * 1000) // 15 days ago
      exerciseDay.setHours(10, 0, 0, 0)
      const postExerciseWeight = new Date(exerciseDay.getTime() + 4 * 24 * 60 * 60 * 1000)
      postExerciseWeight.setHours(8, 0, 0, 0)

      // Week without exercise -> weight measured (baseline)
      const baselineWeight = new Date(exerciseDay.getTime() + 11 * 24 * 60 * 60 * 1000)
      baselineWeight.setHours(8, 0, 0, 0)

      vi.mocked(db.getEffectiveActivitiesInRange).mockResolvedValue([
        {
          activity_type: 'exercise' as const,
          end_time: new Date(exerciseDay.getTime() + 3600000),
          id: 'e1',
          source: 'health_connect' as const,
          start_time: exerciseDay,
        },
      ])
      vi.mocked(db.getEffectiveActivitiesInRange).mockResolvedValue([])
      vi.mocked(db.getProductivity).mockResolvedValue([])
      vi.mocked(db.getTimeSeries).mockResolvedValue([
        [postExerciseWeight, 79.0], // After exercise
        [baselineWeight, 80.5], // Baseline (no exercise that week)
      ] as [Date, number][])

      const result = await getGenericCorrelation(
        'testuser',
        [{ pattern: 'exercise', type: 'activity' }],
        { metric: 'weight', type: 'metric' },
        ['7d'],
        30,
      )

      const lag7d = result.post_trigger['7d'] as { mean: number | null; delta_from_baseline: number | null }
      const baseline = result.baseline as { mean: number | null }
      expect(lag7d.mean).toBeDefined()
      expect(baseline.mean).toBeDefined()
      expect(lag7d.delta_from_baseline).toBeDefined()
    })
  })

  describe('time-weighted metric outcome', () => {
    const at = (iso: string, offsetSec = 0) => new Date(Date.parse(iso) + offsetSec * 1000)
    const oneHz = (iso: string, seconds: number, value: number): [Date, number][] =>
      Array.from({ length: seconds }, (_, i) => [at(iso, i), value])
    const everyFiveMinutes = (iso: string, count: number, value: number): [Date, number][] =>
      Array.from({ length: count }, (_, i) => [at(iso, i * 300), value])
    const samples: [Date, number][] = [
      ...oneHz('2024-01-03T12:00:00Z', 3600, 100),
      ...everyFiveMinutes('2024-01-03T14:00:00Z', 12, 60),
      ...oneHz('2024-01-06T08:00:00Z', 300, 100),
      [at('2024-01-06T09:00:00Z'), 60],
    ]

    const run = (metric: string) => {
      vi.mocked(db.getEffectiveActivitiesInRange).mockResolvedValue([
        {
          activity_type: 'run',
          id: 'r1',
          source: 'manual' as const,
          start_time: at('2024-01-03T10:00:00Z'),
        },
      ])
      vi.mocked(db.getProductivity).mockResolvedValue([])
      vi.mocked(db.getTimeSeries).mockResolvedValue(samples)
      return getGenericCorrelation(
        'testuser',
        [{ pattern: 'run', type: 'activity' }],
        { metric, type: 'metric' },
        ['24h'],
        90,
        undefined,
        {
          periodEnd: '2024-01-10',
          periodStart: '2024-01-01',
        },
      )
    }

    test('averages heart rate per 5-minute bin, so a 1 Hz recording does not dominate', async () => {
      const result = await run('heart_rate')

      expect(result.post_trigger['24h']).toEqual({
        bin_count: 24,
        delta_from_baseline: 0,
        mean: 80,
        sample_count: 3612,
        stddev: expect.any(Number),
      })
      expect(result.baseline).toEqual({
        bin_count: 2,
        mean: 80,
        sample_count: 301,
        stddev: expect.any(Number),
      })
    })

    test('pools the samples of a metric that is not time-weighted', async () => {
      const result = await run('weight')

      const lag = result.post_trigger['24h'] as { mean: number; sample_count: number }
      expect(lag).not.toHaveProperty('bin_count')
      expect(lag.sample_count).toBe(3612)
      expect(lag.mean).toBeCloseTo(99.87, 2)
      expect(result.baseline).not.toHaveProperty('bin_count')
    })
  })

  test('searches for a pattern that is no valid regular expression as plain text', async () => {
    const at = (iso: string) => new Date(iso)
    vi.mocked(db.getEffectiveActivitiesInRange).mockResolvedValue([
      { activity_type: 'Tea (green)', source: 'manual', start_time: at('2024-01-10T08:00:00Z') },
      { activity_type: 'tea', source: 'manual', start_time: at('2024-01-12T08:00:00Z') },
    ])
    vi.mocked(db.getProductivity).mockResolvedValue([
      {
        activity: 'c++ (ide)',
        category: 'Coding (work)',
        duration_sec: 600,
        source: 'manual',
        start_time: at('2024-01-10T09:00:00Z'),
      },
      {
        activity: 'other',
        category: 'Coding (work)',
        duration_sec: 600,
        source: 'manual',
        start_time: at('2024-01-10T10:00:00Z'),
      },
    ] as unknown as Awaited<ReturnType<typeof db.getProductivity>>)

    const result = await getGenericCorrelation(
      'testuser',
      [{ pattern: 'tea (', type: 'tag' }],
      { app: 'C++ (', category: '(work', type: 'productivity' },
      ['24h'],
      90,
      undefined,
      { periodEnd: '2024-01-31', periodStart: '2024-01-01' },
      inProcessUserRegex,
    )

    expect(result.windows_matched).toBe(1)
    expect(result.post_trigger['24h']).toMatchObject({ total_minutes: 10 })
  })

  describe('regime scoping (averaging path)', () => {
    test('honors period_start/period_end for a tag outcome', async () => {
      vi.mocked(db.getEffectiveActivitiesInRange).mockResolvedValue([])
      vi.mocked(db.getProductivity).mockResolvedValue([])
      vi.mocked(db.getTimeSeries).mockResolvedValue([])

      const result = await getGenericCorrelation(
        'testuser',
        [{ pattern: 'meditation', type: 'tag' }],
        { pattern: 'headache', type: 'tag' },
        ['24h'],
        90,
        undefined,
        { periodEnd: '2024-01-31', periodStart: '2024-01-01' },
      )

      // Regime window is used instead of the trailing 90 days.
      expect(result.period.start).toBe('2024-01-01T00:00:00.000Z')
      expect(result.period.end).toBe('2024-01-31T23:59:59.999Z')
      // 31 inclusive days in January.
      expect(result.period.days).toBe(31)
    })
  })

  describe('event outcome (presence-only metric)', () => {
    test('routes to the exposure-corrected engine with collapsed onsets', async () => {
      // Scoped regime; back_pain is presence-only so use denominator 'all'.
      const day = (iso: string) => new Date(`${iso}T08:00:00Z`)

      // Tag "leak" triggers, some the day before a flare.
      vi.mocked(db.getEffectiveActivitiesInRange).mockResolvedValue([
        { source: 'manual', start_time: day('2024-01-09'), activity_type: 'leak' },
        { source: 'manual', start_time: day('2024-01-19'), activity_type: 'leak' },
        { source: 'manual', start_time: day('2024-01-05'), activity_type: 'leak' },
      ] as unknown as Awaited<ReturnType<typeof db.getEffectiveActivitiesInRange>>)
      vi.mocked(db.getProductivity).mockResolvedValue([])
      // back_pain flares: a 3-day episode from the 10th, plus a single on the 20th.
      vi.mocked(db.getTimeSeries).mockResolvedValue([
        [day('2024-01-10'), 5],
        [day('2024-01-11'), 5],
        [day('2024-01-12'), 5],
        [day('2024-01-20'), 5],
      ])

      const result = await getGenericCorrelation(
        'testuser',
        [{ pattern: 'leak', type: 'tag' }],
        { collapse_gap_days: 3, metric: 'back_pain', source: 'metric', type: 'event' },
        ['48h'],
        90,
        undefined,
        { denominator: 'all', periodEnd: '2024-01-31', periodStart: '2024-01-01' },
      )

      expect(result.event_outcome).toBeDefined()
      // The 3-day episode collapses to one onset, plus the single flare = 2.
      expect(result.event_outcome!.onsets).toBe(2)
      expect(result.event_outcome!.outcome_days).toBe(4)
      expect(result.event_outcome!.denominator).toBe('all')
      expect(result.event_outcome!.known_days).toBe(31)
      const lag = result.event_outcome!.per_lag[0]
      // Both onsets had a leak the day before -> both exposed.
      expect(lag.onsets_exposed).toBe(2)
      expect(lag.reverse_conditional).toBe(1)
      // Legacy averaging fields are empty in event mode.
      expect(result.post_trigger).toEqual({})
    })
  })
})
