import { afterAll, beforeAll, beforeEach, describe, expect, test } from 'vitest'

import { cleanTestDb, getTestUser, startTestDb, stopTestDb } from '../test/db-test-helper.ts'
import { insertActivity } from './activities/index.ts'
import { query } from './connection.ts'
import { rederiveHealthConnectEventsOnce } from './health-connect-history.ts'
import { insertRawRecords } from './raw-records.ts'
import { upsertUserSettings } from './settings.ts'

const CONTAINER_TIMEOUT = 120_000

const rawRecord = (recordType: string, id: string, data: Record<string, unknown>) => ({
  data: { ...data, metadata: { dataOrigin: 'com.cycle.app', id } },
  external_id: id,
  record_type: recordType,
  recorded_at: new Date((data.time ?? data.startTime) as string),
  source: 'health_connect' as const,
})

const activityRows = async (user: string) =>
  (
    await query(
      user,
      `SELECT activity_type, external_id, start_time, end_time, data, deleted_at
         FROM activities ORDER BY activity_type, start_time, external_id`,
    )
  ).rows

const breathingSession = (start: string, mindfulnessSessionType = 2) => ({
  activity_type: 'meditation',
  data: { mindfulnessSessionType },
  end_time: new Date(Date.parse(start) + 10 * 60 * 1000),
  source: 'health_connect' as const,
  start_time: new Date(start),
})

