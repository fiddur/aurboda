import { afterAll, beforeAll, beforeEach, describe, expect, test } from 'vitest'

import { cleanTestDb, getTestUser, startTestDb, stopTestDb } from '../test/db-test-helper.ts'
import { getFfmiInputAggregates } from './ffmi-inputs.ts'
import { deleteTimeSeriesPoint, insertTimeSeries } from './time-series.ts'

const CONTAINER_TIMEOUT = 120_000

const empty = { changed_at: null, count: 0, deleted: 0 }

describe('fat-free mass index input aggregates integration', () => {
  beforeAll(async () => {
    await startTestDb()
  }, CONTAINER_TIMEOUT)

  afterAll(async () => {
    await stopTestDb()
  })

  beforeEach(async () => {
    await cleanTestDb()
  })

  test('is empty for a user without inputs', async () => {
    expect(await getFfmiInputAggregates(getTestUser())).toEqual({
      body_fat: empty,
      height: empty,
      lean_body_mass: empty,
      weight: empty,
    })
  })

  test('counts each input, and changes on a soft delete and on an update', async () => {
    const user = getTestUser()
    const at = new Date('2026-06-01T06:00:00Z')
    await insertTimeSeries(user, [
      { metric: 'weight', source: 'manual', time: at, value: 96 },
      { metric: 'weight', source: 'withings', time: at, value: 96.2 },
      { metric: 'body_fat', source: 'withings', time: at, value: 20 },
      { metric: 'lean_body_mass', source: 'withings', time: at, value: 76.8 },
      { metric: 'height', source: 'manual', time: at, value: 1.9 },
      { metric: 'steps', source: 'health_connect_aggregate', time: at, value: 1000 },
    ])

    const inserted = await getFfmiInputAggregates(user)
    expect(inserted.weight).toMatchObject({ count: 2, deleted: 0 })
    expect(inserted.body_fat).toMatchObject({ count: 1, deleted: 0 })
    expect(inserted.lean_body_mass).toMatchObject({ count: 1, deleted: 0 })
    expect(inserted.height).toMatchObject({ count: 1, deleted: 0 })
    expect(inserted.body_fat.changed_at).not.toBeNull()

    await deleteTimeSeriesPoint(user, 'weight', at, 'manual')
    const deleted = await getFfmiInputAggregates(user)
    expect(deleted.weight).toMatchObject({ count: 1, deleted: 1 })
    expect(deleted.body_fat).toEqual(inserted.body_fat)

    await insertTimeSeries(user, [{ metric: 'body_fat', source: 'withings', time: at, value: 19 }])
    const updated = await getFfmiInputAggregates(user)
    expect(updated.body_fat.count).toBe(1)
    expect(updated.body_fat.changed_at).not.toBe(deleted.body_fat.changed_at)
    expect(updated.weight).toEqual(deleted.weight)
  })
})
