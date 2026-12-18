import { afterAll, beforeAll, beforeEach, describe, expect, test } from 'vitest'

import { cleanTestDb, getTestUser, startTestDb, stopTestDb } from '../test/db-test-helper.ts'
import {
  backfillSuperseded,
  getActivityById,
  insertActivities,
  insertActivity,
  materializeSuperseded,
  rematerializeDayRowsOnce,
  rematerializeSupersededOnce,
} from './activities/index.ts'
import { landCatalogActivityType } from './activity-type-definitions.ts'
import { ensureSchemaMigrationsTable, getDbForUser, query } from './connection.ts'

const CONTAINER_TIMEOUT = 120_000

/** Count non-deleted, non-superseded rows for a given activity_type. */
const countActive = async (user: string, activityType: string): Promise<number> => {
  const result = await query(
    user,
    `SELECT COUNT(*)::int AS n
       FROM activities
      WHERE activity_type = $1
        AND deleted_at IS NULL
        AND superseded_by IS NULL`,
    [activityType],
  )
  return result.rows[0].n as number
}

/** Sum duration in hours for a given activity_type (what chart sum aggregations do). */
const sumHours = async (user: string, activityType: string): Promise<number> => {
  const result = await query(
    user,
    `SELECT COALESCE(
              SUM(EXTRACT(EPOCH FROM (COALESCE(end_time, start_time + interval '1 hour') - start_time))) / 3600.0,
              0
            ) AS hours
       FROM activities
      WHERE activity_type = $1
        AND deleted_at IS NULL
        AND superseded_by IS NULL`,
    [activityType],
  )
  return Number(result.rows[0].hours)
}

