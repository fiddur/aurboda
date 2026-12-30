import type { MetricType } from '@aurboda/api-spec'

/**
 * Integration test for resolveMemberSeries — the per-member series + total + the
 * "last updated" data timestamp that challenge standings surface. Runs against a
 * real PostgreSQL via testcontainers.
 */
import { afterAll, beforeAll, beforeEach, describe, expect, test } from 'vitest'

import type { ChallengeSpecFields } from '../db/index.ts'

import { query } from '../db/connection.ts'
import { insertActivity, insertTimeSeries, upsertItemValueIdentity } from '../db/index.ts'
import { cleanTestDb, getTestUser, startTestDb, stopTestDb } from '../test/db-test-helper.ts'
import { resolveMemberSeries } from './challenge-spec.ts'

const CONTAINER_TIMEOUT = 120_000

const metricSpec: ChallengeSpecFields = {
  activity_type_id: null,
  aggregation: 'sum',
  bucket_size: '1d',
  filter_field: null,
  filter_value: null,
  measure: null,
  pattern: 'steps',
  scorecard: null,
  source_type: 'metric',
  unit: 'steps',
}

describe('resolveMemberSeries integration', () => {
  beforeAll(async () => {
    await startTestDb()
  }, CONTAINER_TIMEOUT)

  afterAll(async () => {
    await stopTestDb()
  })

  beforeEach(async () => {
    await cleanTestDb()
  })

  test('metric: last_updated is when the contributing data last changed', async () => {
    const user = getTestUser()
    await insertTimeSeries(user, [
      {
        metric: 'steps',
        source: 'health_connect_aggregate',
        time: new Date('2026-06-01T06:00:00Z'),
        value: 5000,
      },
      {
        metric: 'steps',
        source: 'health_connect_aggregate',
        time: new Date('2026-06-02T18:30:00Z'),
        value: 7000,
      },
    ])

    const series = await resolveMemberSeries(
      user,
      metricSpec,
      new Date('2026-06-01T00:00:00Z'),
      new Date('2026-06-03T00:00:00Z'),
      'UTC',
    )
    expect(series.total).toBe(12000)
    // Both points were written just now, so that — not their 2026 sample times — is the answer.
    expect(Date.now() - new Date(series.last_updated!).getTime()).toBeLessThan(60_000)
  })

  test('metric: HRV by context was last updated when the HRV behind it was', async () => {
    const user = getTestUser()
    const hrvSpec: ChallengeSpecFields = {
      ...metricSpec,
      aggregation: 'count',
      pattern: 'hrv_sleep',
      unit: 'ms',
    }
    const window = [new Date('2026-06-01T00:00:00Z'), new Date('2026-06-03T00:00:00Z'), 'UTC'] as const
    await insertActivity(user, {
      activity_type: 'sleep',
      end_time: new Date('2026-06-02T05:00:00Z'),
      source: 'oura',
      start_time: new Date('2026-06-01T22:00:00Z'),
    })
    expect((await resolveMemberSeries(user, hrvSpec, ...window)).last_updated).toBeNull()

    await insertTimeSeries(user, [
      { metric: 'hrv_rmssd', source: 'oura', time: new Date('2026-06-02T01:00:00Z'), value: 50 },
    ])

    const series = await resolveMemberSeries(user, hrvSpec, ...window)
    expect(series.total).toBe(1)
    expect(Date.now() - new Date(series.last_updated!).getTime()).toBeLessThan(60_000)
  })

  test('metric: a daily aggregate rewritten in place moves last_updated off midnight', async () => {
    const user = getTestUser()
    const midnight = new Date('2026-06-02T00:00:00Z')
    const point = { metric: 'steps', source: 'health_connect_aggregate', time: midnight } as const
    await insertTimeSeries(user, [{ ...point, value: 5000 }])
    // Pretend the morning sync happened hours ago.
    await query(user, `UPDATE time_series SET updated_at = $1 WHERE metric = 'steps'`, [
      new Date('2026-06-02T06:00:00Z'),
    ])
    const window = [new Date('2026-06-01T00:00:00Z'), new Date('2026-06-03T00:00:00Z')] as const
    const spec: ChallengeSpecFields = {
      activity_type_id: null,
      aggregation: 'sum',
      bucket_size: '1d',
      filter_field: null,
      filter_value: null,
      measure: null,
      pattern: 'steps',
      scorecard: null,
      source_type: 'metric',
      unit: 'steps',
    }

    const before = await resolveMemberSeries(user, spec, ...window, 'UTC')
    expect(before.last_updated).toBe('2026-06-02T06:00:00.000Z')

    // The same total re-sent leaves it alone; a higher total moves it to now.
    await insertTimeSeries(user, [{ ...point, value: 5000 }])
    expect((await resolveMemberSeries(user, spec, ...window, 'UTC')).last_updated).toBe(
      '2026-06-02T06:00:00.000Z',
    )

    await insertTimeSeries(user, [{ ...point, value: 8200 }])
    const after = await resolveMemberSeries(user, spec, ...window, 'UTC')
    expect(after.total).toBe(8200)
    expect(Date.now() - new Date(after.last_updated!).getTime()).toBeLessThan(60_000)
  })

  test('metric: rows from before updated_at existed fall back to their own time', async () => {
    const user = getTestUser()
    await insertTimeSeries(user, [
      {
        metric: 'steps',
        source: 'health_connect_aggregate',
        time: new Date('2026-06-02T18:30:00Z'),
        value: 7000,
      },
    ])
    await query(user, `UPDATE time_series SET updated_at = NULL`)

    const series = await resolveMemberSeries(
      user,
      {
        activity_type_id: null,
        aggregation: 'sum',
        bucket_size: '1d',
        filter_field: null,
        filter_value: null,
        measure: null,
        pattern: 'steps',
        scorecard: null,
        source_type: 'metric',
        unit: 'steps',
      },
      new Date('2026-06-01T00:00:00Z'),
      new Date('2026-06-03T00:00:00Z'),
      'UTC',
    )
    expect(series.last_updated).toBe('2026-06-02T18:30:00.000Z')
  })

  test('metric: no data in the window → last_updated null, total 0', async () => {
    const user = getTestUser()
    // Data exists, but outside the challenge window.
    await insertTimeSeries(user, [
      {
        metric: 'steps',
        source: 'health_connect_aggregate',
        time: new Date('2026-05-20T06:00:00Z'),
        value: 5000,
      },
    ])

    const series = await resolveMemberSeries(
      user,
      metricSpec,
      new Date('2026-06-01T00:00:00Z'),
      new Date('2026-06-03T00:00:00Z'),
      'UTC',
    )
    expect(series.total).toBe(0)
    expect(series.last_updated).toBeNull()
  })

  test('metric: the source filter that bounds the total also bounds last_updated', async () => {
    const user = getTestUser()
    // `steps` is a cumulative metric read only from its trusted sources. A later
    // point from an untrusted source must not count toward the total OR the
    // last_updated, or the two would disagree.
    await insertTimeSeries(user, [
      {
        metric: 'steps',
        source: 'health_connect_aggregate',
        time: new Date('2026-06-01T06:00:00Z'),
        value: 5000,
      },
      { metric: 'steps', source: 'strava', time: new Date('2026-06-02T23:00:00Z'), value: 9999 },
    ])
    // Give the untrusted point the later change stamp, so only the filter can keep it out.
    await query(user, `UPDATE time_series SET updated_at = $1 WHERE source = 'health_connect_aggregate'`, [
      new Date('2026-06-01T06:00:00Z'),
    ])
    await query(user, `UPDATE time_series SET updated_at = $1 WHERE source = 'strava'`, [
      new Date('2026-06-02T23:00:00Z'),
    ])

    const series = await resolveMemberSeries(
      user,
      metricSpec,
      new Date('2026-06-01T00:00:00Z'),
      new Date('2026-06-03T00:00:00Z'),
      'UTC',
    )
    // strava steps are excluded from the total; last_updated agrees with it.
    expect(series.total).toBe(5000)
    expect(series.last_updated).toBe('2026-06-01T06:00:00.000Z')
  })

  test('metric: a daily aggregate stamped exactly at the exclusive end is outside the window', async () => {
    const user = getTestUser()
    const lastDay = new Date('2026-09-29T22:00:00Z')
    const dayAfter = new Date('2026-09-30T22:00:00Z')
    await insertTimeSeries(user, [
      { metric: 'steps', source: 'health_connect_aggregate', time: lastDay, value: 1000 },
      { metric: 'steps', source: 'health_connect_aggregate', time: dayAfter, value: 5000 },
    ])
    await query(user, `UPDATE time_series SET updated_at = $1 WHERE time = $2`, [
      new Date('2026-09-30T20:00:00Z'),
      lastDay,
    ])
    await query(user, `UPDATE time_series SET updated_at = $1 WHERE time = $2`, [
      new Date('2026-10-01T16:30:00Z'),
      dayAfter,
    ])

    const series = await resolveMemberSeries(
      user,
      metricSpec,
      new Date('2026-08-31T22:00:00Z'),
      dayAfter,
      'Europe/Stockholm',
    )
    expect(series.total).toBe(1000)
    expect(series.last_updated).toBe('2026-09-30T20:00:00.000Z')
    expect(series.buckets).toEqual([{ bucket_start: lastDay.toISOString(), value: 1000 }])
  })

  test("daily buckets follow the challenge's timezone, so a row just after local midnight is the next day", async () => {
    const user = getTestUser()
    await insertActivity(user, {
      activity_type: 'exercise',
      source: 'strava',
      start_time: new Date('2026-06-01T10:00:00Z'),
    })
    // 00:30 on 2 June in Stockholm (CEST, UTC+2), still 1 June in UTC.
    await insertActivity(user, {
      activity_type: 'exercise',
      source: 'strava',
      start_time: new Date('2026-06-01T22:30:00Z'),
    })
    const spec: ChallengeSpecFields = {
      ...metricSpec,
      aggregation: 'count',
      pattern: 'exercise',
      source_type: 'activity_type',
      unit: 'sessions',
    }
    const window = [new Date('2026-05-31T22:00:00Z'), new Date('2026-06-02T22:00:00Z')] as const

    const local = await resolveMemberSeries(user, spec, ...window, 'Europe/Stockholm')
    expect(local.buckets).toEqual([
      { bucket_start: '2026-05-31T22:00:00.000Z', value: 1 },
      { bucket_start: '2026-06-01T22:00:00.000Z', value: 1 },
    ])

    const fallback = await resolveMemberSeries(user, spec, ...window, 'Mars/Base')
    expect(fallback.buckets.filter((b) => b.value > 0)).toEqual([
      { bucket_start: '2026-06-01T00:00:00.000Z', value: 2 },
    ])
  })

  test('activity_type: last_updated is the most recent matching activity start', async () => {
    const user = getTestUser()
    await insertActivity(user, {
      activity_type: 'exercise',
      source: 'strava',
      start_time: new Date('2026-06-01T07:00:00Z'),
    })
    await insertActivity(user, {
      activity_type: 'exercise',
      source: 'strava',
      start_time: new Date('2026-06-02T19:45:00Z'),
    })

    const series = await resolveMemberSeries(
      user,
      {
        ...metricSpec,
        aggregation: 'count',
        pattern: 'exercise',
        source_type: 'activity_type',
        unit: 'sessions',
      },
      new Date('2026-06-01T00:00:00Z'),
      new Date('2026-06-03T00:00:00Z'),
      'UTC',
    )
    expect(series.total).toBe(2)
    expect(series.last_updated).toBe('2026-06-02T19:45:00.000Z')
  })

  describe('activity_type with a measure over one exercise', () => {
    const gravlSet = (exercise: string, weight: number | null, reps: number, setType = 'normal') => ({
      distance: null,
      exercise,
      order: 0,
      reps,
      rpe: null,
      set_type: setType,
      time: null,
      weight,
    })
    const lift = (user: string, startIso: string, sets: Record<string, unknown>[]) =>
      insertActivity(user, {
        activity_type: 'strength_training',
        data: { sets },
        end_time: new Date(new Date(startIso).getTime() + 3_600_000),
        source: 'gravl',
        start_time: new Date(startIso),
      })
    const pushUps = (
      measure: 'total_reps' | 'max_reps',
      aggregation: 'sum' | 'max',
    ): ChallengeSpecFields => ({
      ...metricSpec,
      aggregation,
      bucket_size: '1w',
      filter_field: 'sets.exercise',
      filter_value: 'push-ups',
      measure,
      pattern: 'strength_training',
      source_type: 'activity_type',
      unit: 'reps',
    })
    const start = new Date('2026-06-01T00:00:00Z')
    const end = new Date('2026-06-15T00:00:00Z')

    test('total_reps summed scores every push-up, max_reps with max the best set', async () => {
      const user = getTestUser()
      await lift(user, '2026-06-02T17:00:00Z', [
        gravlSet('Push-ups', null, 30, 'warmup'),
        gravlSet('Push-ups', null, 20),
        gravlSet('Push-ups', null, 25),
        gravlSet('Squat', 100, 5),
      ])
      await lift(user, '2026-06-10T17:00:00Z', [
        gravlSet('Push-ups', null, 30),
        gravlSet('Push-ups', null, 18),
        gravlSet('Squat', 100, 50),
      ])

      const total = await resolveMemberSeries(user, pushUps('total_reps', 'sum'), start, end, 'UTC')
      expect(total.buckets).toEqual([
        { bucket_start: '2026-06-01T00:00:00.000Z', value: 45 },
        { bucket_start: '2026-06-08T00:00:00.000Z', value: 48 },
      ])
      expect(total.total).toBe(93)
      expect(total.last_updated).toBe('2026-06-10T17:00:00.000Z')

      const best = await resolveMemberSeries(user, pushUps('max_reps', 'max'), start, end, 'UTC')
      expect(best.buckets).toEqual([
        { bucket_start: '2026-06-01T00:00:00.000Z', value: 25 },
        { bucket_start: '2026-06-08T00:00:00.000Z', value: 30 },
      ])
      expect(best.total).toBe(30)
    })

    describe('scored by improvement', () => {
      const improvement = (exercise = 'Push-ups'): ChallengeSpecFields => ({
        ...pushUps('max_reps', 'max'),
        aggregation: 'pct_change',
        bucket_size: '1d',
        filter_value: exercise,
        unit: '%',
      })

      test('measures the best set against the best before the start, under any name of the exercise', async () => {
        const user = getTestUser()
        await upsertItemValueIdentity(user, 'sets.exercise', 'Armhävningar', 'push_up')
        await lift(user, '2026-02-01T17:00:00Z', [gravlSet('Push-up', null, 50)])
        await lift(user, '2026-05-01T17:00:00Z', [gravlSet('Push-up', null, 20)])
        await lift(user, '2026-05-20T17:00:00Z', [
          gravlSet('Push-up', null, 40, 'warmup'),
          gravlSet('Push-up', null, 12),
        ])
        await lift(user, '2026-06-02T17:00:00Z', [
          gravlSet('Pushups', null, 21),
          gravlSet('Armhävningar', null, 25),
          gravlSet('Squat', 100, 90),
        ])
        await lift(user, '2026-06-10T17:00:00Z', [gravlSet('Push-up', null, 22)])
        await lift(user, '2026-06-15T00:00:00Z', [gravlSet('Push-up', null, 60)])

        expect(await resolveMemberSeries(user, improvement('Push-up'), start, end, 'UTC')).toEqual({
          baseline: 20,
          buckets: [
            { bucket_start: '2026-06-02T00:00:00.000Z', value: 25 },
            { bucket_start: '2026-06-10T00:00:00.000Z', value: 0 },
          ],
          current: 25,
          last_updated: '2026-06-10T17:00:00.000Z',
          total: 25,
        })
      })

      test('an exercise the catalogue does not know goes by its name', async () => {
        const user = getTestUser()
        const own = 'Zorbfoot wobble'
        await lift(user, '2026-05-20T17:00:00Z', [gravlSet(own, null, 10)])
        await lift(user, '2026-06-02T17:00:00Z', [gravlSet('zorbfoot WOBBLE ', null, 11)])
        await lift(user, '2026-06-03T17:00:00Z', [gravlSet('Zorbfoot', null, 30)])

        expect(await resolveMemberSeries(user, improvement(own), start, end, 'UTC')).toMatchObject({
          baseline: 10,
          current: 11,
          total: 10,
        })
      })

      test('the first day in the challenge is the start value without one before it', async () => {
        const user = getTestUser()
        await lift(user, '2026-06-04T17:00:00Z', [gravlSet('Push-ups', null, 10)])
        // 23:30 on 4 June in Stockholm.
        await lift(user, '2026-06-04T21:30:00Z', [gravlSet('Push-ups', null, 12)])
        await lift(user, '2026-06-04T22:30:00Z', [gravlSet('Push-ups', null, 15)])

        expect(await resolveMemberSeries(user, improvement(), start, end, 'Europe/Stockholm')).toMatchObject({
          baseline: 12,
          current: 15,
          total: 25,
        })
      })

      test('nobody without the exercise has a start value', async () => {
        const user = getTestUser()
        await lift(user, '2026-06-03T17:00:00Z', [gravlSet('Squat', 100, 5)])
        expect(await resolveMemberSeries(user, improvement(), start, end, 'UTC')).toEqual({
          baseline: null,
          buckets: [],
          current: null,
          last_updated: null,
          total: 0,
        })
      })
    })

    test('a session without the filtered exercise is no data', async () => {
      const user = getTestUser()
      await lift(user, '2026-06-03T17:00:00Z', [gravlSet('Squat', 100, 5)])

      const series = await resolveMemberSeries(user, pushUps('total_reps', 'sum'), start, end, 'UTC')
      expect(series.total).toBe(0)
      expect(series.last_updated).toBeNull()
    })
  })

  describe('a metric scored by improvement', () => {
    const start = new Date('2026-05-31T22:00:00Z')
    const end = new Date('2026-06-14T22:00:00Z')
    const improvement = (pattern: string): ChallengeSpecFields => ({
      ...metricSpec,
      aggregation: 'pct_change',
      pattern,
      unit: '%',
    })
    /** Rows as the strength score job stores them: local noon in Stockholm. */
    const scores = (user: string, metric: MetricType, byDay: Record<string, number>) =>
      insertTimeSeries(
        user,
        Object.entries(byDay).map(([day, value]) => ({
          metric,
          source: 'aurboda',
          time: new Date(`${day}T10:00:00Z`),
          value,
        })),
      )

    test("a group's score: the day before the start is the start value, the first day counts", async () => {
      const user = getTestUser()
      await scores(user, 'strength_score_chest', {
        '2026-05-31': 50,
        '2026-06-01': 55,
        '2026-06-14': 60,
        '2026-06-15': 90,
      })
      expect(
        await resolveMemberSeries(user, improvement('strength_score_chest'), start, end, 'Europe/Stockholm'),
      ).toMatchObject({
        baseline: 50,
        buckets: [
          { bucket_start: '2026-05-31T22:00:00.000Z', value: 10 },
          { bucket_start: '2026-06-13T22:00:00.000Z', value: 10 },
        ],
        current: 60,
        total: 20,
      })
    })

    test('a member west of the time zone: the day before is no gain, and the last day counts to the end', async () => {
      const user = getTestUser()
      const noonInNewYork = (day: string) => new Date(`${day}T16:00:00Z`)
      await insertTimeSeries(
        user,
        Object.entries({ '2026-05-30': 40, '2026-05-31': 50, '2026-06-14': 60 }).map(([day, value]) => ({
          metric: 'strength_score_chest' as const,
          source: 'aurboda' as const,
          time: noonInNewYork(day),
          value,
        })),
      )
      expect(
        await resolveMemberSeries(user, improvement('strength_score_chest'), start, end, 'Europe/Stockholm'),
      ).toMatchObject({
        baseline: 50,
        buckets: [{ bucket_start: '2026-06-13T22:00:00.000Z', value: 20 }],
        current: 60,
        total: 20,
      })
    })

    test('the overall score is the mean of the groups there were at the start', async () => {
      const user = getTestUser()
      await scores(user, 'strength_score_chest', { '2026-05-31': 60, '2026-06-02': 66 })
      await scores(user, 'strength_score_back', { '2026-05-31': 40, '2026-06-02': 44 })
      await scores(user, 'strength_score_biceps', { '2026-06-02': 5 })
      await scores(user, 'strength_score', { '2026-05-31': 50, '2026-06-02': 38 })
      const series = await resolveMemberSeries(
        user,
        improvement('strength_score'),
        start,
        end,
        'Europe/Stockholm',
      )
      expect(series).toMatchObject({ baseline: 50, current: 55, total: 10 })
      expect(series.last_updated).not.toBeNull()
    })

    test('VO2 max goes by its readings', async () => {
      const user = getTestUser()
      await insertTimeSeries(user, [
        { metric: 'vo2_max', source: 'manual', time: new Date('2026-05-10T10:00:00Z'), value: 40 },
        { metric: 'vo2_max', source: 'manual', time: new Date('2026-06-05T10:00:00Z'), value: 38 },
      ])
      expect(
        await resolveMemberSeries(user, improvement('vo2_max'), start, end, 'Europe/Stockholm'),
      ).toMatchObject({ baseline: 40, current: 38, total: -5 })
    })
  })
})
