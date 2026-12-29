import { JOURNAL_BREAKDOWN_MAX_SERIES } from '@aurboda/api-spec'
import { afterAll, beforeAll, beforeEach, describe, expect, test } from 'vitest'

import { query } from '../db/connection.ts'
import {
  addActivityPeople,
  insertActivity,
  insertActivityTypeDefinition,
  insertNote,
  insertOverride,
  insertPerson,
  insertTimeSeries,
  softDeletePerson,
  updatePerson,
} from '../db/index.ts'
import { cleanTestDb, getTestUser, startTestDb, stopTestDb } from '../test/db-test-helper.ts'
import { getChartData } from './chart-data.ts'
import { createDefaultEngineDeps } from './deduction-deps.ts'
import { createCategory } from './screentime-categories.ts'
import { getTrend } from './trends.ts'

const CONTAINER_TIMEOUT = 120_000

const span = (activity_type: string, category_path: string, start: string, end: string) => ({
  activity_type,
  data: { category_path },
  end_time: new Date(end),
  source: 'activitywatch' as const,
  start_time: new Date(start),
})

beforeAll(async () => {
  await startTestDb()
}, CONTAINER_TIMEOUT)

afterAll(async () => {
  await stopTestDb()
})

describe('screentime category chart data', () => {
  beforeEach(async () => {
    await cleanTestDb()
    await query(getTestUser(), `DELETE FROM activity_type_definitions WHERE is_builtin = false`)
  })

  test('buckets spans stored under per-category types and the legacy umbrella type', async () => {
    const user = getTestUser()
    await createCategory(user, { name: ['Work'], rule_type: 'none' })
    const child = await createCategory(user, { name: ['Work', 'Dev'], rule_regex: 'vim', rule_type: 'regex' })
    const other = await createCategory(user, { name: ['Games'], rule_regex: 'steam', rule_type: 'regex' })

    await insertActivity(
      user,
      span(child.activity_type_name!, 'Work > Dev', '2026-06-01T08:00:00Z', '2026-06-01T09:00:00Z'),
    )
    await insertActivity(user, span('screentime', 'Work', '2026-06-01T10:00:00Z', '2026-06-01T10:30:00Z'))
    await insertActivity(
      user,
      span(other.activity_type_name!, 'Games', '2026-06-01T11:00:00Z', '2026-06-01T12:00:00Z'),
    )

    const result = await getChartData(user, {
      aggregation: 'sum',
      bucket_size: '1d',
      end: '2026-06-02T00:00:00Z',
      pattern: 'Work',
      source_type: 'productivity_category',
      start: '2026-06-01T00:00:00Z',
    })

    expect(result.buckets).toEqual([{ bucket_start: '2026-06-01T00:00:00.000Z', value: 1.5 }])
  })

  test('ignores non-screentime activities of a linked type without a matching category_path', async () => {
    const user = getTestUser()
    const cat = await createCategory(user, { name: ['Porn'], rule_regex: 'x', rule_type: 'regex' })
    await insertActivity(
      user,
      span(cat.activity_type_name!, 'Porn', '2026-06-01T08:00:00Z', '2026-06-01T08:15:00Z'),
    )
    await insertActivity(user, {
      activity_type: cat.activity_type_name!,
      end_time: new Date('2026-06-01T09:00:00Z'),
      source: 'manual',
      start_time: new Date('2026-06-01T08:30:00Z'),
    })

    const result = await getChartData(user, {
      aggregation: 'sum',
      bucket_size: '1d',
      end: '2026-06-02T00:00:00Z',
      pattern: 'Porn',
      source_type: 'productivity_category',
      start: '2026-06-01T00:00:00Z',
    })

    expect(result.buckets).toEqual([{ bucket_start: '2026-06-01T00:00:00.000Z', value: 0.25 }])
  })

  test('keeps spans of a deleted category in the bar chart and the deduction condition', async () => {
    const user = getTestUser()
    const cat = await createCategory(user, { name: ['Old'], rule_regex: 'x', rule_type: 'regex' })
    await insertActivity(
      user,
      span(cat.activity_type_name!, 'Old', '2026-06-01T08:00:00Z', '2026-06-01T09:00:00Z'),
    )
    await query(user, `DELETE FROM screentime_categories WHERE id = $1`, [cat.id])

    const result = await getChartData(user, {
      aggregation: 'sum',
      bucket_size: '1d',
      end: '2026-06-02T00:00:00Z',
      pattern: 'Old',
      source_type: 'productivity_category',
      start: '2026-06-01T00:00:00Z',
    })
    const ranges = await createDefaultEngineDeps().getScreentime(user, ['Old'], {
      end: new Date('2026-06-02T00:00:00Z'),
      start: new Date('2026-06-01T00:00:00Z'),
    })

    expect(result.buckets).toEqual([{ bucket_start: '2026-06-01T00:00:00.000Z', value: 1 }])
    expect(ranges).toHaveLength(1)
  })

  test('productivity_category trend reads spans from activities', async () => {
    const user = getTestUser()
    const cat = await createCategory(user, { name: ['Work'], rule_type: 'none' })
    const today = new Date()
    today.setUTCHours(0, 0, 0, 0)
    const start = new Date(today.getTime() - 2 * 86_400_000 + 8 * 3_600_000)
    await insertActivity(
      user,
      span(
        cat.activity_type_name!,
        'Work',
        start.toISOString(),
        new Date(start.getTime() + 7_200_000).toISOString(),
      ),
    )
    const productivity = await query(user, `SELECT COUNT(*)::int AS n FROM productivity`)
    expect(productivity.rows[0].n).toBe(0)

    const trend = await getTrend(user, {
      display_period: 'daily',
      lookback_days: 7,
      pattern: 'Work',
      source_type: 'productivity_category',
    })

    expect(trend.history.some((p) => p.value > 0)).toBe(true)
    expect(trend.current_value).toBeGreaterThan(0)
  })

  test('deduction screentime condition sees per-category typed spans', async () => {
    const user = getTestUser()
    const cat = await createCategory(user, { name: ['Porn'], rule_regex: 'x', rule_type: 'regex' })
    await insertActivity(
      user,
      span(cat.activity_type_name!, 'Porn', '2026-06-01T08:00:00Z', '2026-06-01T08:15:00Z'),
    )

    const ranges = await createDefaultEngineDeps().getScreentime(user, ['Porn'], {
      end: new Date('2026-06-02T00:00:00Z'),
      start: new Date('2026-06-01T00:00:00Z'),
    })

    expect(ranges).toHaveLength(1)
  })
})

