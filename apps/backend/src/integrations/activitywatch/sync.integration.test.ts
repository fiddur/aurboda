import { afterAll, beforeAll, beforeEach, describe, expect, test } from 'vitest'

import { query } from '../../db/connection.ts'
import { insertScreentimeCategory } from '../../db/index.ts'
import { getTestUser, startTestDb, stopTestDb } from '../../test/db-test-helper.ts'
import { processActivityWatchEvents } from './sync.ts'

const event = (minute: number, duration: number) => ({
  app: 'editor',
  duration,
  timestamp: new Date(Date.UTC(2026, 0, 1, 12, minute)).toISOString(),
})

describe('ActivityWatch imports', () => {
  beforeAll(startTestDb, 120_000)
  afterAll(stopTestDb)
  beforeEach(async () => {
    await query(getTestUser(), 'TRUNCATE activities, productivity, sync_state, screentime_categories CASCADE')
    await insertScreentimeCategory(getTestUser(), {
      name: ['Work'],
      rule_regex: 'editor',
      rule_type: 'regex',
    })
  })
  const push = (device: string, events: ReturnType<typeof event>[]) =>
    processActivityWatchEvents(getTestUser(), events, device)
  const spans = async () =>
    (
      await query(
        getTestUser(),
        `
    SELECT id FROM activities WHERE source = 'activitywatch' AND deleted_at IS NULL`,
      )
    ).rows

  test('a failed final state write rolls back observations and derived spans', async () => {
    const user = getTestUser()
    await query(
      user,
      "ALTER TABLE sync_state ADD CONSTRAINT reject_aw_test_state CHECK (data_type <> 'productivity:reject')",
    )
    try {
      await expect(push('reject', [event(0, 60)])).rejects.toThrow()
      expect(
        (await query(user, "SELECT * FROM productivity WHERE device_name = 'reject'")).rows,
      ).toHaveLength(0)
      expect(await spans()).toHaveLength(0)
      expect((await query(user, 'SELECT activity_type_name FROM screentime_categories')).rows).toEqual([
        { activity_type_name: null },
      ])
    } finally {
      await query(user, 'ALTER TABLE sync_state DROP CONSTRAINT reject_aw_test_state')
    }
    expect(await push('reject', [event(0, 60)])).toEqual({
      device_name: 'reject',
      records_stored: 1,
      status: 'success',
    })
    expect(await spans()).toHaveLength(1)
  })

  test('keeps the longest of the events that share a start and an app', async () => {
    expect((await push('desktop', [event(1, 30), event(1, 60), event(1, 40)])).records_stored).toBe(1)
    expect(
      (await query(getTestUser(), "SELECT duration_sec FROM productivity WHERE device_name = 'desktop'"))
        .rows,
    ).toEqual([{ duration_sec: 60 }])
  })

  test('acknowledges an import with a 100-character device name', async () => {
    const device = 'd'.repeat(100)
    expect((await push(device, [event(0, 60)])).records_stored).toBe(1)
    expect(
      (await query(getTestUser(), "SELECT data_type FROM sync_state WHERE provider = 'activitywatch'")).rows,
    ).toEqual([{ data_type: `productivity:${device}` }])
  })
})
