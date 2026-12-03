import { afterAll, beforeAll, beforeEach, describe, expect, test } from 'vitest'

import { query } from '../../db/connection.ts'
import {
  deleteActivity,
  getScreentimeCategories,
  insertOverride,
  insertScreentimeCategory,
  updateScreentimeCategory,
} from '../../db/index.ts'
import { recategorizeAll } from '../../services/screentime-categories.ts'
import { getTestUser, startTestDb, stopTestDb } from '../../test/db-test-helper.ts'
import { processActivityWatchEvents } from './sync.ts'

const event = (minute: number, duration: number, title = 'code') => ({
  app: 'editor',
  duration,
  timestamp: new Date(Date.UTC(2026, 0, 1, 12, minute)).toISOString(),
  title,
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
    SELECT id, external_id, start_time, end_time, data->>'device_name' AS device FROM activities
      WHERE source = 'activitywatch' AND deleted_at IS NULL ORDER BY device, start_time`,
      )
    ).rows

  test('folds duplicate heartbeats, joins batches in either order, and isolates simultaneous devices', async () => {
    await push('desktop', [event(1, 30), event(1, 60), event(1, 40)])
    const [original] = await spans()
    await Promise.all([push('desktop', [event(0, 60)]), push('mobile', [event(0, 60)])])
    expect((await push('desktop', [event(1, 40, 'older snapshot')])).records_stored).toBe(0)
    const rows = await spans()
    expect(rows).toHaveLength(2)
    expect(rows[0]).toMatchObject({
      id: original.id,
      device: 'desktop',
      start_time: new Date(event(0, 0).timestamp),
      end_time: new Date(event(2, 0).timestamp),
    })
    expect(rows[1].external_id).not.toEqual(rows[0].external_id)
    expect(
      (
        await query(
          getTestUser(),
          'SELECT duration_sec, title FROM productivity WHERE device_name = $1 AND start_time = $2',
          ['desktop', event(1, 0).timestamp],
        )
      ).rows,
    ).toEqual([{ duration_sec: 60, title: 'code' }])
  })

  test('never revives a deleted raw observation or a deleted span, and preserves an override target', async () => {
    const user = getTestUser()
    await push('phone', [event(0, 60), event(30, 60), event(60, 60)])
    const [deleted, edited] = await spans()
    await deleteActivity(user, deleted.id)
    const override = await insertOverride(user, [edited.id], {
      activity_type: 'walking',
      start_time: edited.start_time,
      end_time: edited.end_time,
    })
    await query(user, 'UPDATE productivity SET deleted_at = now() WHERE start_time = $1', [
      event(60, 60).timestamp,
    ])
    await push('phone', [event(-1, 60), event(0, 60), event(30, 60), event(60, 120)])
    expect((await spans()).map((row) => row.start_time)).toEqual([
      new Date(event(-1, 60).timestamp),
      edited.start_time,
    ])
    expect(
      (
        await query(user, 'SELECT override_id FROM activity_override_targets WHERE target_id = $1', [
          edited.id,
        ])
      ).rows,
    ).toEqual([{ override_id: override?.id }])
    expect(
      (
        await query(user, 'SELECT duration_sec, deleted_at FROM productivity WHERE start_time = $1', [
          event(60, 60).timestamp,
        ])
      ).rows[0],
    ).toMatchObject({ duration_sec: 60, deleted_at: expect.any(Date) })
  })

  test.each([false, true])(
    'keeps a deleted span after its category is renamed (legacy: %s)',
    async (legacy) => {
      const user = getTestUser()
      await push('phone', [event(0, 60)])
      const [deleted] = await spans()
      const [category] = await getScreentimeCategories(user)
      if (legacy) {
        await query(user, "UPDATE activities SET data = data - 'category_id' WHERE id = $1", [deleted.id])
      }
      await deleteActivity(user, deleted.id)
      await updateScreentimeCategory(user, category.id, { name: ['Office'] })

      await recategorizeAll(user)
      expect(await spans()).toEqual([])
      expect(
        (
          await query(
            user,
            "SELECT deleted_at, data->>'category_path' AS category_path FROM activities WHERE id = $1",
            [deleted.id],
          )
        ).rows,
      ).toEqual([{ category_path: 'Work', deleted_at: expect.any(Date) }])
      expect((await push('phone', [event(0, 120)])).records_stored).toBe(1)
      expect(await spans()).toEqual([
        expect.objectContaining({
          end_time: new Date(event(2, 0).timestamp),
          start_time: new Date(event(1, 0).timestamp),
        }),
      ])
    },
  )

  test('acknowledges an unchanged replay without issuing span writes', async () => {
    const user = getTestUser()
    const batch = [event(0, 60)]
    await push('phone', batch)
    const before = await spans()
    await query(
      user,
      `CREATE FUNCTION reject_span_writes() RETURNS trigger LANGUAGE plpgsql AS $$
       BEGIN RAISE EXCEPTION 'An unchanged replay attempted a span write'; END;
       $$;
       CREATE TRIGGER reject_span_writes BEFORE INSERT OR UPDATE ON activities
       FOR EACH STATEMENT EXECUTE FUNCTION reject_span_writes()`,
    )
    try {
      expect(await push('phone', batch)).toEqual({
        device_name: 'phone',
        records_stored: 0,
        status: 'success',
      })
      expect(await spans()).toEqual(before)
    } finally {
      await query(user, 'DROP TRIGGER reject_span_writes ON activities; DROP FUNCTION reject_span_writes()')
    }
  })

  test('migrates a legacy span when the replay stores no raw rows', async () => {
    const user = getTestUser()
    const batch = [event(0, 60)]
    await push('phone', batch)
    const before = await spans()
    await query(user, "UPDATE activities SET data = data - 'device_name' WHERE id = $1", [before[0].id])

    expect((await push('phone', batch)).records_stored).toBe(0)
    expect(await spans()).toEqual(before)
  })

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