describe('rederiveHealthConnectEventsOnce', () => {
  beforeAll(async () => {
    await startTestDb()
  }, CONTAINER_TIMEOUT)

  afterAll(async () => {
    await stopTestDb()
  })

  beforeEach(async () => {
    await cleanTestDb()
    const user = getTestUser()
    await query(user, `DELETE FROM activity_type_definitions WHERE is_builtin = false`)
    await query(user, `DELETE FROM schema_migrations WHERE name = 'health_connect_events_v1'`)
    await upsertUserSettings(user, { device_timezone: 'Europe/Stockholm' })
  })

  test('builds the activities of stored records, once', async () => {
    const user = getTestUser()
    await insertRawRecords(user, [
      rawRecord('MenstruationFlowRecord', 'flow-1', { flow: 3, time: '2026-05-10T06:00:00Z' }),
      rawRecord('MenstruationPeriodRecord', 'period-1', {
        endTime: '2026-05-13T22:00:00Z',
        startTime: '2026-05-09T22:00:00Z',
      }),
      rawRecord('SexualActivityRecord', 'sex-1', { protectionUsed: 1, time: '2026-05-10T20:15:00Z' }),
      rawRecord('StepsRecord', 'steps-1', {
        count: 10,
        endTime: '2026-05-10T07:00:00Z',
        startTime: '2026-05-10T06:00:00Z',
      }),
    ])

    expect(await rederiveHealthConnectEventsOnce(user)).toEqual({
      created: 3,
      duplicates: 0,
      retyped: 0,
      skipped: false,
    })

    expect(await activityRows(user)).toEqual([
      expect.objectContaining({
        activity_type: 'menstruation',
        data: { flow: 'heavy' },
        end_time: new Date('2026-05-10T22:00:00Z'),
        external_id: 'flow-1',
        start_time: new Date('2026-05-09T22:00:00Z'),
      }),
      expect.objectContaining({
        activity_type: 'menstruation',
        data: {},
        end_time: new Date('2026-05-13T22:00:00Z'),
        external_id: 'period-1',
        start_time: new Date('2026-05-09T22:00:00Z'),
      }),
      expect.objectContaining({
        activity_type: 'sexual_activity',
        data: { protection_used: true },
        end_time: null,
        external_id: 'sex-1',
      }),
    ])
    const marker = await query(
      user,
      `SELECT 1 FROM schema_migrations WHERE name = 'health_connect_events_v1'`,
    )
    expect(marker.rowCount).toBe(1)

    expect(await rederiveHealthConnectEventsOnce(user)).toEqual({
      created: 0,
      duplicates: 0,
      retyped: 0,
      skipped: true,
    })
  })

  test('pages through more records than fit in one page', async () => {
    const user = getTestUser()
    const start = Date.parse('2024-01-01T12:00:00Z')
    await insertRawRecords(
      user,
      Array.from({ length: 501 }, (_, i) =>
        rawRecord('SexualActivityRecord', `sex-${i}`, {
          time: new Date(start + i * 3_600_000).toISOString(),
        }),
      ),
    )

    expect((await rederiveHealthConnectEventsOnce(user)).created).toBe(501)
    const count = await query(user, `SELECT COUNT(*)::int AS n FROM activities`)
    expect(count.rows[0].n).toBe(501)
  })

  test('leaves a row the user deleted before the run deleted', async () => {
    const user = getTestUser()
    await insertRawRecords(user, [
      rawRecord('MenstruationFlowRecord', 'flow-1', { flow: 1, time: '2026-05-10T06:00:00Z' }),
    ])
    await rederiveHealthConnectEventsOnce(user)
    await query(user, `UPDATE activities SET deleted_at = NOW() WHERE external_id = 'flow-1'`)
    await query(user, `DELETE FROM schema_migrations WHERE name = 'health_connect_events_v1'`)

    await rederiveHealthConnectEventsOnce(user)

    const rows = await activityRows(user)
    expect(rows).toHaveLength(1)
    expect(rows[0].deleted_at).not.toBeNull()
  })

  test('retypes stored breathing sessions and leaves meditation alone', async () => {
    const user = getTestUser()
    await insertActivity(user, breathingSession('2026-05-10T07:00:00Z'))
    await insertActivity(user, breathingSession('2026-05-11T07:00:00Z', 1))

    expect(await rederiveHealthConnectEventsOnce(user)).toMatchObject({ retyped: 1, skipped: false })

    expect((await activityRows(user)).map((r) => [r.activity_type, r.data.mindfulnessSessionType])).toEqual([
      ['guided_breathing', 2],
      ['meditation', 1],
    ])
  })

  test('retypes a soft-deleted breathing session, which stays deleted', async () => {
    const user = getTestUser()
    await insertActivity(user, breathingSession('2026-05-10T07:00:00Z'))
    await query(user, `UPDATE activities SET deleted_at = NOW()`)

    expect(await rederiveHealthConnectEventsOnce(user)).toMatchObject({ retyped: 1 })

    const rows = await activityRows(user)
    expect(rows).toHaveLength(1)
    expect(rows[0].activity_type).toBe('guided_breathing')
    expect(rows[0].deleted_at).not.toBeNull()
  })

  test('soft-deletes a meditation copy of a session already stored as guided_breathing', async () => {
    const user = getTestUser()
    await insertActivity(user, breathingSession('2026-05-10T07:00:00Z'))
    await insertActivity(user, {
      ...breathingSession('2026-05-10T07:00:00Z'),
      activity_type: 'guided_breathing',
    })

    expect(await rederiveHealthConnectEventsOnce(user)).toMatchObject({ duplicates: 1, retyped: 0 })

    const rows = await activityRows(user)
    expect(rows.map((r) => [r.activity_type, r.deleted_at === null])).toEqual([
      ['guided_breathing', true],
      ['meditation', false],
    ])
  })

  test('writes no marker when the run fails, so the next start retries', async () => {
    const user = getTestUser()
    await insertRawRecords(user, [
      rawRecord('SexualActivityRecord', 'sex-1', { time: '2026-05-10T20:15:00Z' }),
    ])
    // An id longer than activities.external_id's 255 characters fails the insert.
    await query(
      user,
      `UPDATE raw_records SET data = jsonb_set(data, '{metadata,id}', to_jsonb(repeat('x', 300)))`,
    )

    await expect(rederiveHealthConnectEventsOnce(user)).rejects.toThrow()

    const marker = await query(
      user,
      `SELECT 1 FROM schema_migrations WHERE name = 'health_connect_events_v1'`,
    )
    expect(marker.rowCount).toBe(0)
  })
})