describe('chart data local-time buckets', () => {
  beforeEach(async () => {
    await cleanTestDb()
    await query(getTestUser(), `DELETE FROM activity_type_definitions WHERE is_builtin = false`)
  })

  // 00:30 local on Sat 28 Mar (CET), Sun 29 Mar (CET, the spring-forward day) and Mon 30 Mar (CEST).
  const times = ['2026-03-27T23:30:00Z', '2026-03-28T23:30:00Z', '2026-03-29T22:30:00Z']
  const window = { end: '2026-04-01T00:00:00Z', start: '2026-03-20T00:00:00Z' }
  const halfHourLater = (iso: string) => new Date(new Date(iso).getTime() + 30 * 60_000).toISOString()

  const seed = async (user: string) => {
    const cat = await createCategory(user, { name: ['Work'], rule_type: 'none' })
    await insertActivityTypeDefinition(user, {
      display_category: 'other',
      display_name: 'Coffee',
      name: 'coffee',
    })
    for (const t of times) {
      await insertActivity(user, {
        activity_type: 'coffee',
        data: { size: 'large' },
        end_time: new Date(halfHourLater(t)),
        source: 'manual',
        start_time: new Date(t),
      })
      await insertActivity(user, span(cat.activity_type_name!, 'Work', t, halfHourLater(t)))
    }
    await insertTimeSeries(
      user,
      times.map((t) => ({ metric: 'weight', source: 'manual' as const, time: new Date(t), value: 70 })),
    )
  }

  const sources = [
    { aggregation: 'count', pattern: 'coffee', source_type: 'tag', value: 1 },
    { aggregation: 'count', pattern: 'coffee', source_type: 'activity_type', value: 1 },
    { aggregation: 'count', pattern: 'weight', source_type: 'metric', value: 1 },
    { aggregation: 'sum', pattern: 'Work', source_type: 'productivity_category', value: 0.5 },
  ] as const

  const values = (buckets: unknown[]) =>
    (buckets as { bucket_start: string; value: number }[]).map((b) => [b.bucket_start, b.value])

  test('tag: an invalid pattern is a 400', async () => {
    const user = getTestUser()
    await seed(user)
    await expect(
      getChartData(user, {
        ...window,
        aggregation: 'count',
        bucket_size: '1d',
        pattern: 'coffee(',
        source_type: 'tag',
      }),
    ).rejects.toMatchObject({ message: 'Not a valid pattern', status: 400 })
  })

  for (const src of sources) {
    test(`${src.source_type}: daily buckets split at local midnight with tz, UTC midnight without`, async () => {
      const user = getTestUser()
      await seed(user)
      const input = { ...window, ...src, bucket_size: '1d' as const }

      const utc = await getChartData(user, input)
      const explicitUtc = await getChartData(user, { ...input, tz: 'UTC' })
      const local = await getChartData(user, { ...input, tz: 'Europe/Stockholm' })

      expect(values(utc.buckets)).toEqual([
        ['2026-03-27T00:00:00.000Z', src.value],
        ['2026-03-28T00:00:00.000Z', src.value],
        ['2026-03-29T00:00:00.000Z', src.value],
      ])
      expect(explicitUtc).toEqual(utc)
      expect(values(local.buckets)).toEqual([
        ['2026-03-27T23:00:00.000Z', src.value],
        ['2026-03-28T23:00:00.000Z', src.value],
        ['2026-03-29T22:00:00.000Z', src.value],
      ])
    })

    test(`${src.source_type}: weekly buckets start on local Monday`, async () => {
      const user = getTestUser()
      await seed(user)
      const input = { ...window, ...src, bucket_size: '1w' as const }

      const utc = await getChartData(user, input)
      const local = await getChartData(user, { ...input, tz: 'Europe/Stockholm' })

      expect(values(utc.buckets)).toEqual([['2026-03-23T00:00:00.000Z', 3 * src.value]])
      expect(values(local.buckets)).toEqual([
        ['2026-03-22T23:00:00.000Z', 2 * src.value],
        ['2026-03-29T22:00:00.000Z', src.value],
      ])
    })
  }

  test('activity_type breakdown buckets by local day', async () => {
    const user = getTestUser()
    await seed(user)
    const input = {
      ...window,
      aggregation: 'count' as const,
      breakdown_fields: ['size'],
      bucket_size: '1d' as const,
      pattern: 'coffee',
      source_type: 'activity_type' as const,
    }

    const local = await getChartData(user, { ...input, tz: 'Europe/Stockholm' })

    expect(local.buckets).toEqual([
      { bucket_start: '2026-03-27T23:00:00.000Z', series: { large: 1 } },
      { bucket_start: '2026-03-28T23:00:00.000Z', series: { large: 1 } },
      { bucket_start: '2026-03-29T22:00:00.000Z', series: { large: 1 } },
    ])
    expect(await getChartData(user, { ...input, tz: 'UTC' })).toEqual(await getChartData(user, input))
  })

  test('hourly buckets follow the local hour in a half-hour offset zone', async () => {
    const user = getTestUser()
    await insertTimeSeries(user, [
      { metric: 'weight', source: 'manual', time: new Date('2026-01-10T10:29:00Z'), value: 70 },
      { metric: 'weight', source: 'manual', time: new Date('2026-01-10T10:31:00Z'), value: 71 },
    ])
    const input = {
      aggregation: 'count' as const,
      bucket_size: '1h' as const,
      end: '2026-01-11T00:00:00Z',
      pattern: 'weight',
      source_type: 'metric' as const,
      start: '2026-01-10T00:00:00Z',
    }

    expect(values((await getChartData(user, input)).buckets)).toEqual([['2026-01-10T10:00:00.000Z', 2]])
    expect(values((await getChartData(user, { ...input, tz: 'Asia/Kolkata' })).buckets)).toEqual([
      ['2026-01-10T09:30:00.000Z', 1],
      ['2026-01-10T10:30:00.000Z', 1],
    ])
  })
})

