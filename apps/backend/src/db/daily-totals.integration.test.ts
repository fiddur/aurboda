import { afterAll, beforeAll, beforeEach, describe, expect, test } from 'vitest'

import type { DailyTotal } from './daily-totals.ts'

import { cleanTestDb, getTestUser, startTestDb, stopTestDb } from '../test/db-test-helper.ts'
import { query, withUserTransaction } from './connection.ts'
import { writeDailyTotalIn, writeDailyTotals } from './daily-totals.ts'
import { deleteTimeSeriesPoint, insertTimeSeries } from './time-series.ts'

const CONTAINER_TIMEOUT = 120_000

const STOCKHOLM_MIDNIGHT = new Date('2024-07-14T22:00:00Z')
const NEW_YORK_MIDNIGHT = new Date('2024-07-15T04:00:00Z')
const NOON_UTC = new Date('2024-07-15T12:00:00Z')

const total = (overrides: Partial<DailyTotal> = {}): DailyTotal => ({
  date: '2024-07-15',
  metric: 'calories_total',
  source: 'garmin',
  time: STOCKHOLM_MIDNIGHT,
  unit: 'kcal',
  value: 2400,
  ...overrides,
})

const rows = async (user: string) =>
  (
    await query<{ time: Date; metric: string; source: string; value: number; deleted: boolean }>(
      user,
      `SELECT time, metric, source, value, deleted_at IS NOT NULL AS deleted
         FROM time_series ORDER BY time, metric, source`,
    )
  ).rows

const index = async (user: string) =>
  (
    await query<{ source: string; metric: string; date: string; time: Date }>(
      user,
      `SELECT source, metric, date::text AS date, time FROM daily_total_days ORDER BY source, metric, date`,
    )
  ).rows

