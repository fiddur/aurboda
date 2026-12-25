/**
 * Integration tests for the shared dashboard data resolver.
 *
 * The resolver is the public-dashboard security boundary: it takes only
 * `(user, config)` — there is no request/viewer input it could leak through —
 * and returns a map keyed by widget id with a minimal projection per widget.
 * These tests run every widget type against a real (empty) database to verify
 * the wiring resolves without throwing and produces the expected shape.
 */
import type { DashboardConfig } from '@aurboda/api-spec'

import { afterAll, beforeAll, beforeEach, describe, expect, test } from 'vitest'

import {
  addActivityPeople,
  insertActivity,
  insertNote,
  insertPerson,
  upsertUserSettings,
} from '../db/index.ts'
import { insertTimeSeries } from '../db/time-series.ts'
import { cleanTestDb, getTestUser, startTestDb, stopTestDb } from '../test/db-test-helper.ts'
import { resolveDashboardData } from './shared-dashboard-data.ts'

const CONTAINER_TIMEOUT = 120_000

const everyWidgetConfig: DashboardConfig = {
  sections: [
    {
      id: 'sec',
      title: 'All widgets',
      type: 'charts',
      widgets: [
        { config: { metric: 'hrv_7day', title: 'HRV' }, id: 'mc-baseline', type: 'metric_card' },
        { config: { metric: 'steps', title: 'Steps' }, id: 'mc-period', type: 'metric_card' },
        { config: { metric: 'sleep_score', lookback_days: 30 }, id: 'spark', type: 'sparkline_card' },
        {
          config: { pattern: 'exercise', source_type: 'activity_type' },
          id: 'trend',
          type: 'trend_chart',
        },
        {
          config: { bucket_size: '1d', lookback_days: 7, pattern: 'exercise', source_type: 'activity_type' },
          id: 'bar',
          type: 'bar_chart',
        },
        {
          config: { activity: 'exercise', activity_type: 'activity_type' },
          id: 'corr',
          type: 'correlation',
        },
        { config: { lookback_days: 7 }, id: 'actsum', type: 'activity_summary' },
        { config: { href: '/timeline', label: 'Timeline' }, id: 'ql', type: 'quick_link' },
        { config: { lookback_days: 7 }, id: 'hrz', type: 'hr_zones' },
        { config: {}, id: 'goals', type: 'goal_progress' },
        { config: {}, id: 'sleep', type: 'last_sleep' },
        {
          config: {
            layers: [
              { bucket_size: '1w', kind: 'bars', pattern: 'exercise', source_type: 'activity_type' },
              { kind: 'trend', pattern: 'exercise', source_type: 'activity_type' },
            ],
            lookback_days: 30,
          },
          id: 'combined',
          type: 'combined_chart',
        },
        {
          config: { measure: 'e1rm', pattern: 'strength_training', source_type: 'activity_type' },
          id: 'record',
          type: 'record_card',
        },
      ],
    },
  ],
  version: 1,
}