describe('chart data for HRV by context', () => {
  beforeEach(async () => {
    await cleanTestDb()
  })

  test('hrv_sleep charts only the samples during sleep, per local day and week', async () => {
    const user = getTestUser()
    // Nights around local midnight (CET): Sun 1 to Mon 2, and Mon 2 to Tue 3 February 2026.
    for (const [start, end] of [
      ['2026-02-01T22:00:00Z', '2026-02-02T06:00:00Z'],
      ['2026-02-02T22:00:00Z', '2026-02-03T06:00:00Z'],
    ]) {
      await insertActivity(user, {
        activity_type: 'sleep',
        end_time: new Date(end),
        source: 'oura',
        start_time: new Date(start),
      })
    }
    await insertTimeSeries(
      user,
      (
        [
          ['2026-02-01T22:30:00Z', 30],
          ['2026-02-01T23:30:00Z', 40],
          ['2026-02-02T03:00:00Z', 60],
          ['2026-02-02T12:00:00Z', 10],
          ['2026-02-03T03:00:00Z', 80],
        ] as const
      ).map(([time, value]) => ({
        metric: 'hrv_rmssd',
        source: 'oura' as const,
        time: new Date(time),
        value,
      })),
    )
    const chart = async (
      aggregation: 'count' | 'max' | 'mean' | 'sum',
      bucket_size: '1d' | '1w',
      pattern = 'hrv_sleep',
    ) =>
      (
        await getChartData(user, {
          aggregation,
          bucket_size,
          end: '2026-02-10T00:00:00Z',
          pattern,
          source_type: 'metric',
          start: '2026-01-20T00:00:00Z',
          tz: 'Europe/Stockholm',
        })
      ).buckets
    const [sunday, monday, tuesday] = ['2026-01-31', '2026-02-01', '2026-02-02'].map(
      (day) => `${day}T23:00:00.000Z`,
    )

    expect(await chart('mean', '1d')).toEqual([
      { bucket_start: sunday, value: 30 },
      { bucket_start: monday, value: 50 },
      { bucket_start: tuesday, value: 80 },
    ])
    expect(await chart('mean', '1w')).toEqual([
      { bucket_start: '2026-01-25T23:00:00.000Z', value: 30 },
      { bucket_start: monday, value: 60 },
    ])
    expect((await chart('sum', '1w'))[1]).toMatchObject({ value: 180 })
    expect((await chart('count', '1w'))[1]).toMatchObject({ value: 3 })
    expect((await chart('max', '1w'))[1]).toMatchObject({ value: 80 })
    expect(await chart('mean', '1d', 'hrv_awake')).toEqual([{ bucket_start: monday, value: 10 }])
    expect(await chart('mean', '1d', 'hrv_activity')).toEqual([])
  })
})

