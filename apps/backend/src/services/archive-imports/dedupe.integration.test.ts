import { afterAll, beforeAll, beforeEach, describe, expect, test } from 'vitest'

import type { TimeSeriesPoint } from '../../db/index.ts'

import { insertTimeSeries, query } from '../../db/index.ts'
import { cleanTestDb, getTestUser, startTestDb, stopTestDb } from '../../test/db-test-helper.ts'
import { type CumulativeImportSource, writeCumulativeImport } from './dedupe.ts'

const CONTAINER_TIMEOUT = 120_000

const steps = (source: TimeSeriesPoint['source'], iso: string, value: number): TimeSeriesPoint => ({
  metric: 'steps',
  source,
  time: new Date(iso),
  value,
})

const imported = (source: CumulativeImportSource, ...points: [string, number][]) =>
  points.map(([iso, value]) => steps(source, iso, value))

const live = async () =>
  (
    await query<{ source: string; time: Date; value: number }>(
      getTestUser(),
      `SELECT source, time, value FROM time_series WHERE metric = 'steps' AND deleted_at IS NULL ORDER BY time, source`,
    )
  ).rows.map((row) => `${row.source} ${new Date(row.time).toISOString().slice(0, 16)} ${row.value}`)

describe('writeCumulativeImport', () => {
  const user = getTestUser()

  beforeAll(async () => {
    await startTestDb()
  }, CONTAINER_TIMEOUT)

  afterAll(async () => {
    await stopTestDb()
  })

  beforeEach(async () => {
    await cleanTestDb()
  })

  test('writes the days no trusted source covers, and counts a second write as already there', async () => {
    const points = imported('google_health', ['2024-03-01T10:00:00Z', 10], ['2024-03-02T10:00:00Z', 20])

    expect(await writeCumulativeImport(user, 'google_health', points, 'UTC')).toEqual({
      already: 0,
      written: 2,
    })
    expect(await writeCumulativeImport(user, 'google_health', points, 'UTC')).toEqual({
      already: 2,
      written: 0,
    })
    expect(await live()).toEqual(['google_health 2024-03-01T10:00 10', 'google_health 2024-03-02T10:00 20'])
  })

  test('leaves out a day another trusted source covers, for either import source', async () => {
    await insertTimeSeries(user, [
      steps('health_connect_aggregate', '2024-03-01T00:00:00Z', 9000),
      steps('health_connect', '2024-03-02T08:00:00Z', 50),
    ])

    expect(
      await writeCumulativeImport(
        user,
        'google_health',
        imported('google_health', ['2024-03-01T10:00:00Z', 10], ['2024-03-02T10:00:00Z', 20]),
        'UTC',
      ),
    ).toEqual({ already: 1, written: 1 })
    expect(
      await writeCumulativeImport(
        user,
        'google_fit',
        imported('google_fit', ['2024-03-01T11:00:00Z', 11], ['2024-03-03T11:00:00Z', 33]),
        'UTC',
      ),
    ).toEqual({ already: 1, written: 1 })
    expect(await live()).toEqual([
      'health_connect_aggregate 2024-03-01T00:00 9000',
      'health_connect 2024-03-02T08:00 50',
      'google_health 2024-03-02T10:00 20',
      'google_fit 2024-03-03T11:00 33',
    ])
  })

  test('Google Health first: Google Fit leaves its days', async () => {
    await writeCumulativeImport(
      user,
      'google_health',
      imported('google_health', ['2024-03-01T10:00:00Z', 10]),
      'UTC',
    )

    expect(
      await writeCumulativeImport(
        user,
        'google_fit',
        imported('google_fit', ['2024-03-01T12:00:00Z', 12], ['2024-03-02T12:00:00Z', 22]),
        'UTC',
      ),
    ).toEqual({ already: 1, written: 1 })
    expect(await live()).toEqual(['google_health 2024-03-01T10:00 10', 'google_fit 2024-03-02T12:00 22'])
  })

  test('Google Fit first: Google Health takes its days over, and a later Google Fit write stays out', async () => {
    const fit = imported('google_fit', ['2024-03-01T12:00:00Z', 12], ['2024-03-02T12:00:00Z', 22])
    await writeCumulativeImport(user, 'google_fit', fit, 'UTC')

    expect(
      await writeCumulativeImport(
        user,
        'google_health',
        imported('google_health', ['2024-03-01T10:00:00Z', 10]),
        'UTC',
      ),
    ).toEqual({ already: 0, written: 1 })
    expect(await live()).toEqual(['google_health 2024-03-01T10:00 10', 'google_fit 2024-03-02T12:00 22'])

    expect(await writeCumulativeImport(user, 'google_fit', fit, 'UTC')).toEqual({ already: 2, written: 0 })
    expect(await live()).toEqual(['google_health 2024-03-01T10:00 10', 'google_fit 2024-03-02T12:00 22'])
  })

  test('days are calendar days in the timezone given', async () => {
    await insertTimeSeries(user, [steps('health_connect_aggregate', '2024-03-01T23:00:00Z', 9000)])

    expect(
      await writeCumulativeImport(
        user,
        'google_health',
        imported('google_health', ['2024-03-01T22:30:00Z', 1], ['2024-03-01T23:30:00Z', 2]),
        'Europe/Stockholm',
      ),
    ).toEqual({ already: 1, written: 1 })
    expect(await live()).toEqual([
      'google_health 2024-03-01T22:30 1',
      'health_connect_aggregate 2024-03-01T23:00 9000',
    ])
  })

  test.each([
    ['30 then 50', [30, 50]],
    ['50 then 30', [50, 30]],
  ])('keep_greater: a minute written %s ends at 50', async (_order, values) => {
    const [first, second] = values.map((value) =>
      imported('apple_health', ['2024-03-01T10:00:00Z', value], ['2024-03-01T10:01:00Z', 7]),
    )
    const keep = { keep_greater: true }

    expect(await writeCumulativeImport(user, 'apple_health', first, 'UTC', keep)).toEqual({
      already: 0,
      written: 2,
    })
    expect(await writeCumulativeImport(user, 'apple_health', second, 'UTC', keep)).toEqual(
      values[1] > values[0] ? { already: 1, written: 1 } : { already: 2, written: 0 },
    )
    expect(await live()).toEqual(['apple_health 2024-03-01T10:00 50', 'apple_health 2024-03-01T10:01 7'])

    expect(await writeCumulativeImport(user, 'apple_health', second, 'UTC', keep)).toEqual({
      already: 2,
      written: 0,
    })
    expect(await live()).toEqual(['apple_health 2024-03-01T10:00 50', 'apple_health 2024-03-01T10:01 7'])
  })

  test('keep_greater compares only its own source: a lesser source of a greater value is still taken over', async () => {
    await writeCumulativeImport(
      user,
      'google_fit',
      imported('google_fit', ['2024-03-01T10:00:00Z', 100]),
      'UTC',
    )

    expect(
      await writeCumulativeImport(
        user,
        'apple_health',
        imported('apple_health', ['2024-03-01T10:00:00Z', 30]),
        'UTC',
        { keep_greater: true },
      ),
    ).toEqual({ already: 0, written: 1 })
    expect(await live()).toEqual(['apple_health 2024-03-01T10:00 30'])
  })

  test('without keep_greater the later write wins, and a preferred source still takes over a keep_greater day', async () => {
    await writeCumulativeImport(user, 'withings', imported('withings', ['2024-03-01T10:00:00Z', 50]), 'UTC')
    expect(
      await writeCumulativeImport(
        user,
        'withings',
        imported('withings', ['2024-03-01T10:00:00Z', 30]),
        'UTC',
      ),
    ).toEqual({ already: 0, written: 1 })
    expect(await live()).toEqual(['withings 2024-03-01T10:00 30'])

    await writeCumulativeImport(
      user,
      'apple_health',
      imported('apple_health', ['2024-03-02T10:00:00Z', 90]),
      'UTC',
      { keep_greater: true },
    )
    expect(
      await writeCumulativeImport(
        user,
        'withings',
        imported('withings', ['2024-03-02T10:00:00Z', 20]),
        'UTC',
      ),
    ).toEqual({ already: 0, written: 1 })
    expect(
      await writeCumulativeImport(
        user,
        'apple_health',
        imported('apple_health', ['2024-03-02T10:00:00Z', 95]),
        'UTC',
        { keep_greater: true },
      ),
    ).toEqual({ already: 1, written: 0 })
    expect(await live()).toEqual(['withings 2024-03-01T10:00 30', 'withings 2024-03-02T10:00 20'])
  })

  test('two imports sent together do not both take a day', async () => {
    await Promise.all([
      writeCumulativeImport(user, 'google_fit', imported('google_fit', ['2024-03-01T12:00:00Z', 12]), 'UTC'),
      writeCumulativeImport(
        user,
        'google_health',
        imported('google_health', ['2024-03-01T10:00:00Z', 10]),
        'UTC',
      ),
    ])

    expect(await live()).toEqual(['google_health 2024-03-01T10:00 10'])
  })
})
