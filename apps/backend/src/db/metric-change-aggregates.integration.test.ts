import { afterAll, beforeAll, beforeEach, describe, expect, test } from 'vitest'

import { cleanTestDb, getTestUser, startTestDb, stopTestDb } from '../test/db-test-helper.ts'
import { getMetricChangeAggregates } from './metric-change-aggregates.ts'
import { deleteTimeSeriesPoint, insertTimeSeries } from './time-series.ts'

const CONTAINER_TIMEOUT = 120_000

const empty = { changed_at: null, count: 0, deleted: 0 }

describe('metric change aggregates integration', () => {
  beforeAll(async () => {
    await startTestDb()
  }, CONTAINER_TIMEOUT)

  afterAll(async () => {
    await stopTestDb()
  })

  beforeEach(async () => {
    await cleanTestDb()
  })

  test('an empty list answers nothing', async () => {
    expect(await getMetricChangeAggregates(getTestUser(), [])).toEqual({})
  })

  test('a metric without rows is answered empty', async () => {
    expect(await getMetricChangeAggregates(getTestUser(), ['vo2_max', 'broad_jump'])).toEqual({
      broad_jump: empty,
      vo2_max: empty,
    })
  })

  test('counts live and soft-deleted rows, and moves changed_at on an update', async () => {
    const user = getTestUser()
    const at = new Date('2026-06-01T06:00:00Z')
    await insertTimeSeries(user, [
      { metric: 'vo2_max', source: 'manual', time: at, value: 45 },
      { metric: 'vo2_max', source: 'garmin', time: at, value: 46 },
      { metric: 'broad_jump', source: 'manual', time: at, unit: 'cm', value: 230 },
      { metric: 'steps', source: 'health_connect_aggregate', time: at, value: 1000 },
    ])

    const inserted = await getMetricChangeAggregates(user, ['vo2_max', 'broad_jump', 'resting_heart_rate'])
    expect(Object.keys(inserted).toSorted()).toEqual(['broad_jump', 'resting_heart_rate', 'vo2_max'])
    expect(inserted.vo2_max).toMatchObject({ count: 2, deleted: 0 })
    expect(inserted.broad_jump).toMatchObject({ count: 1, deleted: 0 })
    expect(inserted.broad_jump?.changed_at).not.toBeNull()
    expect(inserted.resting_heart_rate).toEqual(empty)

    await deleteTimeSeriesPoint(user, 'vo2_max', at, 'manual')
    const deleted = await getMetricChangeAggregates(user, ['vo2_max', 'broad_jump'])
    expect(deleted.vo2_max).toMatchObject({ count: 1, deleted: 1 })
    expect(deleted.broad_jump).toEqual(inserted.broad_jump)

    await insertTimeSeries(user, [
      { metric: 'broad_jump', source: 'manual', time: at, unit: 'cm', value: 240 },
    ])
    const updated = await getMetricChangeAggregates(user, ['vo2_max', 'broad_jump'])
    expect(updated.broad_jump?.count).toBe(1)
    expect(updated.broad_jump?.changed_at).not.toBe(deleted.broad_jump?.changed_at)
    expect(updated.vo2_max).toEqual(deleted.vo2_max)
  })
})