describe('chart data over list-item measures', () => {
  beforeEach(async () => {
    await cleanTestDb()
  })

  const gravlSet = (exercise: string, weight: number, reps: number, setType = 'normal') => ({
    distance: null,
    exercise,
    order: 0,
    reps,
    rpe: null,
    set_type: setType,
    time: null,
    weight,
  })

  test('highest Bench Press e1RM per week, and one series per exercise', async () => {
    const user = getTestUser()
    const lift = (startIso: string, sets: Record<string, unknown>[]) =>
      insertActivity(user, {
        activity_type: 'strength_training',
        data: { sets },
        end_time: new Date(new Date(startIso).getTime() + 3_600_000),
        source: 'gravl',
        start_time: new Date(startIso),
      })
    await lift('2026-08-01T17:00:00Z', [
      gravlSet('Bench Press', 40, 10, 'warmup'),
      gravlSet('Bench Press', 80, 5),
      gravlSet('Squat', 100, 5),
    ])
    await lift('2026-08-08T17:00:00Z', [gravlSet('bench press', 85, 3), gravlSet('Squat', 110, 3)])
    const input = {
      aggregation: 'max' as const,
      bucket_size: '1w' as const,
      end: '2026-08-31T00:00:00Z',
      measure: 'e1rm' as const,
      pattern: 'strength_training',
      source_type: 'activity_type' as const,
      start: '2026-07-01T00:00:00Z',
    }

    const bench = await getChartData(user, {
      ...input,
      filter_field: 'sets.exercise',
      filter_value: 'Bench Press',
    })
    const perExercise = await getChartData(user, { ...input, breakdown_fields: ['sets.exercise'] })

    expect(bench).toEqual({
      buckets: [
        { bucket_start: '2026-07-27T00:00:00.000Z', value: 93.3 },
        { bucket_start: '2026-08-03T00:00:00.000Z', value: 93.5 },
      ],
    })
    expect(perExercise.breakdown_series).toEqual(['Squat', 'bench press'])
    expect(perExercise.buckets).toEqual([
      { bucket_start: '2026-07-27T00:00:00.000Z', series: { Squat: 116.7, 'bench press': 93.3 } },
      { bucket_start: '2026-08-03T00:00:00.000Z', series: { Squat: 121, 'bench press': 93.5 } },
    ])
  })
})