describe('resolveDashboardData integration', () => {
  beforeAll(async () => {
    await startTestDb()
  }, CONTAINER_TIMEOUT)

  afterAll(async () => {
    await stopTestDb()
  })

  beforeEach(async () => {
    await cleanTestDb()
  })

  test('takes only (user, config) — no viewer input channel', () => {
    expect(resolveDashboardData.length).toBe(2)
  })

  test('resolves every widget type, keyed by widget id', async () => {
    const user = getTestUser()
    const data = await resolveDashboardData(user, everyWidgetConfig)

    // Keyed by widget id, one entry per widget.
    expect(Object.keys(data).sort()).toEqual(
      [
        'actsum',
        'bar',
        'combined',
        'corr',
        'goals',
        'hrz',
        'mc-baseline',
        'mc-period',
        'ql',
        'record',
        'sleep',
        'spark',
        'trend',
      ].sort(),
    )

    // Each entry carries its widget type.
    expect(data['mc-baseline'].type).toBe('metric_card')
    expect(data['spark'].type).toBe('sparkline_card')
    expect(data['trend'].type).toBe('trend_chart')
    expect(data['bar'].type).toBe('bar_chart')
    expect(data['corr'].type).toBe('correlation')
    expect(data['actsum'].type).toBe('activity_summary')
    expect(data['hrz'].type).toBe('hr_zones')
    expect(data['goals'].type).toBe('goal_progress')
    expect(data['sleep']).toEqual({ data: null, type: 'last_sleep' })
    expect(data['combined']).toMatchObject({
      data: { layers: [{ data: { buckets: expect.any(Array) }, kind: 'bars' }, { kind: 'trend' }] },
      type: 'combined_chart',
    })
    expect(data['record']).toEqual({ data: { record: null }, type: 'record_card' })

    // quick_link never carries data.
    expect(data['ql']).toEqual({ data: null, type: 'quick_link' })
  })

  test('a chart whose pattern Postgres refuses comes back empty; the others are unaffected', async () => {
    const user = getTestUser()
    await insertActivity(user, {
      activity_type: 'running',
      end_time: new Date(),
      source: 'manual',
      start_time: new Date(Date.now() - 60_000),
    })
    const bar = (id: string, pattern: string) => ({
      config: { bucket_size: '1d' as const, lookback_days: 7, pattern, source_type: 'tag' as const },
      id,
      type: 'bar_chart' as const,
    })
    const data = await resolveDashboardData(user, {
      sections: [{ id: 's', title: 'x', type: 'charts', widgets: [bar('bad', 'run('), bar('good', 'run')] }],
      version: 1,
    })
    expect(data['bad']).toEqual({ data: null, type: 'bar_chart' })
    expect(data['good']?.data).not.toBeNull()
  })

  test('activity_summary emits only aggregates (never the raw activity list)', async () => {
    const user = getTestUser()
    const data = await resolveDashboardData(user, everyWidgetConfig)

    const actsum = data['actsum']
    expect(actsum.type).toBe('activity_summary')
    if (actsum.type === 'activity_summary' && actsum.data) {
      // Only the three aggregate categories — no `activities` array.
      expect(Object.keys(actsum.data).sort()).toEqual(['exercise', 'meditation', 'sleep'])
      expect('activities' in actsum.data).toBe(false)
      // All categories shown by default → aggregate objects, not null.
      expect(actsum.data.exercise).toEqual({ count: 0, total_minutes: 0 })
      expect(actsum.data.meditation).toEqual({ count: 0, total_minutes: 0 })
      expect(actsum.data.sleep).toEqual({ avg_hours: null, count: 0 })
    }

    const bar = data['bar']
    if (bar.type === 'bar_chart' && bar.data) {
      for (const bucket of bar.data.buckets) {
        expect(Object.keys(bucket).sort()).toEqual(['bucket_start', 'value'])
      }
    }
  })

  test('trend_chart and bar_chart resolve breakdown series when breakdown_fields is set', async () => {
    const user = getTestUser()
    const base = new Date('2026-02-01T12:00:00Z')
    const seed = async (intensity: string, dayOffset: number) => {
      const start = new Date(base)
      start.setUTCDate(start.getUTCDate() + dayOffset)
      await insertActivity(user, {
        activity_type: 'exercise',
        data: { intensity },
        end_time: new Date(start.getTime() + 30 * 60_000),
        source: 'health_connect',
        start_time: start,
      })
    }
    await seed('high', 0)
    await seed('low', 1)
    await seed('high', 2)

    const data = await resolveDashboardData(user, {
      sections: [
        {
          id: 's',
          title: 'x',
          type: 'charts',
          widgets: [
            {
              config: {
                breakdown_fields: ['intensity'],
                lookback_days: 3650,
                pattern: 'exercise',
                source_type: 'activity_type',
              },
              id: 'trend',
              type: 'trend_chart',
            },
            {
              config: {
                breakdown_fields: ['intensity'],
                bucket_size: '1M',
                lookback_days: 3650,
                pattern: 'exercise',
                source_type: 'activity_type',
              },
              id: 'bar',
              type: 'bar_chart',
            },
          ],
        },
      ],
      version: 1,
    })

    const trend = data['trend']
    expect(trend.type).toBe('trend_chart')
    expect(trend.data).not.toBeNull()
    if (trend.type === 'trend_chart' && trend.data) {
      expect(trend.data.breakdown_series?.slice().sort()).toEqual(['high', 'low'])
      expect(Object.keys(trend.data.breakdown_histories ?? {}).sort()).toEqual(['high', 'low'])
    }

    const bar = data['bar']
    expect(bar.type).toBe('bar_chart')
    expect(bar.data).not.toBeNull()
    if (bar.type === 'bar_chart' && bar.data) {
      expect(bar.data.breakdown_series?.slice().sort()).toEqual(['high', 'low'])
      expect(bar.data.breakdown_buckets?.length ?? 0).toBeGreaterThan(0)
      // In breakdown mode the flat buckets array is empty — series live in breakdown_buckets.
      expect(bar.data.buckets).toEqual([])
    }
  })

  test('a trend_chart with a measure resolves the decaying best of that exercise', async () => {
    const user = getTestUser()
    const start = new Date()
    start.setUTCHours(0, 0, 0, 0)
    start.setUTCDate(start.getUTCDate() - 10)
    const set = (exercise: string, weight: number) => ({ exercise, reps: 3, set_type: 'normal', weight })
    await insertActivity(user, {
      activity_type: 'strength_training',
      data: { sets: [set('Squat', 100), set('Bench Press', 150)] },
      end_time: new Date(start.getTime() + 3_600_000),
      source: 'gravl',
      start_time: start,
    })

    const data = await resolveDashboardData(user, {
      sections: [
        {
          id: 's',
          title: 'x',
          type: 'charts',
          widgets: [
            {
              config: {
                filter_field: 'sets.exercise',
                filter_value: 'Squat',
                half_life_days: 10,
                lookback_days: 30,
                measure: 'e1rm',
                pattern: 'strength_training',
                source_type: 'activity_type',
              },
              id: 'trend',
              type: 'trend_chart',
            },
          ],
        },
      ],
      version: 1,
    })

    expect(data['trend']).toEqual({
      data: {
        current_value: 55,
        history: expect.arrayContaining([{ date: start.toISOString().slice(0, 10), value: 110 }]),
      },
      type: 'trend_chart',
    })
  })

  test('masked_breakdown_fields anonymizes breakdown series as A/B for public viewers', async () => {
    const user = getTestUser()
    const base = new Date('2026-03-01T12:00:00Z')
    const seed = async (intensity: string, dayOffset: number) => {
      const start = new Date(base)
      start.setUTCDate(start.getUTCDate() + dayOffset)
      await insertActivity(user, {
        activity_type: 'exercise',
        data: { intensity },
        end_time: new Date(start.getTime() + 30 * 60_000),
        source: 'health_connect',
        start_time: start,
      })
    }
    await seed('anaerobic', 0)
    await seed('zone2', 1)

    const data = await resolveDashboardData(user, {
      sections: [
        {
          id: 's',
          title: 'x',
          type: 'charts',
          widgets: [
            {
              config: {
                breakdown_fields: ['intensity'],
                lookback_days: 3650,
                masked_breakdown_fields: ['intensity'],
                pattern: 'exercise',
                source_type: 'activity_type',
              },
              id: 'trend',
              type: 'trend_chart',
            },
            {
              config: {
                breakdown_fields: ['intensity'],
                bucket_size: '1M',
                lookback_days: 3650,
                masked_breakdown_fields: ['intensity'],
                pattern: 'exercise',
                source_type: 'activity_type',
              },
              id: 'bar',
              type: 'bar_chart',
            },
          ],
        },
      ],
      version: 1,
    })

    const trend = data['trend']
    expect(trend.type).toBe('trend_chart')
    expect(trend.data).not.toBeNull()
    if (trend.type === 'trend_chart' && trend.data) {
      // Real values 'anaerobic'/'zone2' are replaced with A/B; no real value leaks.
      expect(trend.data.breakdown_series).toEqual(['A', 'B'])
      expect(Object.keys(trend.data.breakdown_histories ?? {}).sort()).toEqual(['A', 'B'])
      expect(JSON.stringify(trend.data)).not.toContain('anaerobic')
      expect(JSON.stringify(trend.data)).not.toContain('zone2')
    }

    const bar = data['bar']
    expect(bar.type).toBe('bar_chart')
    expect(bar.data).not.toBeNull()
    if (bar.type === 'bar_chart' && bar.data) {
      expect(bar.data.breakdown_series).toEqual(['A', 'B'])
      expect(bar.data.breakdown_buckets?.length ?? 0).toBeGreaterThan(0)
      for (const bucket of bar.data.breakdown_buckets ?? []) {
        expect(Object.keys(bucket.series).every((k) => k === 'A' || k === 'B')).toBe(true)
      }
      expect(JSON.stringify(bar.data)).not.toContain('anaerobic')
    }
  })

  test('masking @people letters the names of who the activity was with, in a trend and a bar chart', async () => {
    const user = getTestUser()
    const anna = await insertPerson(user, { name: 'Anna' })
    const bo = await insertPerson(user, { name: 'Bo' })
    const day = (offset: number) => {
      const d = new Date()
      d.setUTCDate(d.getUTCDate() - offset)
      d.setUTCHours(12, 0, 0, 0)
      return d
    }
    for (const [offset, person] of [
      [3, anna.id],
      [2, bo.id],
    ] as const) {
      const id = await insertActivity(user, {
        activity_type: 'walking',
        data: {},
        end_time: new Date(day(offset).getTime() + 3_600_000),
        source: 'manual',
        start_time: day(offset),
      })
      await addActivityPeople(user, id, [person])
    }
    const people = { breakdown_fields: ['@people'], masked_breakdown_fields: ['@people'] }

    const data = await resolveDashboardData(user, {
      sections: [
        {
          id: 's',
          title: 'x',
          type: 'charts',
          widgets: [
            {
              config: { ...people, lookback_days: 30, pattern: 'walking', source_type: 'activity_type' },
              id: 'trend',
              type: 'trend_chart',
            },
            {
              config: {
                ...people,
                bucket_size: '1M',
                lookback_days: 30,
                pattern: 'walking',
                source_type: 'activity_type',
              },
              id: 'bar',
              type: 'bar_chart',
            },
          ],
        },
      ],
      version: 1,
    })

    const trend = data['trend']
    expect(trend.type === 'trend_chart' && trend.data?.breakdown_series).toEqual(['A', 'B'])
    const bar = data['bar']
    expect(bar.type === 'bar_chart' && bar.data?.breakdown_series).toEqual(['A', 'B'])
    for (const widget of [trend, bar]) {
      expect(JSON.stringify(widget)).not.toContain('Anna')
      expect(JSON.stringify(widget)).not.toContain('Bo')
    }
  })

  test('activity_summary respects visibility toggles (hidden categories omitted)', async () => {
    const user = getTestUser()
    const data = await resolveDashboardData(user, {
      sections: [
        {
          id: 's',
          title: 'x',
          type: 'charts',
          widgets: [
            {
              config: { lookback_days: 7, show_meditation: false, show_sleep: false, show_workouts: true },
              id: 'a',
              type: 'activity_summary',
            },
          ],
        },
      ],
      version: 1,
    })
    const a = data['a']
    if (a.type === 'activity_summary' && a.data) {
      expect(a.data.exercise).not.toBeNull()
      expect(a.data.sleep).toBeNull()
      expect(a.data.meditation).toBeNull()
    }
  })

  test('zone2_weekly metric card totals only the last 7 days of zone 2 time', async () => {
    const user = getTestUser()
    const DAY = 24 * 60 * 60 * 1000
    // 115 bpm sits in zone 2 of the default zones; 61 samples 5s apart → 305s.
    const zone2Burst = (start: Date) =>
      Array.from({ length: 61 }, (_, i) => ({
        metric: 'heart_rate' as const,
        source: 'garmin' as const,
        time: new Date(start.getTime() + i * 5_000),
        value: 115,
      }))
    await insertTimeSeries(user, [
      ...zone2Burst(new Date(Date.now() - 20 * DAY)),
      ...zone2Burst(new Date(Date.now() - 2 * DAY)),
    ])

    const data = await resolveDashboardData(user, {
      sections: [
        {
          id: 'sec',
          title: 'Metrics',
          type: 'metrics',
          widgets: [{ config: { metric: 'zone2_weekly', title: 'Zone 2' }, id: 'z2', type: 'metric_card' }],
        },
      ],
      version: 1,
    })

    const card = data['z2']
    expect(card.type).toBe('metric_card')
    if (card.type !== 'metric_card') return
    expect(card.data?.value).toBe(305)
  })

  test('an all-time chart (lookback_days 0) starts on the first day its source has data', async () => {
    const user = getTestUser()
    await insertNote(user, 'time', null, 'Back then', new Date('1995-06-15T00:30:00Z'))
    await insertNote(user, 'time', null, 'Lately', new Date('2020-06-15T12:00:00Z'))

    const data = await resolveDashboardData(user, {
      sections: [
        {
          id: 's',
          title: 'x',
          type: 'charts',
          widgets: [
            { config: { lookback_days: 0, source_type: 'journal' }, id: 'trend', type: 'trend_chart' },
            {
              config: { bucket_size: '1M', lookback_days: 0, source_type: 'journal' },
              id: 'bar',
              type: 'bar_chart',
            },
            {
              config: {
                layers: [
                  { bucket_size: '1M', kind: 'bars', source_type: 'journal' },
                  { kind: 'trend', source_type: 'journal' },
                ],
                lookback_days: 0,
              },
              id: 'combined',
              type: 'combined_chart',
            },
            {
              config: { bucket_size: '1M', lookback_days: 0, pattern: 'weight', source_type: 'metric' },
              id: 'empty',
              type: 'bar_chart',
            },
          ],
        },
      ],
      version: 1,
    })

    const trend = data['trend']
    expect(trend.type === 'trend_chart' && trend.data?.history[0]?.date).toBe('1995-06-15')

    const bar = data['bar']
    const firstBucket = bar.type === 'bar_chart' ? bar.data?.buckets.find((b) => b.value > 0) : undefined
    expect(firstBucket?.bucket_start.slice(0, 7)).toBe('1995-06')

    const combined = data['combined']
    const layers = combined.type === 'combined_chart' ? combined.data?.layers : undefined
    const barBuckets = layers?.flatMap((layer) => (layer.kind === 'bars' ? (layer.data?.buckets ?? []) : []))
    const trendHistory = layers?.flatMap((layer) =>
      layer.kind === 'trend' ? (layer.data?.history ?? []) : [],
    )
    expect(barBuckets?.find((b) => b.value > 0)?.bucket_start.slice(0, 7)).toBe('1995-06')
    expect(trendHistory?.[0]?.date.slice(0, 4)).toBe('1995')

    const empty = data['empty']
    expect(empty).toEqual({ data: { buckets: [] }, type: 'bar_chart' })
  })

  describe("bar_chart buckets in the owner's timezone", () => {
    const DAY = 24 * 60 * 60 * 1000
    const HOUR = 60 * 60 * 1000
    const barConfig: DashboardConfig = {
      sections: [
        {
          id: 's',
          title: 'x',
          type: 'charts',
          widgets: [
            {
              config: {
                bucket_size: '1d',
                lookback_days: 7,
                pattern: 'exercise',
                source_type: 'activity_type',
              },
              id: 'bar',
              type: 'bar_chart',
            },
          ],
        },
      ],
      version: 1,
    }

    /** 23:30 UTC three days ago — already the next calendar day in Stockholm. */
    const seedLateEvening = async (user: string): Promise<Date> => {
      const day = new Date(Date.now() - 3 * DAY).toISOString().slice(0, 10)
      const start = new Date(`${day}T23:30:00Z`)
      await insertActivity(user, {
        activity_type: 'exercise',
        end_time: new Date(start.getTime() + 10 * 60_000),
        source: 'health_connect',
        start_time: start,
      })
      return start
    }

    const stockholmMidnight = (instant: Date): string | undefined => {
      const fmt = new Intl.DateTimeFormat('sv-SE', {
        dateStyle: 'short',
        timeStyle: 'short',
        timeZone: 'Europe/Stockholm',
      })
      const localDay = fmt.format(instant).slice(0, 10)
      const candidates = [1, 2].map((h) => new Date(Date.parse(`${localDay}T00:00:00Z`) - h * HOUR))
      return candidates.find((c) => fmt.format(c) === `${localDay} 00:00`)?.toISOString()
    }

    const filledBucketStart = (
      data: Awaited<ReturnType<typeof resolveDashboardData>>,
    ): string | undefined => {
      const bar = data['bar']
      if (bar.type !== 'bar_chart' || !bar.data) return undefined
      const start = bar.data.buckets.find((b) => b.value > 0)?.bucket_start
      return start ? new Date(start).toISOString() : undefined
    }

    test("uses the owner's stored device_timezone", async () => {
      const user = getTestUser()
      await upsertUserSettings(user, { device_timezone: 'Europe/Stockholm' })
      const start = await seedLateEvening(user)

      const data = await resolveDashboardData(user, barConfig)

      const expected = stockholmMidnight(start)
      expect(expected).toBeDefined()
      expect(filledBucketStart(data)).toBe(expected)
    })

    test('falls back to UTC when the stored timezone is unknown', async () => {
      const user = getTestUser()
      await upsertUserSettings(user, { device_timezone: 'Mars/Base' })
      const start = await seedLateEvening(user)

      const data = await resolveDashboardData(user, barConfig)

      expect(filledBucketStart(data)).toBe(`${start.toISOString().slice(0, 10)}T00:00:00.000Z`)
    })
  })
})