describe('writeDailyTotals', () => {
  beforeAll(async () => {
    await startTestDb()
  }, CONTAINER_TIMEOUT)

  afterAll(async () => {
    await stopTestDb()
  })

  beforeEach(async () => {
    await cleanTestDb()
  })

  test('stores the total and where it is', async () => {
    const user = getTestUser()

    await writeDailyTotals(user, [total()])

    expect(await rows(user)).toEqual([
      { deleted: false, metric: 'calories_total', source: 'garmin', time: STOCKHOLM_MIDNIGHT, value: 2400 },
    ])
    expect(await index(user)).toEqual([
      { date: '2024-07-15', metric: 'calories_total', source: 'garmin', time: STOCKHOLM_MIDNIGHT },
    ])
  })

  test('the same date at another instant replaces the row, leaving other dates, metrics and sources alone', async () => {
    const user = getTestUser()
    await writeDailyTotals(user, [
      total(),
      total({ date: '2024-07-14', time: new Date('2024-07-13T22:00:00Z'), value: 2300 }),
      total({ metric: 'steps', unit: 'count', value: 9000 }),
    ])
    await insertTimeSeries(user, [
      { metric: 'calories_total', source: 'aurboda', time: STOCKHOLM_MIDNIGHT, value: 2 },
    ])

    await writeDailyTotals(user, [total({ time: NEW_YORK_MIDNIGHT, value: 2500 })])

    expect(await rows(user)).toEqual([
      {
        deleted: false,
        metric: 'calories_total',
        source: 'garmin',
        time: new Date('2024-07-13T22:00:00Z'),
        value: 2300,
      },
      { deleted: false, metric: 'calories_total', source: 'aurboda', time: STOCKHOLM_MIDNIGHT, value: 2 },
      { deleted: false, metric: 'steps', source: 'garmin', time: STOCKHOLM_MIDNIGHT, value: 9000 },
      { deleted: false, metric: 'calories_total', source: 'garmin', time: NEW_YORK_MIDNIGHT, value: 2500 },
    ])
    expect((await index(user)).find((e) => e.metric === 'calories_total' && e.date === '2024-07-15')).toEqual(
      {
        date: '2024-07-15',
        metric: 'calories_total',
        source: 'garmin',
        time: NEW_YORK_MIDNIGHT,
      },
    )
  })

  test('the same instant again updates the value in place', async () => {
    const user = getTestUser()
    await writeDailyTotals(user, [total()])

    await writeDailyTotals(user, [total({ value: 2600 })])

    expect(await rows(user)).toEqual([
      { deleted: false, metric: 'calories_total', source: 'garmin', time: STOCKHOLM_MIDNIGHT, value: 2600 },
    ])
  })

  test('a date with no entry yet removes the row an earlier version left at the legacy instant', async () => {
    const user = getTestUser()
    await insertTimeSeries(user, [
      { metric: 'calories_total', source: 'garmin', time: NOON_UTC, value: 2400 },
      { metric: 'steps', source: 'garmin', time: NOON_UTC, value: 9000 },
    ])

    await writeDailyTotals(user, [total({ value: 2450 })], { legacyTime: NOON_UTC })

    expect(await rows(user)).toEqual([
      { deleted: false, metric: 'calories_total', source: 'garmin', time: STOCKHOLM_MIDNIGHT, value: 2450 },
      { deleted: false, metric: 'steps', source: 'garmin', time: NOON_UTC, value: 9000 },
    ])
  })

  test('once the date has an entry, the legacy instant is not looked at', async () => {
    const user = getTestUser()
    await writeDailyTotals(user, [total()], { legacyTime: NOON_UTC })
    await insertTimeSeries(user, [{ metric: 'calories_total', source: 'garmin', time: NOON_UTC, value: 1 }])

    await writeDailyTotals(user, [total({ value: 2500 })], { legacyTime: NOON_UTC })

    expect((await rows(user)).map((r) => [r.time, r.value])).toEqual([
      [STOCKHOLM_MIDNIGHT, 2500],
      [NOON_UTC, 1],
    ])
  })

  test('keeping the indexed instant writes the new value there rather than moving the row', async () => {
    const user = getTestUser()
    await writeDailyTotals(user, [total()])

    await writeDailyTotals(user, [total({ time: NEW_YORK_MIDNIGHT, value: 2500 })], { keepIndexedTime: true })

    expect(await rows(user)).toEqual([
      { deleted: false, metric: 'calories_total', source: 'garmin', time: STOCKHOLM_MIDNIGHT, value: 2500 },
    ])
    expect(await index(user)).toEqual([
      { date: '2024-07-15', metric: 'calories_total', source: 'garmin', time: STOCKHOLM_MIDNIGHT },
    ])
  })

  test('keeping the indexed instant still writes a first total at its own time', async () => {
    const user = getTestUser()

    await writeDailyTotals(user, [total({ time: NEW_YORK_MIDNIGHT })], { keepIndexedTime: true })

    expect((await rows(user)).map((r) => r.time)).toEqual([NEW_YORK_MIDNIGHT])
  })

  test('a total the user deleted stays deleted when it moves', async () => {
    const user = getTestUser()
    await writeDailyTotals(user, [total()])
    await deleteTimeSeriesPoint(user, 'calories_total', STOCKHOLM_MIDNIGHT, 'garmin')

    await writeDailyTotals(user, [total({ time: NEW_YORK_MIDNIGHT, value: 2500 })])

    expect(await rows(user)).toEqual([
      { deleted: true, metric: 'calories_total', source: 'garmin', time: NEW_YORK_MIDNIGHT, value: 2500 },
    ])
  })

  test('two first writes of one date at different instants leave one row', async () => {
    const user = getTestUser()

    await Promise.all([
      writeDailyTotals(user, [total()]),
      writeDailyTotals(user, [total({ time: NEW_YORK_MIDNIGHT, value: 2500 })]),
    ])

    const stored = await rows(user)
    expect(stored).toHaveLength(1)
    expect(await index(user)).toEqual([
      { date: '2024-07-15', metric: 'calories_total', source: 'garmin', time: stored[0]!.time },
    ])
  })

  test('a first write that sweeps removes the unindexed rows of the date within half a day', async () => {
    const user = getTestUser()
    const source = 'health_connect_aggregate'
    const nextDay = new Date('2024-07-15T22:00:00Z')
    await writeDailyTotals(user, [total({ date: '2024-07-16', source, time: nextDay, value: 2600 })])
    await insertTimeSeries(user, [
      { metric: 'calories_total', source, time: new Date('2024-07-15T00:00:00Z'), value: 2300 },
      { metric: 'calories_total', source, time: new Date('2024-07-14T04:00:00Z'), value: 2100 },
      { metric: 'steps', source, time: new Date('2024-07-15T00:00:00Z'), value: 9000 },
    ])

    await withUserTransaction(user, (tx) =>
      writeDailyTotalIn(tx, total({ source, time: new Date('2024-07-15T04:00:00Z') }), {
        sweepUnindexed: true,
      }),
    )

    expect((await rows(user)).map((r) => [r.time.toISOString(), r.metric, r.value])).toEqual([
      ['2024-07-14T04:00:00.000Z', 'calories_total', 2100],
      ['2024-07-15T00:00:00.000Z', 'steps', 9000],
      ['2024-07-15T04:00:00.000Z', 'calories_total', 2400],
      ['2024-07-15T22:00:00.000Z', 'calories_total', 2600],
    ])
  })

  test('without sweeping, a first write leaves other rows of the date alone', async () => {
    const user = getTestUser()
    await insertTimeSeries(user, [
      { metric: 'calories_total', source: 'garmin', time: new Date('2024-07-15T00:00:00Z'), value: 2300 },
    ])

    await writeDailyTotals(user, [total()])

    expect(await rows(user)).toHaveLength(2)
  })

  test('writes nothing for no totals', async () => {
    const user = getTestUser()

    await writeDailyTotals(user, [])

    expect(await rows(user)).toEqual([])
    expect(await index(user)).toEqual([])
  })
})