describe('breaking a chart down by who the activity was with (@people)', () => {
  beforeEach(async () => {
    await cleanTestDb()
  })

  const walk = async (user: string, startIso: string, minutes: number, data: Record<string, unknown> = {}) =>
    insertActivity(user, {
      activity_type: 'walking',
      data,
      end_time: new Date(new Date(startIso).getTime() + minutes * 60_000),
      source: 'manual',
      start_time: new Date(startIso),
    })

  const juneInput = {
    bucket_size: '1M' as const,
    end: '2026-07-01T00:00:00Z',
    pattern: 'walking',
    source_type: 'activity_type' as const,
    start: '2026-06-01T00:00:00Z',
    tz: 'UTC',
  }

  /**
   * a1 Anna (happy, 1h); a2 Anna + Bo (sad, 1h); a3 nobody (happy, 30m); a4 Bo, superseding a row
   * linked to Bo and the second Anna (1h); a5 only a deleted person (1h); a6 an archived person (1h).
   */
  const seedJune = async (user: string) => {
    const anna = await insertPerson(user, { name: 'Anna' })
    const bo = await insertPerson(user, { name: 'Bo' })
    const anna2 = await insertPerson(user, { name: 'Anna' })
    const gone = await insertPerson(user, { name: 'Cy' })
    const archived = await insertPerson(user, { name: 'Di' })
    await softDeletePerson(user, gone.id)
    await updatePerson(user, archived.id, { archived: true })

    await addActivityPeople(user, await walk(user, '2026-06-02T10:00:00Z', 60, { mood: 'happy' }), [anna.id])
    await addActivityPeople(user, await walk(user, '2026-06-03T10:00:00Z', 60, { mood: 'sad' }), [
      anna.id,
      bo.id,
    ])
    await walk(user, '2026-06-04T10:00:00Z', 30, { mood: 'happy' })
    const winner = await walk(user, '2026-06-05T10:00:00Z', 60)
    const superseded = await insertActivity(user, {
      activity_type: 'walking',
      data: {},
      end_time: new Date('2026-06-05T11:00:00Z'),
      source: 'garmin',
      start_time: new Date('2026-06-05T10:00:00Z'),
    })
    await query(user, 'UPDATE activities SET superseded_by = $1 WHERE id = $2', [winner, superseded])
    await addActivityPeople(user, winner, [bo.id])
    await addActivityPeople(user, superseded, [bo.id, anna2.id])
    await addActivityPeople(user, await walk(user, '2026-06-06T10:00:00Z', 60), [gone.id])
    await addActivityPeople(user, await walk(user, '2026-06-07T10:00:00Z', 60), [archived.id])
  }

  test('count: one series per person, an activity in each of its people, merge groups once', async () => {
    const user = getTestUser()
    await seedJune(user)

    const result = await getChartData(user, {
      ...juneInput,
      aggregation: 'count',
      breakdown_fields: ['@people'],
    })

    expect(result.breakdown_series).toEqual(['(none)', 'Anna', 'Anna (2)', 'Bo', 'Di'])
    expect(result.buckets).toEqual([
      {
        bucket_start: '2026-06-01T00:00:00.000Z',
        series: { '(none)': 2, Anna: 2, 'Anna (2)': 1, Bo: 2, Di: 1 },
      },
    ])
  })

  test('sum: the hours of each person', async () => {
    const user = getTestUser()
    await seedJune(user)

    const result = await getChartData(user, {
      ...juneInput,
      aggregation: 'sum',
      breakdown_fields: ['@people'],
    })

    expect(result.buckets).toEqual([
      {
        bucket_start: '2026-06-01T00:00:00.000Z',
        series: { '(none)': 1.5, Anna: 2, 'Anna (2)': 1, Bo: 2, Di: 1 },
      },
    ])
  })

  test('a same-named person keeps their suffix in a range the other is absent from', async () => {
    const user = getTestUser()
    await insertPerson(user, { name: 'Anna' })
    const gone = await insertPerson(user, { name: 'Anna' })
    const anna2 = await insertPerson(user, { name: 'Anna' })
    await softDeletePerson(user, gone.id)
    await addActivityPeople(user, await walk(user, '2026-06-02T10:00:00Z', 60), [anna2.id])

    const result = await getChartData(user, {
      ...juneInput,
      aggregation: 'count',
      breakdown_fields: ['@people'],
    })

    expect(result.breakdown_series).toEqual(['Anna (2)'])
  })

  test('compound with a data field, in the order of breakdown_fields', async () => {
    const user = getTestUser()
    await seedJune(user)

    const peopleFirst = await getChartData(user, {
      ...juneInput,
      aggregation: 'count',
      breakdown_fields: ['@people', 'mood'],
    })
    const moodFirst = await getChartData(user, {
      ...juneInput,
      aggregation: 'count',
      breakdown_fields: ['mood', '@people'],
    })

    expect(peopleFirst.breakdown_series).toEqual([
      '(none) / (none)',
      '(none) / happy',
      'Anna (2) / (none)',
      'Anna / happy',
      'Anna / sad',
      'Bo / (none)',
      'Bo / sad',
      'Di / (none)',
    ])
    expect(moodFirst.breakdown_series).toEqual([
      '(none) / (none)',
      '(none) / Anna (2)',
      '(none) / Bo',
      '(none) / Di',
      'happy / (none)',
      'happy / Anna',
      'sad / Anna',
      'sad / Bo',
    ])
  })

  test('a data field named people is still a data field', async () => {
    const user = getTestUser()
    const anna = await insertPerson(user, { name: 'Anna' })
    await addActivityPeople(user, await walk(user, '2026-06-02T10:00:00Z', 60, { people: 'crowd' }), [
      anna.id,
    ])

    const result = await getChartData(user, {
      ...juneInput,
      aggregation: 'count',
      breakdown_fields: ['people'],
    })

    expect(result.breakdown_series).toEqual(['crowd'])
  })

  test('a trend has one EMA per person', async () => {
    const user = getTestUser()
    const daysAgo = (days: number) => {
      const d = new Date()
      d.setUTCDate(d.getUTCDate() - days)
      d.setUTCHours(12, 0, 0, 0)
      return d.toISOString()
    }
    const anna = await insertPerson(user, { name: 'Anna' })
    const bo = await insertPerson(user, { name: 'Bo' })
    await addActivityPeople(user, await walk(user, daysAgo(3), 60), [anna.id])
    await addActivityPeople(user, await walk(user, daysAgo(2), 60), [anna.id, bo.id])
    await walk(user, daysAgo(1), 60)

    const result = await getTrend(user, {
      aggregation: 'count',
      breakdown_fields: ['@people'],
      display_period: 'daily',
      lookback_days: 10,
      pattern: 'walking',
      source_type: 'activity_type',
      tz: 'UTC',
    })

    expect(result.breakdown_series).toEqual(['(none)', 'Anna', 'Bo'])
    expect(Object.keys(result.breakdown_histories ?? {}).sort()).toEqual(['(none)', 'Anna', 'Bo'])
    const bo3 = result.breakdown_histories!['Bo']
    const anna3 = result.breakdown_histories!['Anna']
    expect(bo3.map((p) => p.date)).toEqual(anna3.map((p) => p.date))
    expect(anna3.at(-1)!.value).toBeGreaterThan(bo3.at(-1)!.value)
  })

  test('with a measure, alone and beside an item path', async () => {
    const user = getTestUser()
    const anna = await insertPerson(user, { name: 'Anna' })
    const bo = await insertPerson(user, { name: 'Bo' })
    const set = (exercise: string) => ({ exercise, reps: 5, set_type: 'normal', weight: 50 })
    const lift = (startIso: string, sets: Record<string, unknown>[]) =>
      insertActivity(user, {
        activity_type: 'strength_training',
        data: { sets },
        end_time: new Date(new Date(startIso).getTime() + 3_600_000),
        source: 'gravl',
        start_time: new Date(startIso),
      })
    await addActivityPeople(
      user,
      await lift('2026-06-02T17:00:00Z', [set('Bench Press'), set('Bench Press'), set('Squat')]),
      [anna.id],
    )
    await addActivityPeople(
      user,
      await lift('2026-06-09T17:00:00Z', [set('Bench Press'), set('Bench Press')]),
      [anna.id, bo.id],
    )
    await lift('2026-06-16T17:00:00Z', [set('Squat')])
    const input = {
      ...juneInput,
      aggregation: 'sum' as const,
      measure: 'set_count' as const,
      pattern: 'strength_training',
    }

    const perPerson = await getChartData(user, { ...input, breakdown_fields: ['@people'] })
    const perPersonAndExercise = await getChartData(user, {
      ...input,
      breakdown_fields: ['@people', 'sets.exercise'],
    })

    expect(perPerson.breakdown_series).toEqual(['(none)', 'Anna', 'Bo'])
    expect(perPerson.buckets).toEqual([
      { bucket_start: '2026-06-01T00:00:00.000Z', series: { '(none)': 1, Anna: 5, Bo: 2 } },
    ])
    expect(perPersonAndExercise.buckets).toEqual([
      {
        bucket_start: '2026-06-01T00:00:00.000Z',
        series: {
          '(none) / Squat': 1,
          'Anna / Bench Press': 4,
          'Anna / Squat': 1,
          'Bo / Bench Press': 2,
        },
      },
    ])
  })

  test('the SQL and measure paths read the people of rows linked more than one step apart', async () => {
    const user = getTestUser()
    const anna = await insertPerson(user, { name: 'Anna' })
    const sets = [{ exercise: 'Squat', reps: 5, set_type: 'normal', weight: 80 }]
    const startTime = new Date('2026-06-02T17:00:00Z')
    const endTime = new Date('2026-06-02T18:00:00Z')
    const lift = (source: 'garmin' | 'gravl') =>
      insertActivity(user, {
        activity_type: 'strength_training',
        data: { sets },
        end_time: endTime,
        source,
        start_time: startTime,
      })
    const target = await lift('gravl')
    const third = await lift('garmin')
    const override = (await insertOverride(user, [target], {
      activity_type: 'strength_training',
      data: { sets },
      end_time: endTime,
      start_time: startTime,
    }))!.id!
    await query(user, 'UPDATE activities SET superseded_by = $1 WHERE id = $2', [override, target])
    await query(user, 'UPDATE activities SET superseded_by = $1 WHERE id = $2', [target, third])
    await addActivityPeople(user, third, [anna.id])
    const input = { ...juneInput, breakdown_fields: ['@people'], pattern: 'strength_training' }
    const counted = () => getChartData(user, { ...input, aggregation: 'count' })

    expect((await counted()).buckets).toEqual([
      { bucket_start: '2026-06-01T00:00:00.000Z', series: { Anna: 1 } },
    ])
    const measured = await getChartData(user, { ...input, aggregation: 'sum', measure: 'set_count' })
    expect(measured.breakdown_series).toEqual(['Anna'])
    expect(measured.buckets).toEqual([{ bucket_start: '2026-06-01T00:00:00.000Z', series: { Anna: 1 } }])

    await addActivityPeople(user, target, [anna.id])
    await addActivityPeople(user, override, [anna.id])
    expect((await counted()).buckets).toEqual([
      { bucket_start: '2026-06-01T00:00:00.000Z', series: { Anna: 1 } },
    ])
  })
})