describe('superseded_by materialization', () => {
  beforeAll(async () => {
    await startTestDb()
  }, CONTAINER_TIMEOUT)

  afterAll(async () => {
    await stopTestDb()
  })

  beforeEach(async () => {
    await cleanTestDb()
  })

  test('same-type duplicates from two sources get collapsed to a single active row', async () => {
    const user = getTestUser()

    const garminId = await insertActivity(user, {
      activity_type: 'running',
      source: 'garmin',
      start_time: new Date('2024-01-15T10:00:00Z'),
      end_time: new Date('2024-01-15T10:21:00Z'),
    })
    const ouraId = await insertActivity(user, {
      activity_type: 'running',
      source: 'oura',
      start_time: new Date('2024-01-15T10:00:30Z'),
      end_time: new Date('2024-01-15T10:20:30Z'),
    })

    // Only one row should be active. The winner's end_time covers the union.
    expect(await countActive(user, 'running')).toBe(1)

    // Chart sum should reflect ~21 minutes, not ~41.
    const hours = await sumHours(user, 'running')
    expect(hours).toBeGreaterThan(0.3)
    expect(hours).toBeLessThan(0.4)

    // Source priority: garmin(3) > oura(2), so the Garmin row wins.
    const garmin = await getActivityById(user, garminId)
    const oura = await getActivityById(user, ouraId)
    expect(garmin?.superseded_by).toBeUndefined()
    expect(oura?.superseded_by).toBe(garminId)
  })

  test('strava and garmin duplicates of the same run collapse to one', async () => {
    const user = getTestUser()

    // Strava activities always have an external_id. Both sources will be
    // caught by the cross-source / same-type merge pipeline.
    const garminId = await insertActivity(user, {
      activity_type: 'running',
      source: 'garmin',
      external_id: 'garmin-activity-12345',
      start_time: new Date('2024-01-15T10:00:00Z'),
      end_time: new Date('2024-01-15T10:21:00Z'),
    })
    const stravaId = await insertActivity(user, {
      activity_type: 'running',
      source: 'strava',
      external_id: 'strava-activity-98765',
      start_time: new Date('2024-01-15T10:00:15Z'),
      end_time: new Date('2024-01-15T10:20:45Z'),
    })

    expect(await countActive(user, 'running')).toBe(1)

    // Garmin outranks Strava in the priority table, so Garmin keeps the winner slot.
    const garmin = await getActivityById(user, garminId)
    const strava = await getActivityById(user, stravaId)
    expect(garmin?.superseded_by).toBeUndefined()
    expect(strava?.superseded_by).toBe(garminId)
  })

  test('same-type merge uses earliest start_time as winner', async () => {
    const user = getTestUser()

    // Within a single type, same-type merge picks the earliest as winner and
    // extends the range. Priority only matters for cross-source merge of
    // DIFFERENT types in the same category.
    const earlyId = await insertActivity(user, {
      activity_type: 'meditation',
      source: 'oura',
      start_time: new Date('2024-01-15T07:00:00Z'),
      end_time: new Date('2024-01-15T07:20:00Z'),
    })
    const lateId = await insertActivity(user, {
      activity_type: 'meditation',
      source: 'aurboda',
      start_time: new Date('2024-01-15T07:00:30Z'),
      end_time: new Date('2024-01-15T07:21:00Z'),
    })

    expect(await countActive(user, 'meditation')).toBe(1)
    const early = await getActivityById(user, earlyId)
    const late = await getActivityById(user, lateId)
    expect(early?.superseded_by).toBeUndefined()
    expect(late?.superseded_by).toBe(earlyId)
  })

  test('non-overlapping activities stay independent', async () => {
    const user = getTestUser()

    await insertActivity(user, {
      activity_type: 'running',
      source: 'garmin',
      start_time: new Date('2024-01-15T09:00:00Z'),
      end_time: new Date('2024-01-15T09:30:00Z'),
    })
    await insertActivity(user, {
      activity_type: 'running',
      source: 'garmin',
      start_time: new Date('2024-01-15T18:00:00Z'),
      end_time: new Date('2024-01-15T18:30:00Z'),
    })

    expect(await countActive(user, 'running')).toBe(2)
  })

  test('materializeSuperseded is idempotent', async () => {
    const user = getTestUser()

    await insertActivity(user, {
      activity_type: 'running',
      source: 'garmin',
      start_time: new Date('2024-01-15T10:00:00Z'),
      end_time: new Date('2024-01-15T10:30:00Z'),
    })
    await insertActivity(user, {
      activity_type: 'running',
      source: 'oura',
      start_time: new Date('2024-01-15T10:00:30Z'),
      end_time: new Date('2024-01-15T10:29:30Z'),
    })

    const before = await countActive(user, 'running')
    await materializeSuperseded(user, new Date('2024-01-15T10:15:00Z'))
    await materializeSuperseded(user, new Date('2024-01-15T10:15:00Z'))
    const after = await countActive(user, 'running')

    expect(after).toBe(before)
    expect(after).toBe(1)
  })

  test('ical-sourced activities do not trigger cross-source merging', async () => {
    const user = getTestUser()

    // Two overlapping calendar events from different integrations should
    // NOT be deduped — calendar events are never physical sessions.
    const a = await insertActivity(user, {
      activity_type: 'calendar_event',
      source: 'calendar',
      external_id: 'cal-1',
      start_time: new Date('2024-01-15T10:00:00Z'),
      end_time: new Date('2024-01-15T11:00:00Z'),
    })
    const b = await insertActivity(user, {
      activity_type: 'calendar_event',
      source: 'calendar',
      external_id: 'cal-2',
      start_time: new Date('2024-01-15T10:30:00Z'),
      end_time: new Date('2024-01-15T11:30:00Z'),
    })

    const ra = await getActivityById(user, a)
    const rb = await getActivityById(user, b)
    expect(ra?.superseded_by).toBeUndefined()
    expect(rb?.superseded_by).toBeUndefined()
  })

  test('backfillSuperseded marks historical duplicates after the column is introduced', async () => {
    const user = getTestUser()

    // Simulate pre-existing data by inserting raw rows without going through
    // the insert path that triggers materialization.
    await query(
      user,
      `INSERT INTO activities (source, activity_type, start_time, end_time)
       VALUES ('garmin', 'running', $1, $2), ('oura', 'running', $3, $4)`,
      [
        new Date('2024-01-10T10:00:00Z'),
        new Date('2024-01-10T10:30:00Z'),
        new Date('2024-01-10T10:00:30Z'),
        new Date('2024-01-10T10:29:30Z'),
      ],
    )

    // Before backfill: no row is marked superseded, chart would double-count.
    expect(await countActive(user, 'running')).toBe(2)

    const { days } = await backfillSuperseded(user)
    expect(days).toBeGreaterThan(0)

    // After backfill: duplicates are marked.
    expect(await countActive(user, 'running')).toBe(1)
  })

  test('rematerializeSupersededOnce clears a stale mark on touching whole-session rows, once (#1491)', async () => {
    const user = getTestUser()
    await ensureSchemaMigrationsTable(await getDbForUser(user))
    await query(user, `DELETE FROM schema_migrations WHERE name = 'rematerialize_superseded_v1'`)
    const inserted = await query(
      user,
      `INSERT INTO activities (source, activity_type, start_time, end_time)
       VALUES ('aurboda', 'yoga', '2026-11-06T21:00:00Z', '2026-11-06T21:30:00Z'),
              ('aurboda', 'yoga', '2026-11-06T21:30:00Z', '2026-11-06T22:00:00Z')
       RETURNING id`,
    )
    const [first, second] = inserted.rows.map((r) => r.id as string)
    const markStale = () =>
      query(user, `UPDATE activities SET superseded_by = $1 WHERE id = $2`, [first, second])
    const marks = async () =>
      (
        await query(
          user,
          `SELECT superseded_by FROM activities WHERE id = ANY($1::uuid[]) ORDER BY start_time`,
          [[first, second]],
        )
      ).rows.map((r) => r.superseded_by as string | null)
    await markStale()

    expect(await rematerializeSupersededOnce(user)).toEqual({ days: 1, skipped: false })
    expect(await marks()).toEqual([null, null])
    const marker = await query(
      user,
      `SELECT 1 FROM schema_migrations WHERE name = 'rematerialize_superseded_v1'`,
    )
    expect(marker.rowCount).toBe(1)

    await markStale()
    expect(await rematerializeSupersededOnce(user)).toEqual({ days: 0, skipped: true })
    expect(await marks()).toEqual([null, first])
  })

  test('insertActivities (batch) materializes all affected days', async () => {
    const user = getTestUser()

    await insertActivities(user, [
      {
        activity_type: 'running',
        source: 'garmin',
        start_time: new Date('2024-01-10T10:00:00Z'),
        end_time: new Date('2024-01-10T10:30:00Z'),
      },
      {
        activity_type: 'running',
        source: 'oura',
        start_time: new Date('2024-01-10T10:00:30Z'),
        end_time: new Date('2024-01-10T10:29:30Z'),
      },
      {
        activity_type: 'running',
        source: 'garmin',
        start_time: new Date('2024-01-11T10:00:00Z'),
        end_time: new Date('2024-01-11T10:30:00Z'),
      },
    ])

    // Day 10: two sources overlap → 1 active. Day 11: only garmin → 1 active.
    expect(await countActive(user, 'running')).toBe(2)
  })

  describe('rows reaching into a window from before it', () => {
    const DAY_MS = 24 * 60 * 60 * 1000
    /** Local midnight in Europe/Stockholm (UTC+2 in May) of 10 May 2026 + `n` days. */
    const localDay = (n: number): Date => new Date(Date.parse('2026-05-09T22:00:00Z') + n * DAY_MS)

    const garminPeriod = {
      activity_type: 'menstruation',
      end_time: localDay(5),
      external_id: 'garmin-period-2026-05-10',
      source: 'garmin' as const,
      start_time: localDay(0),
    }
    const hcDays = (count: number) =>
      Array.from({ length: count }, (_, i) => ({
        activity_type: 'menstruation',
        data: { flow: 'medium' },
        end_time: localDay(i + 1),
        external_id: `hc-flow-${i + 1}`,
        source: 'health_connect' as const,
        start_time: localDay(i),
      }))
    const hcDayRow = async (user: string, n: number) =>
      (
        await query(
          user,
          `SELECT id, superseded_by FROM activities WHERE source = 'health_connect' AND external_id = $1`,
          [`hc-flow-${n}`],
        )
      ).rows[0] as { id: string; superseded_by: string | null }

    beforeEach(async () => {
      await landCatalogActivityType(getTestUser(), 'menstruation')
    })

    test('a Garmin period and Health Connect day rows count once, Garmin first', async () => {
      const user = getTestUser()
      const garminId = await insertActivity(user, garminPeriod)
      await insertActivities(user, hcDays(5))
      expect(await countActive(user, 'menstruation')).toBe(1)
      expect((await getActivityById(user, garminId!))?.superseded_by).toBeUndefined()
      expect(await sumHours(user, 'menstruation')).toBeCloseTo(5 * 24, 5)
    })

    test('a Garmin period and Health Connect day rows count once, Health Connect first', async () => {
      const user = getTestUser()
      await insertActivities(user, hcDays(5))
      const garminId = await insertActivity(user, garminPeriod)
      expect(await countActive(user, 'menstruation')).toBe(1)
      expect((await getActivityById(user, garminId!))?.superseded_by).toBeUndefined()
      expect(await sumHours(user, 'menstruation')).toBeCloseTo(5 * 24, 5)
    })

    test('an unrelated write on a later day keeps its day row superseded', async () => {
      const user = getTestUser()
      await insertActivity(user, garminPeriod)
      await insertActivities(user, hcDays(5))
      expect((await hcDayRow(user, 3)).superseded_by).not.toBeNull()

      await insertActivity(user, {
        activity_type: 'sleep',
        end_time: new Date('2026-05-12T04:00:00Z'),
        source: 'oura',
        start_time: new Date('2026-05-11T20:00:00Z'),
      })

      expect((await hcDayRow(user, 3)).superseded_by).not.toBeNull()
      expect(await countActive(user, 'menstruation')).toBe(1)
      expect(await sumHours(user, 'menstruation')).toBeCloseTo(5 * 24, 5)
    })

    test('Health Connect day rows after a shorter Garmin period stay live (#2478)', async () => {
      const user = getTestUser()
      const garminId = await insertActivity(user, { ...garminPeriod, end_time: localDay(3) })
      await insertActivities(user, hcDays(7))
      expect((await getActivityById(user, garminId!))?.superseded_by).toBeUndefined()
      for (const n of [1, 2, 3]) expect((await hcDayRow(user, n)).superseded_by).not.toBeNull()
      for (const n of [4, 5, 6, 7]) expect((await hcDayRow(user, n)).superseded_by).toBeNull()
      expect(await sumHours(user, 'menstruation')).toBeCloseTo(7 * 24, 5)
    })

    test('a Garmin period inside a run of Health Connect day rows counts every day once (#2478)', async () => {
      const user = getTestUser()
      const garminId = await insertActivity(user, { ...garminPeriod, start_time: localDay(2) })
      await insertActivities(user, hcDays(7))
      expect((await getActivityById(user, garminId!))?.superseded_by).toBeUndefined()
      for (const n of [1, 2, 6, 7]) expect((await hcDayRow(user, n)).superseded_by).toBeNull()
      for (const n of [3, 4, 5]) expect((await hcDayRow(user, n)).superseded_by).toBe(garminId)
      expect(await sumHours(user, 'menstruation')).toBeCloseTo(7 * 24, 5)
    })

    test('touching Health Connect day rows alone each stay live and count every day', async () => {
      const user = getTestUser()
      await insertActivities(user, hcDays(3))
      expect(await countActive(user, 'menstruation')).toBe(3)
      expect(await sumHours(user, 'menstruation')).toBeCloseTo(3 * 24, 5)
    })

    test('rematerializeDayRowsOnce clears the chained marks of day rows stored before, once (#2422)', async () => {
      const user = getTestUser()
      await insertActivities(user, hcDays(3))
      const [day1, day2, day3] = [await hcDayRow(user, 1), await hcDayRow(user, 2), await hcDayRow(user, 3)]
      const chain = async () => {
        await query(user, `UPDATE activities SET superseded_by = $1 WHERE id = $2`, [day1.id, day2.id])
        await query(user, `UPDATE activities SET superseded_by = $1 WHERE id = $2`, [day2.id, day3.id])
      }
      await chain()
      await ensureSchemaMigrationsTable(await getDbForUser(user))
      await query(user, `DELETE FROM schema_migrations WHERE name = 'rematerialize_day_rows_v2'`)

      expect(await rematerializeDayRowsOnce(user)).toEqual({ days: 2, skipped: false })
      expect(await sumHours(user, 'menstruation')).toBeCloseTo(3 * 24, 5)

      await chain()
      expect(await rematerializeDayRowsOnce(user)).toEqual({ days: 0, skipped: true })
      expect(await countActive(user, 'menstruation')).toBe(1)
    })

    test("a later window never rewrites a context row's own mark", async () => {
      const user = getTestUser()
      await insertActivity(user, garminPeriod)
      await insertActivities(user, hcDays(3))
      const day1 = await hcDayRow(user, 1)
      const day2 = await hcDayRow(user, 2)
      await query(user, `UPDATE activities SET superseded_by = $1 WHERE id = $2`, [day1.id, day2.id])

      // The window [05-11 00:00Z, 05-12 12:00Z] holds day 3 and reads day 2 and the Garmin period as context.
      await materializeSuperseded(user, new Date('2026-05-11T12:00:00Z'))

      expect((await hcDayRow(user, 2)).superseded_by).toBe(day1.id)
      expect((await hcDayRow(user, 3)).superseded_by).not.toBeNull()
    })
  })
})