describe('journal chart data', () => {
  beforeEach(async () => {
    await cleanTestDb()
  })

  const range = { end: '2024-03-31T23:59:59Z', start: '2024-03-01T00:00:00Z' }
  const at = (iso: string) => new Date(iso)

  test('counts entries and sums their words per bucket', async () => {
    const user = getTestUser()
    await insertNote(user, 'time', null, 'one two three', at('2024-03-04T10:00:00Z'))
    await insertNote(user, 'time', null, 'four', at('2024-03-05T10:00:00Z'))
    await insertNote(user, 'day', null, '', undefined, undefined, { date: '2024-03-12' })

    const base = { ...range, bucket_size: '1w' as const, source_type: 'journal' as const, tz: 'UTC' }
    expect(await getChartData(user, { ...base, aggregation: 'count' })).toEqual({
      buckets: [
        { bucket_start: '2024-03-04T00:00:00.000Z', value: 2 },
        { bucket_start: '2024-03-11T00:00:00.000Z', value: 1 },
      ],
    })
    expect(await getChartData(user, { ...base, aggregation: 'sum' })).toEqual({
      buckets: [
        { bucket_start: '2024-03-04T00:00:00.000Z', value: 4 },
        { bucket_start: '2024-03-11T00:00:00.000Z', value: 0 },
      ],
    })
  })

  test('breaks down by tag, by person and by both', async () => {
    const user = getTestUser()
    const alex = await insertPerson(user, { name: 'Alex' })
    await insertNote(user, 'time', null, 'A', at('2024-03-04T10:00:00Z'), undefined, {
      related: [{ entity_id: alex.id, entity_type: 'person' }],
      tags: ['travel', 'family'],
    })
    await insertNote(user, 'time', null, 'B', at('2024-03-04T11:00:00Z'))
    const base = {
      ...range,
      aggregation: 'count' as const,
      bucket_size: '1M' as const,
      source_type: 'journal' as const,
    }

    expect(await getChartData(user, { ...base, breakdown_fields: ['@tags'] })).toEqual({
      breakdown_fields: ['@tags'],
      breakdown_series: ['(none)', 'family', 'travel'],
      buckets: [{ bucket_start: '2024-03-01T00:00:00.000Z', series: { '(none)': 1, family: 1, travel: 1 } }],
    })
    expect(await getChartData(user, { ...base, breakdown_fields: ['@people'] })).toMatchObject({
      breakdown_series: ['(none)', 'Alex'],
      buckets: [{ series: { '(none)': 1, Alex: 1 } }],
    })
    expect(await getChartData(user, { ...base, breakdown_fields: ['@tags', '@people'] })).toMatchObject({
      breakdown_series: ['(none) / (none)', 'family / Alex', 'travel / Alex'],
    })
  })

  test('folds a breakdown of more than twelve tags into the eleven largest and Other', async () => {
    const user = getTestUser()
    for (let i = 0; i < 13; i++) {
      const tag = `tag${String(i).padStart(2, '0')}`
      for (let n = 0; n <= i; n++) {
        await insertNote(user, 'time', null, 'x', at(`2024-03-0${1 + (n % 2)}T10:00:00Z`), undefined, {
          tags: [tag],
        })
      }
    }
    const result = await getChartData(user, {
      ...range,
      aggregation: 'count',
      breakdown_fields: ['@tags'],
      bucket_size: '1M',
      source_type: 'journal',
    })
    const kept = JOURNAL_BREAKDOWN_MAX_SERIES - 1
    const folded = 13 - kept
    expect(result.breakdown_series).toEqual([
      ...Array.from({ length: kept }, (_, i) => `tag${String(i + folded).padStart(2, '0')}`),
      'Other',
    ])
    expect(result.buckets).toEqual([
      expect.objectContaining({
        series: expect.objectContaining({ Other: (folded * (folded + 1)) / 2, tag12: 13 }),
      }),
    ])
  })

  test('filters by tags, a related person and text', async () => {
    const user = getTestUser()
    const sam = await insertPerson(user, { name: 'Sam' })
    await insertNote(user, 'time', null, 'By the sea', at('2024-03-04T10:00:00Z'), undefined, {
      related: [{ entity_id: sam.id, entity_type: 'person' }],
      tags: ['travel'],
    })
    await insertNote(user, 'time', null, 'At the office', at('2024-03-04T11:00:00Z'), undefined, {
      tags: ['work'],
    })
    const count = async (filters: Record<string, string>) => {
      const result = await getChartData(user, {
        ...range,
        aggregation: 'count',
        bucket_size: '1M',
        source_type: 'journal',
        ...filters,
      })
      return result.buckets.reduce((sum, b) => sum + ('value' in b ? b.value : 0), 0)
    }
    expect(await count({})).toBe(2)
    expect(await count({ journal_tags: 'travel' })).toBe(1)
    expect(await count({ journal_related_id: sam.id, journal_related_type: 'person' })).toBe(1)
    expect(await count({ journal_q: 'office' })).toBe(1)
  })

  test('refuses a mean and a bad filter', async () => {
    const user = getTestUser()
    const base = { ...range, bucket_size: '1d' as const, source_type: 'journal' as const }
    await expect(getChartData(user, { ...base, aggregation: 'mean' })).rejects.toThrow(
      'a journal chart counts entries (count) or sums their words (sum)',
    )
    await expect(
      getChartData(user, { ...base, aggregation: 'count', journal_tags: 'no good!' }),
    ).rejects.toThrow('Not a valid tag list')
  })
})
