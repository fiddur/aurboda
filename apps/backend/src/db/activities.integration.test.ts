import { randomUUID } from 'node:crypto'
import { afterAll, beforeAll, beforeEach, describe, expect, test } from 'vitest'

import type { Activity } from './types.ts'

import { cleanTestDb, getTestDbClient, getTestUser, startTestDb, stopTestDb } from '../test/db-test-helper.ts'
import {
  adoptLegacyActivity,
  deleteActivity,
  deleteGarminActivityWithWrongType,
  fetchCategoryMap,
  findActivityByExternalId,
  findActivityByGarminActivityId,
  findActivityRowsByExternalIds,
  findActivityStatesByExternalIds,
  findActivityTrackStatesByExternalIds,
  findAdjacentActivity,
  findDeletedActivityByExternalId,
  findEquivalentActivity,
  findEquivalentsInSource,
  findLiveActivitiesNear,
  findLiveActivityNear,
  findSameInstantManualActivities,
  getActivities,
  getActivityFieldValues,
  getActivityById,
  getActivitiesNeedingDetail,
  getDaysSinceActivity,
  getAllActivityTypeNames,
  getEarliestActivityStart,
  getGarminActivitiesNeedingSets,
  getEffectiveActivitiesInRange,
  getLiveCalendarEvents,
  getNonSleepActivitiesMerged,
  getOverlappingActivities,
  getOverrideForActivity,
  getRunningActivities,
  getSleepSessions,
  insertActivities,
  insertActivity,
  insertOverride,
  markActivityDetailSynced,
  mergeActivityData,
  restoreActivity,
  restoreCalendarEventsBackInFeed,
  restoreEmptyImportTombstone,
  restoreSetlessTombstone,
  setGarminActivityFitSets,
  setGarminActivitySets,
  softDeleteActivitiesByExternalIds,
  softDeleteActivitiesCoveredBy,
  softDeleteActivityByExternalId,
  softDeleteCalendarEventsRemovedFromFeed,
  softDeleteSourceActivitiesAt,
  softDeleteSourceSleepsInSpan,
  updateActivity,
  upsertActivity,
} from './activities/index.ts'
import { insertRawRecords } from './raw-records.ts'
import { insertTimeSeries } from './time-series.ts'
import { upsertActivityTrack } from './tracks.ts'

// Increase timeout for container startup
const CONTAINER_TIMEOUT = 120_000

describe('Activities Integration Tests', () => {
  beforeAll(async () => {
    await startTestDb()
  }, CONTAINER_TIMEOUT)

  afterAll(async () => {
    await stopTestDb()
  })

  beforeEach(async () => {
    await cleanTestDb()
  })

  describe('insertActivity', () => {
    test('inserts activity with all fields', async () => {
      const user = getTestUser()

      await insertActivity(user, {
        activity_type: 'exercise',
        data: { calories: 300 },
        end_time: new Date('2024-01-15T11:00:00Z'),
        source: 'health_connect',
        start_time: new Date('2024-01-15T10:00:00Z'),
        title: 'Running',
      })

      const activities = await getActivities(
        user,
        'exercise',
        new Date('2024-01-15T00:00:00Z'),
        new Date('2024-01-15T23:59:59Z'),
      )

      expect(activities).toHaveLength(1)
      expect(activities[0].activity_type).toBe('exercise')
      expect(activities[0].title).toBe('Running')
      expect(activities[0].data).toEqual({ calories: 300 })
    })

    test('upserts on conflict (same source + type + start_time)', async () => {
      const user = getTestUser()

      await insertActivity(user, {
        activity_type: 'sleep',
        source: 'oura',
        start_time: new Date('2024-01-15T23:00:00Z'),
        title: 'Sleep v1',
      })

      await insertActivity(user, {
        activity_type: 'sleep',
        end_time: new Date('2024-01-16T07:00:00Z'),
        source: 'oura',
        start_time: new Date('2024-01-15T23:00:00Z'),
        title: 'Sleep v2',
      })

      const activities = await getActivities(
        user,
        'sleep',
        new Date('2024-01-15T00:00:00Z'),
        new Date('2024-01-15T23:59:59Z'),
      )

      expect(activities).toHaveLength(1)
      expect(activities[0].title).toBe('Sleep v2')
      expect(activities[0].end_time).toEqual(new Date('2024-01-16T07:00:00Z'))
    })

    test('merges data on upsert, preserving existing keys like detail_synced', async () => {
      const user = getTestUser()

      // First insert: Garmin activity with some data
      const activityId = await insertActivity(user, {
        activity_type: 'exercise',
        data: { garmin_activity_id: 123, calories: 200 },
        source: 'garmin',
        start_time: new Date('2024-01-15T10:00:00Z'),
        title: 'Run',
      })

      // Mark detail as synced (simulates what happens after fetching per-second metrics)
      await markActivityDetailSynced(user, activityId)

      // Re-sync: upsert same activity with updated data (without detail_synced)
      await insertActivity(user, {
        activity_type: 'exercise',
        data: { garmin_activity_id: 123, calories: 250 },
        source: 'garmin',
        start_time: new Date('2024-01-15T10:00:00Z'),
        title: 'Run',
      })

      const activities = await getActivities(
        user,
        'exercise',
        new Date('2024-01-15T00:00:00Z'),
        new Date('2024-01-15T23:59:59Z'),
      )

      expect(activities).toHaveLength(1)
      expect(activities[0].data).toEqual({
        calories: 250,
        detail_synced: true,
        garmin_activity_id: 123,
      })

      // Should NOT need detail re-sync
      const needingDetail = await getActivitiesNeedingDetail(user)
      expect(needingDetail).toHaveLength(0)
    })
  })

  describe('upsertActivity', () => {
    const rowVersion = async (id: string): Promise<string> =>
      (await getTestDbClient().query(`SELECT xmin::text AS v FROM activities WHERE id = $1`, [id])).rows[0]
        .v as string

    const byTime: Activity = {
      activity_type: 'meditation',
      data: { rule_id: 'rule-a', rule_name: 'TV' },
      end_time: new Date('2024-01-15T21:00:00Z'),
      source: 'deduction-rule',
      start_time: new Date('2024-01-15T20:00:00Z'),
      title: 'TV',
    }

    const byExternalId: Activity = {
      activity_type: 'exercise',
      data: { calories: 200 },
      end_time: new Date('2024-01-15T11:00:00Z'),
      external_id: 'garmin-1',
      source: 'garmin',
      start_time: new Date('2024-01-15T10:00:00Z'),
      title: 'Run',
    }

    test.each([
      ['type + start_time', byTime],
      ['external_id', byExternalId],
    ])('by %s: a first upsert inserts and reports a change', async (_, activity) => {
      expect(await upsertActivity(getTestUser(), activity)).toEqual({ changed: true, id: expect.any(String) })
    })

    test.each([
      ['type + start_time', byTime],
      ['external_id', byExternalId],
    ])('by %s: an identical re-upsert reports no change and leaves the row alone', async (_, activity) => {
      const user = getTestUser()
      const id = await insertActivity(user, activity)
      const version = await rowVersion(id)

      expect(await upsertActivity(user, { ...activity, id: randomUUID() })).toEqual({ changed: false, id })
      expect(await rowVersion(id)).toBe(version)
    })

    test.each<[string, Partial<Activity>]>([
      ['end_time', { end_time: new Date('2024-01-15T21:30:00Z') }],
      ['title', { title: 'Television' }],
      ['data', { data: { rule_id: 'rule-a', rule_name: 'TV', channel: 'svt' } }],
    ])('a changed %s reports a change', async (_, change) => {
      const user = getTestUser()
      const id = await insertActivity(user, byTime)

      expect(await upsertActivity(user, { ...byTime, ...change })).toEqual({ changed: true, id })
      expect((await getActivityById(user, id))?.title).toBe(change.title ?? 'TV')
    })

    test('a data subset already present is no change, since data merges', async () => {
      const user = getTestUser()
      const id = await insertActivity(user, { ...byTime, data: { ...byTime.data, extra: 1 } })

      expect(await upsertActivity(user, byTime)).toEqual({ changed: false, id })
    })

    test('a moved external_id activity reports a change', async () => {
      const user = getTestUser()
      const id = await insertActivity(user, byExternalId)
      const moved = { ...byExternalId, start_time: new Date('2024-01-15T10:05:00Z') }

      expect(await upsertActivity(user, moved)).toEqual({ changed: true, id })
    })

    test.each([
      ['type + start_time', byTime],
      ['external_id', byExternalId],
    ])('by %s: a soft-deleted conflicting row stays deleted and yields no id', async (_, activity) => {
      const user = getTestUser()
      const id = await insertActivity(user, activity)
      await deleteActivity(user, id)

      expect(await upsertActivity(user, { ...activity, title: 'Changed' })).toEqual({
        changed: false,
        id: undefined,
      })
      expect(await insertActivity(user, activity)).toBeUndefined()
      expect(await getActivityById(user, id)).toBeNull()
    })
  })

  describe('findSameInstantManualActivities', () => {
    const start = new Date('2024-02-01T08:00:00Z')
    const point = (data: Record<string, unknown>, extra: Partial<Activity> = {}): Activity => ({
      activity_type: 'meditation',
      data,
      source: 'aurboda',
      start_time: start,
      ...extra,
    })

    test('lists the plain row first, then the live manual: rows at the same key', async () => {
      const user = getTestUser()
      const plain = await insertActivity(user, point({ substance: 'zinc' }))
      const manual = await insertActivity(user, point({ substance: 'iron' }, { external_id: 'manual:a' }))
      const gone = await insertActivity(user, point({ substance: 'iodine' }, { external_id: 'manual:b' }))
      await deleteActivity(user, gone)
      await insertActivity(user, point({ substance: 'magnesium' }, { external_id: 'check_in:x' }))
      await insertActivity(user, point({ substance: 'zinc' }, { source: 'check_in' }))
      await insertActivity(user, point({ substance: 'zinc' }, { activity_type: 'exercise' }))
      await insertActivity(
        user,
        point({ substance: 'zinc' }, { start_time: new Date('2024-02-01T08:01:00Z') }),
      )

      const rows = await findSameInstantManualActivities(user, point({}))
      expect(rows.map((r) => r.id)).toEqual([plain, manual])
      expect(rows[1]).toMatchObject({ data: { substance: 'iron' }, external_id: 'manual:a' })
    })

    test('answers none when nothing is logged at the instant', async () => {
      expect(await findSameInstantManualActivities(getTestUser(), point({}))).toEqual([])
    })
  })

  describe('insertActivities batch dedupe', () => {
    test('dedupes duplicate (source, external_id) within a single batch (last write wins)', async () => {
      const user = getTestUser()

      await insertActivities(user, [
        {
          activity_type: 'exercise',
          data: { calories: 100 },
          end_time: new Date('2026-05-05T10:30:00Z'),
          external_id: 'hc-dup-1',
          source: 'health_connect',
          start_time: new Date('2026-05-05T10:00:00Z'),
          title: 'First',
        },
        {
          activity_type: 'exercise',
          data: { calories: 200 },
          end_time: new Date('2026-05-05T10:45:00Z'),
          external_id: 'hc-dup-1',
          source: 'health_connect',
          start_time: new Date('2026-05-05T10:00:00Z'),
          title: 'Second',
        },
      ])

      const activities = await getActivities(
        user,
        'exercise',
        new Date('2026-05-05T00:00:00Z'),
        new Date('2026-05-05T23:59:59Z'),
      )
      expect(activities).toHaveLength(1)
      expect(activities[0].title).toBe('Second')
      expect(activities[0].data).toEqual({ calories: 200 })
    })

    test('dedupes duplicate (source, type, start_time) without external_id', async () => {
      const user = getTestUser()

      await insertActivities(user, [
        {
          activity_type: 'sleep',
          end_time: new Date('2026-05-06T07:00:00Z'),
          source: 'health_connect',
          start_time: new Date('2026-05-05T23:00:00Z'),
          title: 'A',
        },
        {
          activity_type: 'sleep',
          end_time: new Date('2026-05-06T07:30:00Z'),
          source: 'health_connect',
          start_time: new Date('2026-05-05T23:00:00Z'),
          title: 'B',
        },
      ])

      const activities = await getActivities(
        user,
        'sleep',
        new Date('2026-05-05T00:00:00Z'),
        new Date('2026-05-06T23:59:59Z'),
      )
      expect(activities).toHaveLength(1)
      expect(activities[0].title).toBe('B')
      expect(activities[0].end_time).toEqual(new Date('2026-05-06T07:30:00Z'))
    })
  })

  describe('insertActivities unchanged-row guard', () => {
    const rowVersions = async (): Promise<Record<string, string>> =>
      Object.fromEntries(
        (await getTestDbClient().query(`SELECT id, xmin::text AS v FROM activities`)).rows.map((r) => [
          r.id as string,
          r.v as string,
        ]),
      )

    const byExternalId: Activity = {
      activity_type: 'exercise',
      data: { calories: 200 },
      end_time: new Date('2024-01-15T11:00:00Z'),
      external_id: 'hc-guard-1',
      source: 'health_connect',
      start_time: new Date('2024-01-15T10:00:00Z'),
      title: 'Run',
    }

    const byTime: Activity = {
      activity_type: 'sleep',
      end_time: new Date('2024-01-16T07:00:00Z'),
      source: 'health_connect',
      start_time: new Date('2024-01-15T23:00:00Z'),
      title: 'Night',
    }

    const sortById = <T extends { id: string }>(rows: T[]): T[] =>
      [...rows].sort((a, b) => a.id.localeCompare(b.id))

    test('re-inserting an identical batch rewrites no row and still returns every key', async () => {
      const user = getTestUser()
      const first = await insertActivities(user, [byExternalId, byTime])
      const versions = await rowVersions()

      const second = await insertActivities(user, [byExternalId, byTime])

      expect(await rowVersions()).toEqual(versions)
      expect(sortById(second)).toEqual(sortById(first))
      expect(second).toHaveLength(2)
    })

    test('a changed row in the batch is still updated while the identical one is left alone', async () => {
      const user = getTestUser()
      const first = await insertActivities(user, [byExternalId, byTime])
      const versions = await rowVersions()
      const sleepId = first.find((k) => k.activity_type === 'sleep')!.id
      const runId = first.find((k) => k.activity_type === 'exercise')!.id

      const second = await insertActivities(user, [{ ...byExternalId, title: 'Long run' }, byTime])

      const after = await rowVersions()
      expect(after[sleepId]).toBe(versions[sleepId])
      expect(after[runId]).not.toBe(versions[runId])
      expect((await getActivityById(user, runId))?.title).toBe('Long run')
      expect(second.map((k) => k.id).sort()).toEqual([runId, sleepId].sort())
    })

    test('a soft-deleted conflicting row stays deleted and returns no key', async () => {
      const user = getTestUser()
      const [{ id }] = await insertActivities(user, [byTime])
      await deleteActivity(user, id)

      expect(await insertActivities(user, [byTime])).toEqual([])
      expect(await getActivityById(user, id)).toBeNull()
    })
  })

  describe('getSleepSessions', () => {
    test('returns overnight sleep session on wake-up day', async () => {
      const user = getTestUser()

      // Sleep starting at 23:00 on Jan 14, ending at 07:00 on Jan 15
      await insertActivity(user, {
        activity_type: 'sleep',
        data: { score: 85 },
        end_time: new Date('2024-01-15T07:00:00Z'),
        source: 'oura',
        start_time: new Date('2024-01-14T23:00:00Z'),
      })

      // Query for Jan 15's sleep - should find the overnight session
      const sessions = await getSleepSessions(
        user,
        new Date('2024-01-15T00:00:00Z'),
        new Date('2024-01-15T23:59:59Z'),
      )

      expect(sessions).toHaveLength(1)
      expect(sessions[0].start_time).toEqual(new Date('2024-01-14T23:00:00Z'))
      expect(sessions[0].end_time).toEqual(new Date('2024-01-15T07:00:00Z'))
    })

    test('returns sleep session that starts and ends on same day', async () => {
      const user = getTestUser()

      // A nap on Jan 15
      await insertActivity(user, {
        activity_type: 'sleep',
        end_time: new Date('2024-01-15T15:30:00Z'),
        source: 'health_connect',
        start_time: new Date('2024-01-15T14:00:00Z'),
      })

      const sessions = await getSleepSessions(
        user,
        new Date('2024-01-15T00:00:00Z'),
        new Date('2024-01-15T23:59:59Z'),
      )

      expect(sessions).toHaveLength(1)
      expect(sessions[0].start_time).toEqual(new Date('2024-01-15T14:00:00Z'))
    })

    test('returns ongoing sleep session with no end_time', async () => {
      const user = getTestUser()

      // Sleep that started but hasn't ended yet
      await insertActivity(user, {
        activity_type: 'sleep',
        source: 'oura',
        start_time: new Date('2024-01-14T23:00:00Z'),
      })

      const sessions = await getSleepSessions(
        user,
        new Date('2024-01-15T00:00:00Z'),
        new Date('2024-01-15T23:59:59Z'),
      )

      expect(sessions).toHaveLength(1)
      expect(sessions[0].end_time).toBeUndefined()
    })

    test('excludes sleep that ended before query range', async () => {
      const user = getTestUser()

      // Sleep that ended before query range
      await insertActivity(user, {
        activity_type: 'sleep',
        end_time: new Date('2024-01-14T07:00:00Z'),
        source: 'oura',
        start_time: new Date('2024-01-13T23:00:00Z'),
      })

      const sessions = await getSleepSessions(
        user,
        new Date('2024-01-15T00:00:00Z'),
        new Date('2024-01-15T23:59:59Z'),
      )

      expect(sessions).toHaveLength(0)
    })

    test('excludes sleep that starts after query range', async () => {
      const user = getTestUser()

      // Sleep that starts after query range
      await insertActivity(user, {
        activity_type: 'sleep',
        end_time: new Date('2024-01-17T07:00:00Z'),
        source: 'oura',
        start_time: new Date('2024-01-16T23:00:00Z'),
      })

      const sessions = await getSleepSessions(
        user,
        new Date('2024-01-15T00:00:00Z'),
        new Date('2024-01-15T23:59:59Z'),
      )

      expect(sessions).toHaveLength(0)
    })

    test('returns empty array when no sleep sessions', async () => {
      const user = getTestUser()

      const sessions = await getSleepSessions(
        user,
        new Date('2024-01-15T00:00:00Z'),
        new Date('2024-01-15T23:59:59Z'),
      )

      expect(sessions).toEqual([])
    })

    test('only returns sleep activities, not other types', async () => {
      const user = getTestUser()

      await insertActivity(user, {
        activity_type: 'exercise',
        end_time: new Date('2024-01-15T11:00:00Z'),
        source: 'health_connect',
        start_time: new Date('2024-01-15T10:00:00Z'),
      })

      await insertActivity(user, {
        activity_type: 'sleep',
        end_time: new Date('2024-01-15T07:00:00Z'),
        source: 'oura',
        start_time: new Date('2024-01-14T23:00:00Z'),
      })

      const sessions = await getSleepSessions(
        user,
        new Date('2024-01-15T00:00:00Z'),
        new Date('2024-01-15T23:59:59Z'),
      )

      expect(sessions).toHaveLength(1)
      expect(sessions[0].activity_type).toBe('sleep')
    })
  })

  describe('findAdjacentActivity', () => {
    const at = (iso: string) => new Date(iso)
    const seed = async (user: string) => {
      const ids = {
        before: randomUUID(),
        deleted: randomUUID(),
        otherType: randomUUID(),
        sameGroup: randomUUID(),
        after: randomUUID(),
        afterNamed: randomUUID(),
      }
      const yoga = (id: string, startIso: string, data?: Record<string, unknown>) =>
        insertActivity(user, {
          activity_type: 'yoga',
          data,
          end_time: new Date(at(startIso).getTime() + 30 * 60_000),
          id,
          source: 'garmin',
          start_time: at(startIso),
        })
      await yoga(ids.before, '2024-01-10T07:00:00Z', { session_name: 'Flow' })
      await yoga(ids.sameGroup, '2024-01-12T07:00:05Z')
      await yoga(ids.after, '2024-01-13T07:00:00Z', { session_name: '' })
      await yoga(ids.afterNamed, '2024-01-14T07:00:00Z', { session_name: 'Flow' })
      await yoga(ids.deleted, '2024-01-11T07:00:00Z', { session_name: 'Flow' })
      await deleteActivity(user, ids.deleted)
      await insertActivity(user, {
        activity_type: 'running',
        id: ids.otherType,
        source: 'garmin',
        start_time: at('2024-01-12T12:00:00Z'),
      })
      return ids
    }

    test('nearest of the same type strictly before / after, skipping excluded and deleted rows', async () => {
      const user = getTestUser()
      const ids = await seed(user)
      const time = at('2024-01-12T07:00:00Z')

      expect((await findAdjacentActivity(user, 'yoga', 'previous', time, []))?.id).toBe(ids.before)
      expect((await findAdjacentActivity(user, 'yoga', 'next', time, []))?.id).toBe(ids.sameGroup)
      expect((await findAdjacentActivity(user, 'yoga', 'next', time, [ids.sameGroup]))?.id).toBe(ids.after)
      expect(await findAdjacentActivity(user, 'yoga', 'previous', at('2024-01-10T07:00:00Z'), [])).toBeNull()
      expect(await findAdjacentActivity(user, 'yoga', 'next', at('2024-01-14T07:00:00Z'), [])).toBeNull()
    })

    test('matches data filters, (none) meaning missing or empty', async () => {
      const user = getTestUser()
      const ids = await seed(user)
      const time = at('2024-01-12T07:00:00Z')
      const flow = [{ field: 'session_name', value: 'Flow' }]
      const none = [{ field: 'session_name', value: null }]

      expect((await findAdjacentActivity(user, 'yoga', 'next', time, [], flow))?.id).toBe(ids.afterNamed)
      expect((await findAdjacentActivity(user, 'yoga', 'previous', time, [], flow))?.id).toBe(ids.before)
      expect((await findAdjacentActivity(user, 'yoga', 'next', time, [ids.sameGroup], none))?.id).toBe(
        ids.after,
      )
    })
  })

  describe('getActivities category filter', () => {
    test('keeps only activities whose run_categories carry the category', async () => {
      const user = getTestUser()
      const run = (id: string, startIso: string, data?: Record<string, unknown>) =>
        insertActivity(user, {
          activity_type: 'running',
          data,
          end_time: new Date(new Date(startIso).getTime() + 30 * 60_000),
          id,
          source: 'garmin',
          start_time: new Date(startIso),
        })
      const easy = randomUUID()
      const both = randomUUID()
      await run(easy, '2024-02-01T07:00:00Z', { run_categories: [{ category: 'low_hr', reasons: ['r'] }] })
      await run(both, '2024-02-02T07:00:00Z', {
        run_categories: [
          { category: 'long', reasons: [] },
          { category: 'low_hr', reasons: ['added by hand'] },
        ],
      })
      await run(randomUUID(), '2024-02-03T07:00:00Z', {
        run_categories: [{ category: 'tempo', reasons: [] }],
      })
      await run(randomUUID(), '2024-02-04T07:00:00Z')

      const range = [new Date('2024-02-01T00:00:00Z'), new Date('2024-02-05T00:00:00Z')] as const
      const filtered = await getActivities(
        user,
        'running',
        ...range,
        undefined,
        undefined,
        undefined,
        undefined,
        'low_hr',
      )
      const all = await getActivities(user, 'running', ...range)

      expect(filtered.map((a) => a.id)).toEqual([easy, both])
      expect(all).toHaveLength(4)
      expect(
        await getActivities(user, 'running', ...range, undefined, undefined, undefined, undefined, 'hard'),
      ).toEqual([])
    })

    test("a synced row is judged by its override's categories, and both rows stay in the merge", async () => {
      const user = getTestUser()
      const start = new Date('2024-03-01T07:00:00Z')
      const end = new Date('2024-03-01T07:30:00Z')
      const synced = await insertActivity(user, {
        activity_type: 'running',
        data: { run_categories: [{ category: 'tempo', reasons: [] }] },
        end_time: end,
        source: 'garmin',
        start_time: start,
      })
      const override = await insertOverride(user, [synced], {
        activity_type: 'running',
        data: { run_categories: [{ category: 'low_hr', reasons: ['added by hand'] }] },
        end_time: end,
        start_time: start,
      })
      const range = [new Date('2024-03-01T00:00:00Z'), new Date('2024-03-02T00:00:00Z')] as const
      const byCategory = (category: string) =>
        getActivities(user, 'running', ...range, undefined, undefined, undefined, undefined, category)

      const found = await byCategory('low_hr')
      expect(found).toHaveLength(1)
      expect(found[0]!.source_ids?.toSorted()).toEqual([override!.id, synced].toSorted())
      expect(await byCategory('tempo')).toEqual([])
    })
  })

  describe('same-type activities that touch (#981, #1488)', () => {
    const day = [new Date('2026-11-06T00:00:00Z'), new Date('2026-11-07T00:00:00Z')] as const
    const session = (
      user: string,
      source: Activity['source'],
      startIso: string,
      endIso: string,
      title: string,
    ) =>
      insertActivity(user, {
        activity_type: 'yoga',
        end_time: new Date(endIso),
        source,
        start_time: new Date(startIso),
        title,
      })

    test('two back-to-back sessions come back as two activities, neither superseded', async () => {
      const user = getTestUser()
      const first = await session(user, 'aurboda', '2026-11-06T21:00:00Z', '2026-11-06T21:30:00Z', 'Yoga A')
      const second = await session(user, 'aurboda', '2026-11-06T21:30:00Z', '2026-11-06T22:00:00Z', 'Yoga B')

      const activities = await getActivities(
        user,
        'yoga',
        ...day,
        undefined,
        undefined,
        await fetchCategoryMap(user),
      )

      expect(activities.map((a) => [a.id, a.title, a.source_ids])).toEqual([
        [first, 'Yoga A', undefined],
        [second, 'Yoga B', undefined],
      ])
      expect((await getActivityById(user, first))?.superseded_by).toBeUndefined()
      expect((await getActivityById(user, second))?.superseded_by).toBeUndefined()
      expect(
        (await getOverlappingActivities(user, (await getActivityById(user, second))!)).map((a) => a.id),
      ).toEqual([second])
    })

    test('touching rows from a fragmenting source still come back as one', async () => {
      const user = getTestUser()
      const first = await session(user, 'health_connect', '2026-11-06T21:00:00Z', '2026-11-06T21:30:00Z', 'A')
      const second = await session(
        user,
        'health_connect',
        '2026-11-06T21:30:00Z',
        '2026-11-06T22:00:00Z',
        'B',
      )

      const activities = await getActivities(user, 'yoga', ...day)

      expect(activities).toHaveLength(1)
      expect(activities[0].source_ids?.toSorted()).toEqual([first, second].toSorted())
      expect(activities[0].end_time).toEqual(new Date('2026-11-06T22:00:00Z'))
    })
  })

  describe('getActivityFieldValues', () => {
    test('distinct trimmed non-blank values over the given types, most recently used first', async () => {
      const user = getTestUser()
      const add = (activityType: string, startIso: string, data: Record<string, unknown>) =>
        insertActivity(user, {
          activity_type: activityType,
          data,
          id: randomUUID(),
          source: 'aurboda',
          start_time: new Date(startIso),
        })
      await add('yoga', '2024-02-01T07:00:00Z', { session_name: 'Flow' })
      await add('yoga', '2024-02-03T07:00:00Z', { session_name: ' Flow ' })
      await add('yoga', '2024-02-02T07:00:00Z', { session_name: 'Yin' })
      await add('yoga', '2024-02-04T07:00:00Z', { session_name: '  ' })
      await add('yoga', '2024-02-05T07:00:00Z', {})
      await add('running', '2024-02-06T07:00:00Z', { session_name: 'Intervals' })
      const deleted = randomUUID()
      await insertActivity(user, {
        activity_type: 'yoga',
        data: { session_name: 'Gone' },
        id: deleted,
        source: 'aurboda',
        start_time: new Date('2024-02-07T07:00:00Z'),
      })
      await deleteActivity(user, deleted)

      expect(await getActivityFieldValues(user, ['yoga'], 'session_name')).toEqual([
        { count: 2, last_used: new Date('2024-02-03T07:00:00Z'), value: 'Flow' },
        { count: 1, last_used: new Date('2024-02-02T07:00:00Z'), value: 'Yin' },
      ])
      expect(
        (await getActivityFieldValues(user, ['yoga', 'running'], 'session_name')).map((v) => v.value),
      ).toEqual(['Intervals', 'Flow', 'Yin'])
      expect(await getActivityFieldValues(user, ['yoga'], 'other')).toEqual([])
    })

    test('an item path lists the values of a key across list items, by session, latest spelling', async () => {
      const user = getTestUser()
      const add = (startIso: string, data: Record<string, unknown>) =>
        insertActivity(user, {
          activity_type: 'strength_training',
          data,
          id: randomUUID(),
          source: 'aurboda',
          start_time: new Date(startIso),
        })
      await add('2024-03-01T17:00:00Z', {
        sets: [
          { exercise: 'bench press', reps: 5, weight: 80 },
          { exercise: 'Bench Press', reps: 5, weight: 80 },
          { exercise: 'Squat', reps: 5, weight: 100 },
        ],
      })
      await add('2024-03-05T17:00:00Z', {
        sets: [{ exercise: ' Bench Press ', reps: 3, weight: 85 }, { exercise: '  ' }, { reps: 8 }, 'junk'],
      })
      await add('2024-03-07T17:00:00Z', { sets: 'not a list' })
      await add('2024-03-08T17:00:00Z', {})

      expect(await getActivityFieldValues(user, ['strength_training'], 'sets.exercise')).toEqual([
        { count: 2, last_used: new Date('2024-03-05T17:00:00Z'), value: 'Bench Press' },
        { count: 1, last_used: new Date('2024-03-01T17:00:00Z'), value: 'Squat' },
      ])
      expect(await getActivityFieldValues(user, ['strength_training'], 'sets.missing')).toEqual([])
    })
  })

  describe('getActivityById', () => {
    test('retrieves activity by ID', async () => {
      const user = getTestUser()
      const activityId = randomUUID()

      await insertActivity(user, {
        activity_type: 'exercise',
        end_time: new Date('2024-01-15T11:00:00Z'),
        id: activityId,
        source: 'aurboda',
        start_time: new Date('2024-01-15T10:00:00Z'),
        title: 'Morning run',
      })

      const activity = await getActivityById(user, activityId)

      expect(activity).not.toBeNull()
      expect(activity?.id).toBe(activityId)
      expect(activity?.activity_type).toBe('exercise')
      expect(activity?.title).toBe('Morning run')
    })

    test('returns null for non-existent activity', async () => {
      const user = getTestUser()
      const nonExistentId = randomUUID()

      const activity = await getActivityById(user, nonExistentId)

      expect(activity).toBeNull()
    })

    test('returns null for an id that is not a uuid, without reaching Postgres (#1536)', async () => {
      expect(await getActivityById(getTestUser(), 'null')).toBeNull()
    })
  })

  describe('getRunningActivities', () => {
    const insertRunning = (user: string, start_time: Date, data: Record<string, unknown>, end_time?: Date) =>
      insertActivity(user, {
        activity_type: 'meditation',
        data,
        end_time,
        id: randomUUID(),
        source: 'aurboda',
        start_time,
      })

    test('returns only the live activities with no end and in_progress true, newest first', async () => {
      const user = getTestUser()
      const old = await insertRunning(user, new Date(Date.now() - 3 * 24 * 60 * 60 * 1000), {
        in_progress: true,
      })
      const recent = await insertRunning(user, new Date(Date.now() - 10 * 60 * 1000), { in_progress: true })
      await insertRunning(
        user,
        new Date(Date.now() - 60 * 60 * 1000),
        { in_progress: false },
        new Date(Date.now() - 30 * 60 * 1000),
      )
      await insertRunning(user, new Date(Date.now() - 20 * 60 * 1000), {})
      const deleted = await insertRunning(user, new Date(Date.now() - 5 * 60 * 1000), { in_progress: true })
      await deleteActivity(user, deleted)

      expect((await getRunningActivities(user)).map((a) => a.id)).toEqual([recent, old])
    })

    test('caps the list at the limit', async () => {
      const user = getTestUser()
      await insertRunning(user, new Date('2026-01-01T10:00:00Z'), { in_progress: true })
      const newest = await insertRunning(user, new Date('2026-01-02T10:00:00Z'), { in_progress: true })

      expect((await getRunningActivities(user, 1)).map((a) => a.id)).toEqual([newest])
    })
  })

  describe('deleteActivity', () => {
    test('deletes activity and returns true when found', async () => {
      const user = getTestUser()
      const activityId = randomUUID()

      await insertActivity(user, {
        activity_type: 'exercise',
        end_time: new Date('2024-01-15T11:00:00Z'),
        id: activityId,
        source: 'aurboda',
        start_time: new Date('2024-01-15T10:00:00Z'),
      })

      const result = await deleteActivity(user, activityId)
      expect(result).toBe(true)

      const activity = await getActivityById(user, activityId)
      expect(activity).toBeNull()
    })

    test('returns false when activity not found', async () => {
      const user = getTestUser()
      const nonExistentId = randomUUID()

      const result = await deleteActivity(user, nonExistentId)
      expect(result).toBe(false)
    })

    test('returns false for an id that is not a uuid', async () => {
      expect(await deleteActivity(getTestUser(), 'null')).toBe(false)
    })
  })

  describe('restoreActivity', () => {
    test('restores a deleted activity once', async () => {
      const user = getTestUser()
      const activityId = randomUUID()
      await insertActivity(user, {
        activity_type: 'exercise',
        id: activityId,
        source: 'aurboda',
        start_time: new Date('2024-01-15T10:00:00Z'),
      })
      await deleteActivity(user, activityId)

      expect(await restoreActivity(user, activityId)).toBe(true)
      expect(await restoreActivity(user, activityId)).toBe(false)
      expect(await getActivityById(user, activityId)).not.toBeNull()
    })

    test('returns false for an id that is not a uuid', async () => {
      expect(await restoreActivity(getTestUser(), 'null')).toBe(false)
    })
  })

  describe('getOverlappingActivities', () => {
    test('returns overlapping activities of the same type', async () => {
      const user = getTestUser()
      const id1 = randomUUID()
      const id2 = randomUUID()

      // Two overlapping exercises from different sources
      await insertActivity(user, {
        activity_type: 'exercise',
        end_time: new Date('2024-01-15T11:00:00Z'),
        id: id1,
        source: 'health_connect',
        start_time: new Date('2024-01-15T10:00:00Z'),
        title: 'From Gravl',
      })

      await insertActivity(user, {
        activity_type: 'exercise',
        end_time: new Date('2024-01-15T10:45:00Z'),
        id: id2,
        source: 'garmin',
        start_time: new Date('2024-01-15T10:05:00Z'),
        title: 'From Fitbit',
      })

      const activity = await getActivityById(user, id1)
      expect(activity).not.toBeNull()

      const overlapping = await getOverlappingActivities(user, activity!)
      expect(overlapping).toHaveLength(2)
      expect(overlapping.map((a) => a.id).sort()).toEqual([id1, id2].sort())
    })

    test('does not return non-overlapping activities', async () => {
      const user = getTestUser()
      const id1 = randomUUID()
      const id2 = randomUUID()

      await insertActivity(user, {
        activity_type: 'exercise',
        end_time: new Date('2024-01-15T11:00:00Z'),
        id: id1,
        source: 'health_connect',
        start_time: new Date('2024-01-15T10:00:00Z'),
      })

      await insertActivity(user, {
        activity_type: 'exercise',
        end_time: new Date('2024-01-15T15:00:00Z'),
        id: id2,
        source: 'garmin',
        start_time: new Date('2024-01-15T14:00:00Z'),
      })

      const activity = await getActivityById(user, id1)
      const overlapping = await getOverlappingActivities(user, activity!)
      expect(overlapping).toHaveLength(1)
      expect(overlapping[0]!.id).toBe(id1)
    })

    test('does not return activities of a different type', async () => {
      const user = getTestUser()
      const id1 = randomUUID()
      const id2 = randomUUID()

      await insertActivity(user, {
        activity_type: 'exercise',
        end_time: new Date('2024-01-15T11:00:00Z'),
        id: id1,
        source: 'health_connect',
        start_time: new Date('2024-01-15T10:00:00Z'),
      })

      await insertActivity(user, {
        activity_type: 'sleep',
        end_time: new Date('2024-01-15T10:30:00Z'),
        id: id2,
        source: 'oura',
        start_time: new Date('2024-01-15T10:00:00Z'),
      })

      const activity = await getActivityById(user, id1)
      const overlapping = await getOverlappingActivities(user, activity!)
      expect(overlapping).toHaveLength(1)
      expect(overlapping[0]!.id).toBe(id1)
    })

    test('excludes deleted activities', async () => {
      const user = getTestUser()
      const id1 = randomUUID()
      const id2 = randomUUID()

      await insertActivity(user, {
        activity_type: 'exercise',
        end_time: new Date('2024-01-15T11:00:00Z'),
        id: id1,
        source: 'health_connect',
        start_time: new Date('2024-01-15T10:00:00Z'),
      })

      await insertActivity(user, {
        activity_type: 'exercise',
        end_time: new Date('2024-01-15T10:45:00Z'),
        id: id2,
        source: 'garmin',
        start_time: new Date('2024-01-15T10:05:00Z'),
      })

      await deleteActivity(user, id2)

      const activity = await getActivityById(user, id1)
      const overlapping = await getOverlappingActivities(user, activity!)
      expect(overlapping).toHaveLength(1)
      expect(overlapping[0]!.id).toBe(id1)
    })

    test('finds transitively connected activities', async () => {
      const user = getTestUser()
      const idA = randomUUID()
      const idB = randomUUID()
      const idC = randomUUID()

      // A: 10:00-10:30, B: 10:20-11:00, C: 10:50-11:30
      // A overlaps B, B overlaps C, but A does NOT directly overlap C
      await insertActivity(user, {
        activity_type: 'exercise',
        end_time: new Date('2024-01-15T10:30:00Z'),
        id: idA,
        source: 'health_connect',
        start_time: new Date('2024-01-15T10:00:00Z'),
        title: 'Part A',
      })

      await insertActivity(user, {
        activity_type: 'exercise',
        end_time: new Date('2024-01-15T11:00:00Z'),
        id: idB,
        source: 'garmin',
        start_time: new Date('2024-01-15T10:20:00Z'),
        title: 'Part B',
      })

      await insertActivity(user, {
        activity_type: 'exercise',
        end_time: new Date('2024-01-15T11:30:00Z'),
        id: idC,
        source: 'aurboda',
        start_time: new Date('2024-01-15T10:50:00Z'),
        title: 'Part C',
      })

      const activity = await getActivityById(user, idA)
      expect(activity).not.toBeNull()

      const overlapping = await getOverlappingActivities(user, activity!)
      expect(overlapping).toHaveLength(3)
      expect(overlapping.map((a) => a.id).sort()).toEqual([idA, idB, idC].sort())
    })
  })

  describe('updateActivity', () => {
    test('updates activity times', async () => {
      const user = getTestUser()
      const activityId = randomUUID()

      await insertActivity(user, {
        activity_type: 'exercise',
        end_time: new Date('2024-01-15T11:00:00Z'),
        id: activityId,
        source: 'aurboda',
        start_time: new Date('2024-01-15T10:00:00Z'),
      })

      const updated = await updateActivity(user, activityId, {
        end_time: new Date('2024-01-15T12:00:00Z'),
        start_time: new Date('2024-01-15T09:00:00Z'),
      })

      expect(updated).not.toBeNull()
      expect(updated?.start_time).toEqual(new Date('2024-01-15T09:00:00Z'))
      expect(updated?.end_time).toEqual(new Date('2024-01-15T12:00:00Z'))
    })

    test('updates activity title', async () => {
      const user = getTestUser()
      const activityId = randomUUID()

      await insertActivity(user, {
        activity_type: 'exercise',
        end_time: new Date('2024-01-15T11:00:00Z'),
        id: activityId,
        source: 'aurboda',
        start_time: new Date('2024-01-15T10:00:00Z'),
      })

      const updated = await updateActivity(user, activityId, {
        title: 'Morning workout',
      })

      expect(updated).not.toBeNull()
      expect(updated?.title).toBe('Morning workout')
    })

    test('returns null when activity not found', async () => {
      const user = getTestUser()
      const nonExistentId = randomUUID()

      const updated = await updateActivity(user, nonExistentId, {
        title: 'New title',
      })

      expect(updated).toBeNull()
    })

    test('returns existing activity when no updates provided', async () => {
      const user = getTestUser()
      const activityId = randomUUID()

      await insertActivity(user, {
        activity_type: 'meditation',
        end_time: new Date('2024-01-15T08:00:00Z'),
        id: activityId,
        source: 'aurboda',
        start_time: new Date('2024-01-15T07:30:00Z'),
        title: 'Morning meditation',
      })

      const updated = await updateActivity(user, activityId, {})

      expect(updated).not.toBeNull()
      expect(updated?.title).toBe('Morning meditation')
    })

    test('updates data field on activity', async () => {
      const user = getTestUser()
      const activityId = randomUUID()

      await insertActivity(user, {
        activity_type: 'exercise',
        end_time: new Date('2024-01-15T11:00:00Z'),
        id: activityId,
        source: 'aurboda',
        start_time: new Date('2024-01-15T10:00:00Z'),
      })

      const updated = await updateActivity(user, activityId, {
        data: { exerciseType: 81, exerciseTypeName: 'weightlifting' },
      })

      expect(updated).not.toBeNull()
      expect(updated?.data).toEqual({ exerciseType: 81, exerciseTypeName: 'weightlifting' })
    })

    test('replaces entire data field (no partial merge at db level)', async () => {
      const user = getTestUser()
      const activityId = randomUUID()

      await insertActivity(user, {
        activity_type: 'exercise',
        data: { calories: 300, exerciseType: 70, exerciseTypeName: 'strength_training' },
        end_time: new Date('2024-01-15T11:00:00Z'),
        id: activityId,
        source: 'aurboda',
        start_time: new Date('2024-01-15T10:00:00Z'),
      })

      // DB layer replaces data entirely; merging is done in the service layer
      const updated = await updateActivity(user, activityId, {
        data: { exerciseType: 81, exerciseTypeName: 'weightlifting' },
      })

      expect(updated).not.toBeNull()
      expect(updated?.data).toEqual({ exerciseType: 81, exerciseTypeName: 'weightlifting' })
    })

    test('preserves data when updating other fields', async () => {
      const user = getTestUser()
      const activityId = randomUUID()

      await insertActivity(user, {
        activity_type: 'exercise',
        data: { exerciseType: 81, exerciseTypeName: 'weightlifting' },
        end_time: new Date('2024-01-15T11:00:00Z'),
        id: activityId,
        source: 'aurboda',
        start_time: new Date('2024-01-15T10:00:00Z'),
      })

      const updated = await updateActivity(user, activityId, {
        title: 'Heavy lifting session',
      })

      expect(updated).not.toBeNull()
      expect(updated?.title).toBe('Heavy lifting session')
      expect(updated?.data).toEqual({ exerciseType: 81, exerciseTypeName: 'weightlifting' })
    })

    test('updates data and other fields together', async () => {
      const user = getTestUser()
      const activityId = randomUUID()

      await insertActivity(user, {
        activity_type: 'exercise',
        end_time: new Date('2024-01-15T11:00:00Z'),
        id: activityId,
        source: 'aurboda',
        start_time: new Date('2024-01-15T10:00:00Z'),
      })

      const updated = await updateActivity(user, activityId, {
        data: { exerciseType: 56, exerciseTypeName: 'running' },
        title: 'Morning Run',
      })

      expect(updated).not.toBeNull()
      expect(updated?.title).toBe('Morning Run')
      expect(updated?.data).toEqual({ exerciseType: 56, exerciseTypeName: 'running' })
    })
  })

  describe('insertOverride / getOverrideForActivity (issue #715)', () => {
    test('insertOverride creates an aurboda row pointing at the synced activity', async () => {
      const user = getTestUser()
      const garminId = randomUUID()

      await insertActivity(user, {
        activity_type: 'meditation',
        end_time: new Date('2026-05-05T10:30:00Z'),
        external_id: 'garmin-12345',
        id: garminId,
        source: 'garmin',
        start_time: new Date('2026-05-05T10:00:00Z'),
        title: 'Meditation',
      })

      const override = await insertOverride(user, [garminId], {
        activity_type: 'walking',
        end_time: new Date('2026-05-05T10:30:00Z'),
        start_time: new Date('2026-05-05T10:00:00Z'),
        title: 'Pipe ceremony',
      })

      expect(override).not.toBeNull()
      expect(override?.source).toBe('aurboda')
      expect(override?.override_target_ids).toEqual([garminId])
      expect(override?.activity_type).toBe('walking')

      const looked = await getOverrideForActivity(user, garminId)
      expect(looked?.id).toBe(override?.id)
    })

    test('garmin re-sync upsert does not touch the override', async () => {
      const user = getTestUser()
      const garminId = randomUUID()

      // Initial garmin row
      await insertActivity(user, {
        activity_type: 'meditation',
        end_time: new Date('2026-05-05T10:30:00Z'),
        external_id: 'garmin-12345',
        id: garminId,
        source: 'garmin',
        start_time: new Date('2026-05-05T10:00:00Z'),
        title: 'Meditation',
      })

      // User overrides type
      const override = await insertOverride(user, [garminId], {
        activity_type: 'walking',
        end_time: new Date('2026-05-05T10:30:00Z'),
        start_time: new Date('2026-05-05T10:00:00Z'),
        title: 'Pipe ceremony',
      })

      // Re-sync from garmin (upsert by external_id) — overwrites garmin row only
      await insertActivity(user, {
        activity_type: 'meditation',
        data: { duration_secs: 1800 },
        end_time: new Date('2026-05-05T10:30:00Z'),
        external_id: 'garmin-12345',
        id: garminId,
        source: 'garmin',
        start_time: new Date('2026-05-05T10:00:00Z'),
        title: 'Meditation',
      })

      // Override row is unchanged
      const stillOverride = await getOverrideForActivity(user, garminId)
      expect(stillOverride?.id).toBe(override?.id)
      expect(stillOverride?.activity_type).toBe('walking')
    })

    test('cascade: deleting target hard-deletes the override', async () => {
      const user = getTestUser()
      const garminId = randomUUID()

      await insertActivity(user, {
        activity_type: 'meditation',
        end_time: new Date('2026-05-05T10:30:00Z'),
        external_id: 'garmin-12345',
        id: garminId,
        source: 'garmin',
        start_time: new Date('2026-05-05T10:00:00Z'),
      })

      const override = await insertOverride(user, [garminId], {
        activity_type: 'walking',
        end_time: new Date('2026-05-05T10:30:00Z'),
        start_time: new Date('2026-05-05T10:00:00Z'),
      })

      // Hard-delete the synced row to trigger cascade
      const { query } = await import('./connection.ts')
      await query(user, `DELETE FROM activities WHERE id = $1`, [garminId])

      const survivor = await getActivityById(user, override!.id!, true)
      expect(survivor).toBeNull()
    })

    test('multi-target cascade: deleting one of two targets keeps the override with the remaining target', async () => {
      const user = getTestUser()
      const garminId = randomUUID()
      const stravaId = randomUUID()

      await insertActivity(user, {
        activity_type: 'running',
        end_time: new Date('2026-05-05T10:30:00Z'),
        external_id: 'garmin-12345',
        id: garminId,
        source: 'garmin',
        start_time: new Date('2026-05-05T10:00:00Z'),
      })
      await insertActivity(user, {
        activity_type: 'running',
        end_time: new Date('2026-05-05T10:30:00Z'),
        external_id: 'strava-12345',
        id: stravaId,
        source: 'strava',
        start_time: new Date('2026-05-05T10:00:00Z'),
      })

      const override = await insertOverride(user, [garminId, stravaId], {
        activity_type: 'walking',
        end_time: new Date('2026-05-05T10:30:00Z'),
        start_time: new Date('2026-05-05T10:00:00Z'),
      })

      // Drop one target → override survives with the other.
      const { query } = await import('./connection.ts')
      await query(user, `DELETE FROM activities WHERE id = $1`, [garminId])

      const survivor = await getActivityById(user, override!.id!, true)
      expect(survivor).not.toBeNull()
      expect(survivor?.override_target_ids).toEqual([stravaId])
    })

    test('reuses an existing aurboda row at the same (type, start_time) instead of inserting a duplicate', async () => {
      // Real-world case: a previous override edit created an aurboda row
      // targeting one synced source. The user re-edits via a different
      // synced source in the same merge group (e.g. strava instead of
      // garmin). insertOverride should attach the new target to the
      // existing aurboda row rather than 23505-ing on idx_activities_type_time.
      const user = getTestUser()
      const garminId = randomUUID()
      const stravaId = randomUUID()

      await insertActivity(user, {
        activity_type: 'meditation',
        end_time: new Date('2026-05-10T10:30:00Z'),
        external_id: 'garmin-reuse',
        id: garminId,
        source: 'garmin',
        start_time: new Date('2026-05-10T10:00:00Z'),
      })
      await insertActivity(user, {
        activity_type: 'meditation',
        end_time: new Date('2026-05-10T10:30:00Z'),
        external_id: 'strava-reuse',
        id: stravaId,
        source: 'strava',
        start_time: new Date('2026-05-10T10:00:00Z'),
      })

      const first = await insertOverride(user, [garminId], {
        activity_type: 'walking',
        end_time: new Date('2026-05-10T10:30:00Z'),
        start_time: new Date('2026-05-10T10:00:00Z'),
        title: 'first title',
      })

      const second = await insertOverride(user, [stravaId], {
        activity_type: 'walking',
        end_time: new Date('2026-05-10T10:25:00Z'),
        start_time: new Date('2026-05-10T10:00:00Z'),
        title: 'second title',
      })

      // Same row reused.
      expect(second?.id).toBe(first?.id)
      // Fields updated to the latest input.
      expect(second?.title).toBe('second title')
      expect(second?.end_time).toEqual(new Date('2026-05-10T10:25:00Z'))
      // Both target ids now linked.
      expect(second?.override_target_ids?.sort()).toEqual([garminId, stravaId].sort())
    })

    test('reuses a soft-deleted aurboda row at the same (type, start_time) by reviving it', async () => {
      // Real-world case: user edits → override created. User clicks "revert
      // to source" → override soft-deleted (deleted_at set). User edits
      // again to the same type → must NOT 23505 on idx_activities_type_time
      // (which doesn't filter on deleted_at). Revive the existing row.
      const user = getTestUser()
      const garminId = randomUUID()

      await insertActivity(user, {
        activity_type: 'meditation',
        end_time: new Date('2026-05-11T10:30:00Z'),
        external_id: 'garmin-revive',
        id: garminId,
        source: 'garmin',
        start_time: new Date('2026-05-11T10:00:00Z'),
      })

      const first = await insertOverride(user, [garminId], {
        activity_type: 'walking',
        end_time: new Date('2026-05-11T10:30:00Z'),
        start_time: new Date('2026-05-11T10:00:00Z'),
        title: 'before revert',
      })

      // Soft-delete the override (mimics the "revert to source" flow).
      const { query } = await import('./connection.ts')
      await query(user, `UPDATE activities SET deleted_at = NOW() WHERE id = $1`, [first!.id])

      // New edit at the same (type, start_time) — must succeed by reviving.
      const second = await insertOverride(user, [garminId], {
        activity_type: 'walking',
        end_time: new Date('2026-05-11T10:25:00Z'),
        start_time: new Date('2026-05-11T10:00:00Z'),
        title: 'after revive',
      })

      expect(second?.id).toBe(first?.id)
      expect(second?.title).toBe('after revive')
      expect(second?.deleted_at).toBeUndefined()
    })

    test('multi-target cascade: deleting the last target removes the override (delete_orphan_override trigger)', async () => {
      const user = getTestUser()
      const garminId = randomUUID()
      const stravaId = randomUUID()

      await insertActivity(user, {
        activity_type: 'running',
        end_time: new Date('2026-05-05T10:30:00Z'),
        external_id: 'garmin-67890',
        id: garminId,
        source: 'garmin',
        start_time: new Date('2026-05-05T10:00:00Z'),
      })
      await insertActivity(user, {
        activity_type: 'running',
        end_time: new Date('2026-05-05T10:30:00Z'),
        external_id: 'strava-67890',
        id: stravaId,
        source: 'strava',
        start_time: new Date('2026-05-05T10:00:00Z'),
      })

      const override = await insertOverride(user, [garminId, stravaId], {
        activity_type: 'walking',
        end_time: new Date('2026-05-05T10:30:00Z'),
        start_time: new Date('2026-05-05T10:00:00Z'),
      })

      const { query } = await import('./connection.ts')
      await query(user, `DELETE FROM activities WHERE id = $1`, [garminId])
      await query(user, `DELETE FROM activities WHERE id = $1`, [stravaId])

      const survivor = await getActivityById(user, override!.id!, true)
      expect(survivor).toBeNull()
    })
  })

  describe('getActivities with retyped rows (#1830)', () => {
    const start = new Date('2026-05-05T10:00:00Z')
    const end = new Date('2026-05-05T11:00:00Z')
    const range = [new Date('2026-05-05T00:00:00Z'), new Date('2026-05-06T00:00:00Z')] as const
    const categoryMap = new Map([
      ['meditation', 'meditation'],
      ['other_workout', 'exercise'],
    ])

    const insertSyncedWorkout = async (user: string): Promise<string> => {
      const id = randomUUID()
      await insertActivity(user, {
        activity_type: 'other_workout',
        end_time: end,
        external_id: 'garmin-1830',
        id,
        source: 'garmin',
        start_time: start,
        title: 'Other workout',
      })
      return id
    }

    test('a synced row retyped by its override is returned under the override type only', async () => {
      const user = getTestUser()
      const garminId = await insertSyncedWorkout(user)
      const override = await insertOverride(user, [garminId], {
        activity_type: 'meditation',
        end_time: end,
        start_time: start,
        title: 'Sit',
      })

      expect(await getActivities(user, 'other_workout', ...range)).toEqual([])

      const meditations = await getActivities(user, 'meditation', ...range)
      expect(meditations.map((a) => a.id)).toEqual([override!.id])
    })

    test('an override of the same type still returns the session once, with its title', async () => {
      const user = getTestUser()
      const garminId = await insertSyncedWorkout(user)
      const override = await insertOverride(user, [garminId], {
        activity_type: 'other_workout',
        end_time: end,
        start_time: start,
        title: 'Renamed',
      })

      const workouts = await getActivities(user, 'other_workout', ...range, undefined, undefined, categoryMap)
      expect(workouts).toHaveLength(1)
      expect(workouts[0]!.id).toBe(override!.id)
      expect(workouts[0]!.title).toBe('Renamed')
    })

    test('asking for both types returns one activity, under the override type', async () => {
      const user = getTestUser()
      const garminId = await insertSyncedWorkout(user)
      await insertOverride(user, [garminId], {
        activity_type: 'meditation',
        end_time: end,
        start_time: start,
        title: 'Sit',
      })

      const merged = await getActivities(
        user,
        ['other_workout', 'meditation'],
        ...range,
        undefined,
        undefined,
        categoryMap,
      )
      expect(merged.map((a) => a.activity_type)).toEqual(['meditation'])
    })

    test('a soft-deleted override no longer hides the synced row', async () => {
      const user = getTestUser()
      const garminId = await insertSyncedWorkout(user)
      const override = await insertOverride(user, [garminId], {
        activity_type: 'meditation',
        end_time: end,
        start_time: start,
        title: 'Sit',
      })
      await deleteActivity(user, override!.id!)

      const workouts = await getActivities(user, 'other_workout', ...range)
      expect(workouts.map((a) => a.id)).toEqual([garminId])
    })
  })

  describe('getEffectiveActivitiesInRange', () => {
    const dayStart = new Date('2026-05-05T00:00:00Z')
    const dayEnd = new Date('2026-05-05T23:59:59Z')

    test('a synced row replaced by an override counts only under the override type', async () => {
      const user = getTestUser()
      const garminId = randomUUID()
      await insertActivity(user, {
        activity_type: 'other_workout',
        end_time: new Date('2026-05-05T20:10:00Z'),
        external_id: 'garmin-777',
        id: garminId,
        source: 'garmin',
        start_time: new Date('2026-05-05T19:30:00Z'),
      })
      const override = await insertOverride(user, [garminId], {
        activity_type: 'yoga',
        data: { _retyped_by: randomUUID() },
        end_time: new Date('2026-05-05T20:10:00Z'),
        start_time: new Date('2026-05-05T19:30:00Z'),
      })

      const result = await getEffectiveActivitiesInRange(user, dayStart, dayEnd)

      expect(result).toHaveLength(1)
      expect(result[0]).toMatchObject({ activity_type: 'yoga', id: override?.id })
      expect(result[0].source_ids).toEqual(expect.arrayContaining([garminId, override?.id]))
    })

    test('the same session from two sources is one activity', async () => {
      const user = getTestUser()
      await insertActivity(user, {
        activity_type: 'running',
        end_time: new Date('2026-05-05T08:40:00Z'),
        source: 'garmin',
        start_time: new Date('2026-05-05T08:00:00Z'),
      })
      await insertActivity(user, {
        activity_type: 'running',
        end_time: new Date('2026-05-05T08:40:30Z'),
        source: 'health_connect',
        start_time: new Date('2026-05-05T08:00:30Z'),
      })
      await insertActivity(user, {
        activity_type: 'meditation',
        source: 'manual',
        start_time: new Date('2026-05-05T09:00:00Z'),
      })

      const result = await getEffectiveActivitiesInRange(user, dayStart, dayEnd)

      expect(result.map((a) => a.activity_type)).toEqual(['running', 'meditation'])
    })
  })

  describe('getNonSleepActivitiesMerged', () => {
    const dayStart = new Date('2026-05-05T00:00:00Z')
    const dayEnd = new Date('2026-05-05T23:59:59Z')

    test('excludes activity types flagged show_on_timeline = false', async () => {
      const user = getTestUser()

      // show_on_timeline = true (built-in default)
      await insertActivity(user, {
        activity_type: 'exercise',
        end_time: new Date('2026-05-05T11:00:00Z'),
        source: 'health_connect',
        start_time: new Date('2026-05-05T10:00:00Z'),
        title: 'Morning run',
      })

      // show_on_timeline = false — seeded that way for these built-in types
      await insertActivity(user, {
        activity_type: 'music_scrobble',
        data: { artist: 'Aphex Twin', track: 'Avril 14th' },
        source: 'lastfm',
        start_time: new Date('2026-05-05T12:00:00Z'),
      })
      await insertActivity(user, {
        activity_type: 'screentime',
        data: { category_path: 'Work>IDE' },
        end_time: new Date('2026-05-05T13:30:00Z'),
        source: 'rescuetime',
        start_time: new Date('2026-05-05T13:00:00Z'),
      })

      const result = await getNonSleepActivitiesMerged(user, dayStart, dayEnd)

      expect(result.map((a) => a.activity_type)).toEqual(['exercise'])
    })

    test('still excludes sleep_rest types', async () => {
      const user = getTestUser()

      await insertActivity(user, {
        activity_type: 'sleep',
        end_time: new Date('2026-05-05T07:00:00Z'),
        source: 'oura',
        start_time: new Date('2026-05-05T01:00:00Z'),
      })
      await insertActivity(user, {
        activity_type: 'exercise',
        end_time: new Date('2026-05-05T11:00:00Z'),
        source: 'health_connect',
        start_time: new Date('2026-05-05T10:00:00Z'),
      })

      const result = await getNonSleepActivitiesMerged(user, dayStart, dayEnd)

      expect(result.map((a) => a.activity_type)).toEqual(['exercise'])
    })
  })
  describe('adoptLegacyActivity (#1080)', () => {
    const start = new Date('2026-09-03T05:16:21Z')

    test('re-sources a legacy garmin row by garmin_activity_id and the upsert then enriches it', async () => {
      const user = getTestUser()
      const legacyId = await insertActivity(user, {
        activity_type: 'strength_training',
        data: { calories: 250, garmin_activity_id: 24218667980 },
        end_time: new Date('2026-09-03T05:43:57Z'),
        source: 'garmin',
        start_time: start,
        title: 'Strength',
      })

      const adopted = await adoptLegacyActivity(
        user,
        { external_id: 'garmin-activity-24218667980', source: 'garmin' },
        [{ garmin_activity_id: 24218667980, kind: 'garmin_activity_id' }],
      )
      expect(adopted).toBe(legacyId)

      await insertActivity(user, {
        activity_type: 'strength_training',
        data: { metadata: { clientRecordId: '24218667980' } },
        end_time: new Date('2026-09-03T05:43:57Z'),
        external_id: 'garmin-activity-24218667980',
        source: 'garmin',
        start_time: start,
        title: 'Strength',
      })

      const rows = await getActivities(
        user,
        'strength_training',
        new Date('2026-09-03'),
        new Date('2026-09-04'),
      )
      expect(rows).toHaveLength(1)
      expect(rows[0].id).toBe(legacyId)
      expect(rows[0].external_id).toBe('garmin-activity-24218667980')
      expect(rows[0].data).toMatchObject({ calories: 250, garmin_activity_id: 24218667980 })
      expect(rows[0].data?.metadata).toEqual({ clientRecordId: '24218667980' })
    })

    test('re-sources a legacy health_connect row by its HC client record', async () => {
      const user = getTestUser()
      const legacyId = await insertActivity(user, {
        activity_type: 'strength_training',
        data: {
          metadata: { clientRecordId: 'gravl-session-abc', dataOrigin: 'com.liteup.getgains', id: 'hc-1' },
        },
        source: 'health_connect',
        start_time: start,
      })

      const adopted = await adoptLegacyActivity(user, { external_id: 'gravl-workout-abc', source: 'gravl' }, [
        {
          client_record_id: 'gravl-session-abc',
          data_origin: 'com.liteup.getgains',
          kind: 'hc_client_record',
        },
      ])
      expect(adopted).toBe(legacyId)
      const row = await getActivityById(user, legacyId!)
      expect(row?.source).toBe('gravl')
      expect(row?.external_id).toBe('gravl-workout-abc')
    })

    test('tries matchers in order and ignores deleted, keyed and already-claimed rows', async () => {
      const user = getTestUser()
      const identity = { external_id: 'garmin-activity-1', source: 'garmin' }

      // A soft-deleted legacy row is never adopted.
      const deletedId = await insertActivity(user, {
        activity_type: 'running',
        data: { garmin_activity_id: 1 },
        source: 'garmin',
        start_time: start,
      })
      await deleteActivity(user, deletedId!)
      expect(
        await adoptLegacyActivity(user, identity, [{ garmin_activity_id: 1, kind: 'garmin_activity_id' }]),
      ).toBeNull()

      // Falls through to the second matcher.
      const hcId = await insertActivity(user, {
        activity_type: 'running',
        data: { metadata: { clientRecordId: '1', dataOrigin: 'com.garmin.android.apps.connectmobile' } },
        source: 'health_connect',
        start_time: new Date('2026-09-03T06:00:00Z'),
      })
      expect(
        await adoptLegacyActivity(user, identity, [
          { garmin_activity_id: 1, kind: 'garmin_activity_id' },
          {
            client_record_id: '1',
            data_origin: 'com.garmin.android.apps.connectmobile',
            kind: 'hc_client_record',
          },
        ]),
      ).toBe(hcId)

      // Once the identity exists nothing else is adopted, even an exact type+start match.
      const otherId = await insertActivity(user, {
        activity_type: 'running',
        source: 'health_connect',
        start_time: new Date('2026-09-03T06:00:00Z'),
      })
      expect(
        await adoptLegacyActivity(user, identity, [
          {
            activity_type: 'running',
            kind: 'source_type_start',
            source: 'health_connect',
            start_time: new Date('2026-09-03T06:00:00Z'),
          },
        ]),
      ).toBeNull()
      expect((await getActivityById(user, otherId!))?.source).toBe('health_connect')
    })
  })

  describe('deleteGarminActivityWithWrongType', () => {
    test('deletes only legacy rows without an external_id', async () => {
      const user = getTestUser()
      const legacyId = await insertActivity(user, {
        activity_type: 'exercise',
        data: { garmin_activity_id: 7 },
        source: 'garmin',
        start_time: new Date('2026-09-03T05:00:00Z'),
      })
      const keyedId = await insertActivity(user, {
        activity_type: 'exercise',
        data: { garmin_activity_id: 8 },
        external_id: 'garmin-activity-8',
        source: 'garmin',
        start_time: new Date('2026-09-03T06:00:00Z'),
      })

      expect(await deleteGarminActivityWithWrongType(user, 7, 'meditation')).toBe(legacyId)
      expect(await deleteGarminActivityWithWrongType(user, 8, 'meditation')).toBeNull()
      expect(await getActivityById(user, keyedId!)).not.toBeNull()
    })
  })
  describe('findActivityByExternalId', () => {
    test('returns the live row for a provider identity and null otherwise', async () => {
      const user = getTestUser()
      const id = await insertActivity(user, {
        activity_type: 'strength_training',
        external_id: 'gravl-workout-abc',
        source: 'gravl',
        start_time: new Date('2026-09-03T05:16:21Z'),
      })
      expect((await findActivityByExternalId(user, 'gravl', 'gravl-workout-abc'))?.id).toBe(id)
      expect(await findActivityByExternalId(user, 'garmin', 'gravl-workout-abc')).toBeNull()
      await deleteActivity(user, id!)
      expect(await findActivityByExternalId(user, 'gravl', 'gravl-workout-abc')).toBeNull()
    })
  })

  describe('findActivityByGarminActivityId', () => {
    test('finds the live row carrying the id, whatever its source, newest first', async () => {
      const user = getTestUser()
      const older = await insertActivity(user, {
        activity_type: 'running',
        data: { garmin_activity_id: 4242 },
        external_id: 'garmin-activity-4242',
        source: 'garmin',
        start_time: new Date('2026-09-03T05:00:00Z'),
      })
      const merged = await insertActivity(user, {
        activity_type: 'running',
        data: { garmin_activity_id: 4242 },
        source: 'health_connect',
        start_time: new Date('2026-09-03T06:00:00Z'),
      })
      await insertActivity(user, {
        activity_type: 'running',
        data: { garmin_activity_id: 4243 },
        source: 'garmin',
        start_time: new Date('2026-09-03T07:00:00Z'),
      })

      expect((await findActivityByGarminActivityId(user, 4242))?.id).toBe(merged)
      await deleteActivity(user, merged!)
      expect((await findActivityByGarminActivityId(user, 4242))?.id).toBe(older)
      await deleteActivity(user, older!)
      expect(await findActivityByGarminActivityId(user, 4242)).toBeNull()
      expect(await findActivityByGarminActivityId(user, 1)).toBeNull()
    })
  })

  describe('getAllActivityTypeNames', () => {
    test('returns [] for an empty table', async () => {
      expect(await getAllActivityTypeNames(getTestUser())).toEqual([])
    })

    test('matches SELECT DISTINCT over non-deleted rows', async () => {
      const user = getTestUser()
      const at = (h: number) => new Date(Date.UTC(2024, 0, 15, h))
      await insertActivities(user, [
        { activity_type: 'walking', source: 'aurboda', start_time: at(1) },
        { activity_type: 'sleep', source: 'aurboda', start_time: at(2) },
        { activity_type: 'walking', source: 'aurboda', start_time: at(3) },
        { activity_type: 'exercise', source: 'aurboda', start_time: at(4) },
        { activity_type: 'sleep', source: 'aurboda', start_time: at(5) },
        { activity_type: 'meditation', source: 'aurboda', start_time: at(6) },
        { activity_type: 'screentime', source: 'aurboda', start_time: at(7) },
        { activity_type: 'walking', source: 'aurboda', start_time: at(8) },
      ])
      const client = getTestDbClient()
      await client.query(
        `UPDATE activities SET deleted_at = now() WHERE activity_type IN ('meditation', 'screentime')`,
      )
      await client.query(
        `UPDATE activities SET deleted_at = now() WHERE activity_type = 'walking' AND start_time = $1`,
        [at(1)],
      )

      const expected = await client.query(
        `SELECT DISTINCT activity_type FROM activities WHERE deleted_at IS NULL ORDER BY activity_type`,
      )
      const names = await getAllActivityTypeNames(user)

      expect(names).toEqual(expected.rows.map((r) => r.activity_type))
      expect(names).toEqual(['exercise', 'sleep', 'walking'])
    })
  })

  describe('getEarliestActivityStart', () => {
    test('gives the earliest start across the types, ignoring soft-deleted rows', async () => {
      const user = getTestUser()
      const at = (d: number) => new Date(Date.UTC(2024, 0, d, 10))
      await insertActivities(user, [
        { activity_type: 'running', source: 'aurboda', start_time: at(1) },
        { activity_type: 'yoga', source: 'aurboda', start_time: at(3) },
        { activity_type: 'running', source: 'aurboda', start_time: at(5) },
        { activity_type: 'exercise', source: 'aurboda', start_time: at(4) },
        { activity_type: 'sleep', source: 'aurboda', start_time: at(2) },
      ])
      await getTestDbClient().query(
        `UPDATE activities SET deleted_at = now() WHERE activity_type = 'running' AND start_time = $1`,
        [at(1)],
      )

      expect(await getEarliestActivityStart(user, ['running', 'yoga', 'exercise'])).toEqual(at(3))
    })

    test('is undefined when nothing matches or no type is given', async () => {
      const user = getTestUser()
      await insertActivity(user, {
        activity_type: 'sleep',
        source: 'aurboda',
        start_time: new Date('2024-01-15T23:00:00Z'),
      })

      expect(await getEarliestActivityStart(user, ['running'])).toBeUndefined()
      expect(await getEarliestActivityStart(user, [])).toBeUndefined()
    })
  })

  describe('findActivityStatesByExternalIds', () => {
    test('tells live from deleted rows of the source and leaves unknown ids out', async () => {
      const user = getTestUser()
      const base: Activity = {
        activity_type: 'running',
        source: 'strava',
        start_time: new Date('2026-05-01T07:00:00Z'),
      }
      await insertActivity(user, { ...base, external_id: 'strava-activity-1' })
      await insertActivity(user, {
        ...base,
        external_id: 'strava-activity-2',
        start_time: new Date('2026-05-02T07:00:00Z'),
      })
      await softDeleteActivityByExternalId(user, 'strava', 'strava-activity-2')
      await insertActivity(user, { ...base, external_id: 'strava-activity-3', source: 'garmin' })

      const states = await findActivityStatesByExternalIds(user, 'strava', [
        'strava-activity-1',
        'strava-activity-2',
        'strava-activity-3',
        'strava-activity-4',
      ])

      expect([...states.entries()].sort()).toEqual([
        ['strava-activity-1', 'live'],
        ['strava-activity-2', 'deleted'],
      ])
      expect((await findActivityStatesByExternalIds(user, 'strava', [])).size).toBe(0)
    })
  })

  describe('findActivityRowsByExternalIds', () => {
    test('answers the id, deletion, start and end of each row of the source, and leaves the others out', async () => {
      const user = getTestUser()
      const start = new Date('2016-06-27T04:32:58Z')
      const base: Activity = { activity_type: 'biking', source: 'apple_health', start_time: start }
      const id = await insertActivity(user, {
        ...base,
        end_time: start,
        external_id: 'apple-health-workout-1',
      })
      const deletedId = await insertActivity(user, { ...base, external_id: 'apple-health-workout-2' })
      await softDeleteActivityByExternalId(user, 'apple_health', 'apple-health-workout-2')
      await insertActivity(user, { ...base, external_id: 'apple-health-workout-3', source: 'strava' })

      const rows = await findActivityRowsByExternalIds(user, 'apple_health', [
        'apple-health-workout-1',
        'apple-health-workout-2',
        'apple-health-workout-3',
      ])

      expect([...rows.entries()].sort()).toEqual([
        ['apple-health-workout-1', { deleted: false, end_time: start, id, start_time: start }],
        ['apple-health-workout-2', { deleted: true, end_time: null, id: deletedId, start_time: start }],
      ])
      expect((await findActivityRowsByExternalIds(user, 'apple_health', [])).size).toBe(0)
    })
  })

  describe('findActivityTrackStatesByExternalIds', () => {
    const line = 'SRID=4326;LINESTRING ZM(18.06 59.33 0 0, 18.07 59.34 0 60, 18.08 59.35 0 120)'

    test('tells each row of the source by its best track, deleted ones included, and leaves unknown ids out', async () => {
      const user = getTestUser()
      const at = (d: number) => new Date(Date.UTC(2026, 4, d, 7))
      const insert = (n: number) =>
        insertActivity(user, {
          activity_type: 'running',
          end_time: new Date(at(n).getTime() + 3600_000),
          external_id: `strava-activity-${n}`,
          source: 'strava',
          start_time: at(n),
        })
      await insert(1)
      const approximate = await insert(2)
      const full = await insert(3)
      const deleted = await insert(4)
      await insertActivity(user, {
        activity_type: 'running',
        external_id: 'strava-activity-5',
        source: 'garmin',
        start_time: at(5),
      })
      await upsertActivityTrack(user, {
        activity_id: approximate,
        ewkt: line,
        full_resolution: false,
        source: 'strava',
      })
      await upsertActivityTrack(user, {
        activity_id: full,
        ewkt: line,
        full_resolution: false,
        source: 'strava',
      })
      await upsertActivityTrack(user, {
        activity_id: full,
        ewkt: line,
        full_resolution: true,
        source: 'garmin',
      })
      await upsertActivityTrack(user, {
        activity_id: deleted,
        ewkt: line,
        full_resolution: false,
        source: 'strava',
      })
      await softDeleteActivityByExternalId(user, 'strava', 'strava-activity-4')

      const states = await findActivityTrackStatesByExternalIds(user, 'strava', [
        'strava-activity-1',
        'strava-activity-2',
        'strava-activity-3',
        'strava-activity-4',
        'strava-activity-5',
      ])

      expect([...states.keys()].sort()).toEqual([
        'strava-activity-1',
        'strava-activity-2',
        'strava-activity-3',
        'strava-activity-4',
      ])
      expect(states.get('strava-activity-1')).toEqual({
        activity_id: expect.any(String),
        deleted: false,
        detail: false,
        end_time: new Date(at(1).getTime() + 3600_000),
        route_checked: false,
        start_time: at(1),
        track: 'none',
      })
      expect(states.get('strava-activity-2')).toMatchObject({
        activity_id: approximate,
        deleted: false,
        track: 'approximate',
      })
      expect(states.get('strava-activity-3')).toMatchObject({
        activity_id: full,
        deleted: false,
        track: 'full',
      })
      expect(states.get('strava-activity-4')).toMatchObject({
        activity_id: deleted,
        deleted: true,
        track: 'approximate',
      })
      expect((await findActivityTrackStatesByExternalIds(user, 'strava', [])).size).toBe(0)
    })

    test('tells whether its detail was read: marked so, or time series of its source inside its window', async () => {
      const user = getTestUser()
      const at = (d: number) => new Date(Date.UTC(2026, 4, d, 7))
      const ids = [1, 2, 3, 4, 5].map((n) => `strava-activity-${n}`)
      const rowIds = []
      for (const [i, externalId] of ids.entries()) {
        rowIds.push(
          await insertActivity(user, {
            activity_type: 'running',
            data: { strava_activity_id: String(i + 1) },
            end_time: new Date(at(i + 1).getTime() + 3600_000),
            external_id: externalId,
            source: 'strava',
            start_time: at(i + 1),
          }),
        )
      }
      await markActivityDetailSynced(user, rowIds[1])
      const heartRate = (day: number, offsetMs: number, source: 'garmin' | 'strava') => ({
        metric: 'heart_rate',
        source,
        time: new Date(at(day).getTime() + offsetMs),
        unit: 'bpm',
        value: 120,
      })
      await insertTimeSeries(user, [
        heartRate(3, 600_000, 'strava'),
        heartRate(4, 600_000, 'garmin'),
        heartRate(5, 3600_000 + 1000, 'strava'),
      ])

      const states = await findActivityTrackStatesByExternalIds(user, 'strava', ids)

      expect(ids.map((id) => states.get(id)?.detail)).toEqual([false, true, true, false, false])
    })

    test('tells whether it is marked route_checked', async () => {
      const user = getTestUser()
      const id = await insertActivity(user, {
        activity_type: 'running',
        external_id: 'strava-activity-1',
        source: 'strava',
        start_time: new Date('2026-05-01T07:00:00Z'),
      })
      await insertActivity(user, {
        activity_type: 'running',
        external_id: 'strava-activity-2',
        source: 'strava',
        start_time: new Date('2026-05-02T07:00:00Z'),
      })
      await mergeActivityData(user, id, { route_checked: true })

      const states = await findActivityTrackStatesByExternalIds(user, 'strava', [
        'strava-activity-1',
        'strava-activity-2',
      ])

      expect(states.get('strava-activity-1')?.route_checked).toBe(true)
      expect(states.get('strava-activity-2')?.route_checked).toBe(false)
    })
  })

  describe('mergeActivityData', () => {
    test("merges keys into the row's data, keeping the others", async () => {
      const user = getTestUser()
      const id = await insertActivity(user, {
        activity_type: 'running',
        data: { distance: 5000, route_checked: false },
        source: 'strava',
        start_time: new Date('2026-05-01T07:00:00Z'),
      })

      await mergeActivityData(user, id, { route_checked: true })

      expect((await getActivityById(user, id))?.data).toEqual({ distance: 5000, route_checked: true })
    })
  })

  describe('findLiveActivityNear', () => {
    test('finds the live row of the source starting closest to the time, within the tolerance', async () => {
      const user = getTestUser()
      const at = (iso: string) => new Date(`2026-05-01T${iso}Z`)
      await insertActivity(user, {
        activity_type: 'running',
        external_id: 'garmin-activity-1',
        source: 'garmin',
        start_time: at('07:00:00'),
      })
      await insertActivity(user, {
        activity_type: 'walking',
        external_id: 'garmin-activity-2',
        source: 'garmin',
        start_time: at('07:01:30'),
      })
      await insertActivity(user, {
        activity_type: 'running',
        external_id: 'garmin-activity-3',
        source: 'garmin',
        start_time: at('07:00:20'),
      })
      await softDeleteActivityByExternalId(user, 'garmin', 'garmin-activity-3')
      await insertActivity(user, {
        activity_type: 'running',
        external_id: 'strava-activity-1',
        source: 'strava',
        start_time: at('07:00:30'),
      })

      expect((await findLiveActivityNear(user, 'garmin', at('07:00:40'), 120_000))?.external_id).toBe(
        'garmin-activity-1',
      )
      expect((await findLiveActivityNear(user, 'garmin', at('07:01:10'), 120_000))?.external_id).toBe(
        'garmin-activity-2',
      )
      expect(await findLiveActivityNear(user, 'garmin', at('07:04:00'), 120_000)).toBeNull()
      expect((await findLiveActivityNear(user, 'strava', at('07:00:00'), 60_000))?.external_id).toBe(
        'strava-activity-1',
      )
    })
  })

  describe('findLiveActivitiesNear', () => {
    test('lists the live rows of the source starting within the tolerance, the closest first', async () => {
      const user = getTestUser()
      const at = (iso: string) => new Date(`2026-05-01T${iso}Z`)
      const store = (
        external_id: string,
        activity_type: string,
        start: string,
        source: Activity['source'] = 'apple_health',
      ) => insertActivity(user, { activity_type, external_id, source, start_time: at(start) })
      await store('mindful', 'meditation', '07:00:10')
      await store('run', 'running', '06:59:20')
      await store('walk', 'walking', '07:01:30')
      await store('far', 'running', '07:20:00')
      await store('deleted', 'running', '07:00:05')
      await softDeleteActivityByExternalId(user, 'apple_health', 'deleted')
      await store('strava-run', 'running', '07:00:00', 'strava')

      const near = await findLiveActivitiesNear(user, 'apple_health', at('07:00:00'), 120_000)

      expect(near.map((a) => [a.external_id, a.activity_type])).toEqual([
        ['mindful', 'meditation'],
        ['run', 'running'],
        ['walk', 'walking'],
      ])
      expect(await findLiveActivitiesNear(user, 'apple_health', at('08:00:00'), 120_000)).toEqual([])
    })
  })

  describe('findEquivalentActivity within one source', () => {
    const at = (iso: string) => new Date(`2026-05-01T${iso}Z`)
    const run = (source: Activity['source'], external_id: string) =>
      insertActivity(getTestUser(), {
        activity_type: 'running',
        end_time: at('08:00:00'),
        external_id,
        source,
        start_time: at('07:00:00'),
      })
    const session = { activity_type: 'running', end_time: at('08:00:30'), start_time: at('07:00:30') }

    test('finds only the source’s own equivalent, and not one whose id has the prefix', async () => {
      const user = getTestUser()
      await run('garmin', 'garmin-1')
      const scope = { not_external_id_prefix: 'hk-', source: 'apple_health' }
      expect(await findEquivalentActivity(user, session, 60_000, scope)).toBeNull()
      await run('apple_health', 'hk-workout-2')
      expect(await findEquivalentActivity(user, session, 60_000, scope)).toBeNull()

      const exported = await run('apple_health', 'apple-health-workout-abc')
      expect(await findEquivalentActivity(user, session, 60_000, scope)).toEqual({
        id: exported,
        source: 'apple_health',
        start_time: at('07:00:00'),
      })
      expect(
        await findEquivalentActivity(user, session, 60_000, {
          not_external_id_prefix: 'apple-health-',
          source: 'apple_health',
        }),
      ).toMatchObject({ source: 'apple_health' })
    })

    test('a deleted one does not count', async () => {
      const user = getTestUser()
      await run('apple_health', 'apple-health-workout-abc')
      await softDeleteActivityByExternalId(user, 'apple_health', 'apple-health-workout-abc')
      expect(await findEquivalentActivity(user, session, 60_000, { source: 'apple_health' })).toBeNull()
    })
  })

  describe('findEquivalentsInSource', () => {
    const at = (iso: string) => new Date(`2026-05-0${iso}Z`)
    const store = (
      source: Activity['source'],
      external_id: string,
      activity_type: string,
      start: string,
      end: string,
    ) =>
      insertActivity(getTestUser(), {
        activity_type,
        end_time: at(end),
        external_id,
        source,
        start_time: at(start),
      })
    const sleep = (key: string, start: string, end: string) => ({
      activity_type: 'sleep',
      end_time: at(end),
      key,
      kind: 'sleep' as const,
      start_time: at(start),
    })
    const workout = (key: string, activity_type: string, start: string, end: string) => ({
      activity_type,
      end_time: at(end),
      key,
      kind: 'workout' as const,
      start_time: at(start),
    })

    test('a sleep: a live one of the source, without the id prefix, overlapping more than half the shorter', async () => {
      const user = getTestUser()
      await store('apple_health', 'apple-health-sleep-x', 'sleep', '1T22:00:00', '2T06:00:00')
      await store('oura', 'oura-sleep', 'sleep', '2T22:00:00', '3T06:00:00')
      const candidates = [
        sleep('inside', '1T23:00:00', '2T05:00:00'),
        sleep('more-than-half', '2T01:00:00', '2T12:00:00'),
        sleep('less-than-half', '2T03:00:00', '2T12:00:00'),
        sleep('other-source', '2T22:00:00', '3T06:00:00'),
      ]

      expect(await findEquivalentsInSource(user, 'apple_health', 'hk-', candidates)).toEqual(
        new Set(['inside', 'more-than-half']),
      )
      expect(await findEquivalentsInSource(user, 'apple_health', 'apple-health-', candidates)).toEqual(
        new Set(),
      )

      await softDeleteActivityByExternalId(user, 'apple_health', 'apple-health-sleep-x')
      await store('apple_health', 'hk-sleep-0', 'sleep', '1T22:00:00', '2T06:00:00')
      expect(await findEquivalentsInSource(user, 'apple_health', 'hk-', candidates)).toEqual(new Set())
    })

    test('a workout: a live one of the source, without the id prefix, as findEquivalentActivity matches it', async () => {
      const user = getTestUser()
      await store('apple_health', 'apple-health-run', 'running', '1T07:00:00', '1T08:00:00')
      await store('apple_health', 'apple-health-other', 'exercise', '1T10:00:00', '1T11:00:00')
      await store('apple_health', 'hk-workout-9', 'yoga', '1T12:00:00', '1T13:00:00')
      await store('garmin', 'garmin-1', 'walking', '1T14:00:00', '1T15:00:00')
      await store('apple_health', 'apple-health-sleep', 'sleep', '1T16:00:00', '1T17:00:00')

      expect(
        await findEquivalentsInSource(user, 'apple_health', 'hk-', [
          workout('same', 'running', '1T07:00:30', '1T07:59:30'),
          workout('too-far', 'running', '1T07:02:00', '1T08:00:00'),
          workout('other-type', 'walking', '1T07:00:00', '1T08:00:00'),
          workout('generic', 'running', '1T10:00:00', '1T11:00:00'),
          workout('own-prefix', 'yoga', '1T12:00:00', '1T13:00:00'),
          workout('other-source', 'walking', '1T14:00:00', '1T15:00:00'),
          workout('not-a-sleep', 'running', '1T16:00:00', '1T17:00:00'),
        ]),
      ).toEqual(new Set(['same', 'generic']))
      expect(await findEquivalentsInSource(user, 'apple_health', 'hk-', [])).toEqual(new Set())
    })
  })

  describe('softDeleteSourceSleepsInSpan', () => {
    test('soft-deletes only the prefixed sleeps of the source and installation starting in the span, except those kept', async () => {
      const user = getTestUser()
      const at = (iso: string) => new Date(`2026-05-${iso}Z`)
      const store = async (
        source: Activity['source'],
        external_id: string,
        day: string,
        {
          activity_type = 'sleep',
          data = { device_id: 'device-a', installation_hash: 'installation-1' },
        }: { activity_type?: string; data?: Record<string, unknown> } = {},
      ) => {
        await insertActivity(user, {
          activity_type,
          end_time: at(`${day}T06:00:00`),
          external_id,
          source,
          start_time: at(`${day}T00:00:00`),
        })
        await insertRawRecords(user, [
          {
            data,
            external_id,
            recorded_at: at(`${day}T00:00:00`),
            record_type: 'health_bridge_sleep_session',
            source,
          },
        ])
      }
      await store('apple_health', 'hk-sleep-old', '01')
      await store('apple_health', 'hk-sleep-gone', '03')
      await store('apple_health', 'hk-sleep-kept', '04')
      await store('apple_health', 'hk-sleep-paired-before', '04', {
        data: { device_id: 'device-revoked', installation_hash: 'installation-1' },
      })
      await store('apple_health', 'hk-sleep-other-installation', '04', {
        data: { device_id: 'device-b', installation_hash: 'installation-2' },
      })
      await store('apple_health', 'hk-sleep-legacy', '04', { data: { device_id: 'device-a' } })
      await store('apple_health', 'hk-sleep-legacy-other-device', '04', { data: { device_id: 'device-b' } })
      await store('apple_health', 'apple-health-sleep-x', '04')
      await store('apple_health', 'hk-sleep-nap', '04', { activity_type: 'nap' })
      await store('oura', 'hk-sleep-oura', '04')
      await store('apple_health', 'hk-sleep-after', '09')

      expect(
        await softDeleteSourceSleepsInSpan(
          user,
          'apple_health',
          'hk-sleep-',
          { end: at('05T06:00:00'), start: at('03T00:00:00') },
          ['hk-sleep-kept'],
          {
            device_id: 'device-a',
            installation_hash: 'installation-1',
            record_type: 'health_bridge_sleep_session',
          },
        ),
      ).toBe(3)
      const live = await getTestDbClient().query<{ external_id: string }>(
        `SELECT external_id FROM activities WHERE deleted_at IS NULL ORDER BY external_id`,
      )
      expect(live.rows.map((r) => r.external_id)).toEqual([
        'apple-health-sleep-x',
        'hk-sleep-after',
        'hk-sleep-kept',
        'hk-sleep-legacy-other-device',
        'hk-sleep-nap',
        'hk-sleep-old',
        'hk-sleep-other-installation',
        'hk-sleep-oura',
      ])
    })

    test('a sleep deleted this way, or by its external id, is not revived by a later upsert', async () => {
      const user = getTestUser()
      const row = {
        activity_type: 'sleep',
        end_time: new Date('2026-05-03T06:00:00Z'),
        external_id: 'hk-sleep-gone',
        source: 'apple_health' as const,
        start_time: new Date('2026-05-03T00:00:00Z'),
      }
      await insertActivities(user, [row])
      await softDeleteActivityByExternalId(user, 'apple_health', 'hk-sleep-gone')
      await insertActivities(user, [{ ...row, data: { minutes_asleep: 300 } }])
      expect(await findActivityByExternalId(user, 'apple_health', 'hk-sleep-gone')).toBeNull()
    })
  })

  describe('softDeleteActivitiesByExternalIds', () => {
    test('soft-deletes the source’s rows by id, and the rows they superseded show again', async () => {
      const user = getTestUser()
      const at = (iso: string) => new Date(`2026-05-01T${iso}Z`)
      const run = (source: Activity['source'], external_id: string, start: string) => ({
        activity_type: 'running',
        end_time: at('08:30:00'),
        external_id,
        source,
        start_time: at(start),
      })
      await insertActivities(user, [run('health_connect', 'hc-run', '08:00:30')])
      await insertActivities(user, [
        run('apple_health', 'hk-workout-1', '08:00:00'),
        { ...run('apple_health', 'hk-workout-2', '12:00:00'), end_time: at('12:30:00') },
      ])
      const superseded = async () =>
        (
          await getTestDbClient().query<{ external_id: string; superseded: boolean; deleted: boolean }>(
            `SELECT external_id, superseded_by IS NOT NULL AS superseded, deleted_at IS NOT NULL AS deleted
               FROM activities ORDER BY external_id`,
          )
        ).rows.map(
          (r) => `${r.external_id}${r.superseded ? ' superseded' : ''}${r.deleted ? ' deleted' : ''}`,
        )
      expect(await superseded()).toEqual(['hc-run superseded', 'hk-workout-1', 'hk-workout-2'])

      expect(
        await softDeleteActivitiesByExternalIds(user, 'apple_health', ['hk-workout-1', 'hc-run', 'hk-never']),
      ).toBe(1)
      expect(await softDeleteActivitiesByExternalIds(user, 'apple_health', ['hk-workout-1'])).toBe(0)
      expect(await softDeleteActivitiesByExternalIds(user, 'apple_health', [])).toBe(0)
      expect(await superseded()).toEqual(['hc-run', 'hk-workout-1 deleted', 'hk-workout-2'])
    })
  })

  describe('calendar events and their feed', () => {
    const event = (external_id: string, overrides: Partial<Activity> = {}): Activity => ({
      activity_type: 'calendar_event',
      data: { calendar_name: 'Work' },
      end_time: new Date('2026-05-01T10:00:00Z'),
      external_id,
      source: 'calendar',
      start_time: new Date('2026-05-01T09:00:00Z'),
      title: 'Standup',
      ...overrides,
    })
    const stored = async () =>
      (
        await getTestDbClient().query<{ external_id: string; deleted: boolean; data: unknown }>(
          `SELECT external_id, deleted_at IS NOT NULL AS deleted, data FROM activities ORDER BY external_id`,
        )
      ).rows

    test('getLiveCalendarEvents answers only the live rows of that calendar', async () => {
      const user = getTestUser()
      await insertActivities(user, [
        event('work-1'),
        event('work-open', { end_time: undefined }),
        event('work-deleted'),
        event('home-1', { data: { calendar_name: 'Home' } }),
        event('oura-1', { source: 'oura' }),
      ])
      await insertActivities(user, [
        event('no-id', { external_id: undefined, start_time: new Date('2026-05-02T09:00:00Z') }),
      ])
      await softDeleteActivityByExternalId(user, 'calendar', 'work-deleted')

      const live = await getLiveCalendarEvents(user, 'Work')
      expect(live.toSorted((a, b) => a.external_id.localeCompare(b.external_id))).toEqual([
        {
          end_time: new Date('2026-05-01T10:00:00Z'),
          external_id: 'work-1',
          start_time: new Date('2026-05-01T09:00:00Z'),
        },
        { end_time: null, external_id: 'work-open', start_time: new Date('2026-05-01T09:00:00Z') },
      ])
    })

    test('softDeleteCalendarEventsRemovedFromFeed marks the calendar rows it removes, and no others', async () => {
      const user = getTestUser()
      await insertActivities(user, [
        event('gone'),
        event('gone-without-data', { data: undefined }),
        event('kept'),
        event('other-source', { source: 'oura' }),
      ])

      const ids = ['gone', 'gone-without-data', 'other-source', 'never-stored']
      expect(await softDeleteCalendarEventsRemovedFromFeed(user, ids)).toBe(2)
      expect(await softDeleteCalendarEventsRemovedFromFeed(user, ids)).toBe(0)
      expect(await softDeleteCalendarEventsRemovedFromFeed(user, [])).toBe(0)
      expect(await stored()).toEqual([
        { data: { calendar_name: 'Work', removed_from_feed: true }, deleted: true, external_id: 'gone' },
        { data: { removed_from_feed: true }, deleted: true, external_id: 'gone-without-data' },
        { data: { calendar_name: 'Work' }, deleted: false, external_id: 'kept' },
        { data: { calendar_name: 'Work' }, deleted: false, external_id: 'other-source' },
      ])
    })

    test('restoreCalendarEventsBackInFeed brings back what the sync removed, not what the user deleted', async () => {
      const user = getTestUser()
      await insertActivities(user, [event('removed'), event('still-gone'), event('user-deleted')])
      const byUser = await findActivityByExternalId(user, 'calendar', 'user-deleted')
      expect(await deleteActivity(user, byUser!.id!)).toBe(true)
      await softDeleteCalendarEventsRemovedFromFeed(user, ['removed', 'still-gone', 'user-deleted'])

      expect(await restoreCalendarEventsBackInFeed(user, ['removed', 'user-deleted'])).toBe(1)
      expect(await restoreCalendarEventsBackInFeed(user, ['removed', 'user-deleted'])).toBe(0)
      expect(await restoreCalendarEventsBackInFeed(user, [])).toBe(0)
      expect(await stored()).toEqual([
        { data: { calendar_name: 'Work' }, deleted: false, external_id: 'removed' },
        {
          data: { calendar_name: 'Work', removed_from_feed: true },
          deleted: true,
          external_id: 'still-gone',
        },
        { data: { calendar_name: 'Work' }, deleted: true, external_id: 'user-deleted' },
      ])

      await insertActivities(user, [event('removed', { title: 'Standup, moved' })])
      expect((await findActivityByExternalId(user, 'calendar', 'removed'))?.title).toBe('Standup, moved')
    })
  })

  test('an event the user restored by hand and deleted again stays deleted when the feed has it', async () => {
    const user = getTestUser()
    const id = randomUUID()
    await insertActivity(user, {
      activity_type: 'calendar_event',
      data: { calendar_name: 'Work' },
      external_id: 'by-hand',
      id,
      source: 'calendar',
      start_time: new Date('2026-05-01T09:00:00Z'),
    })
    expect(await softDeleteCalendarEventsRemovedFromFeed(user, ['by-hand'])).toBe(1)
    expect(await restoreActivity(user, id)).toBe(true)
    expect((await getActivityById(user, id))?.data).toEqual({ calendar_name: 'Work' })
    expect(await deleteActivity(user, id)).toBe(true)

    expect(await restoreCalendarEventsBackInFeed(user, ['by-hand'])).toBe(0)
  })

  describe('findEquivalentActivity', () => {
    const at = (iso: string) => new Date(`2026-05-01T${iso}Z`)
    const store = (activity: Partial<Activity> & Pick<Activity, 'activity_type' | 'external_id'>) =>
      insertActivity(getTestUser(), {
        end_time: at('08:00:00'),
        source: 'oura',
        start_time: at('07:00:00'),
        ...activity,
      })

    test('finds a live session of any source whose start and end are both within the tolerance', async () => {
      const user = getTestUser()
      const id = await store({ activity_type: 'running', external_id: 'oura-1' })

      expect(
        await findEquivalentActivity(user, {
          activity_type: 'running',
          end_time: at('08:00:50'),
          start_time: at('06:59:20'),
        }),
      ).toEqual({ id, source: 'oura', start_time: at('07:00:00') })
      expect(
        await findEquivalentActivity(user, {
          activity_type: 'running',
          end_time: at('08:01:30'),
          start_time: at('07:00:00'),
        }),
      ).toBeNull()
      expect(
        await findEquivalentActivity(
          user,
          { activity_type: 'running', end_time: at('08:01:30'), start_time: at('07:00:00') },
          120_000,
        ),
      ).toEqual({ id, source: 'oura', start_time: at('07:00:00') })
    })

    test('matches the same type, or a generic workout with any workout, and a sleep only with a sleep', async () => {
      const user = getTestUser()
      const walk = await store({ activity_type: 'walking', external_id: 'oura-walk' })
      const generic = await store({
        activity_type: 'other_workout',
        end_time: at('11:00:00'),
        external_id: 'oura-generic',
        start_time: at('10:00:00'),
      })
      await store({
        activity_type: 'meditation',
        end_time: at('13:00:00'),
        external_id: 'oura-meditation',
        start_time: at('12:00:00'),
      })
      const sleep = await store({
        activity_type: 'sleep',
        end_time: at('22:00:00'),
        external_id: 'oura-sleep',
        start_time: at('20:00:00'),
      })
      const span = (start: string, end: string) => ({ end_time: at(end), start_time: at(start) })

      expect(
        await findEquivalentActivity(user, { activity_type: 'walking', ...span('07:00:00', '08:00:00') }),
      ).toEqual({ id: walk, source: 'oura', start_time: at('07:00:00') })
      expect(
        await findEquivalentActivity(user, { activity_type: 'running', ...span('07:00:00', '08:00:00') }),
      ).toBeNull()
      expect(
        await findEquivalentActivity(user, { activity_type: 'exercise', ...span('07:00:00', '08:00:00') }),
      ).toEqual({ id: walk, source: 'oura', start_time: at('07:00:00') })
      expect(
        await findEquivalentActivity(user, { activity_type: 'yoga', ...span('10:00:00', '11:00:00') }),
      ).toEqual({
        id: generic,
        source: 'oura',
        start_time: at('10:00:00'),
      })
      expect(
        await findEquivalentActivity(user, {
          activity_type: 'other_workout',
          ...span('12:00:00', '13:00:00'),
        }),
      ).toBeNull()
      expect(
        await findEquivalentActivity(user, {
          activity_type: 'other_workout',
          ...span('20:00:00', '22:00:00'),
        }),
      ).toBeNull()
      expect(
        await findEquivalentActivity(user, { activity_type: 'sleep', ...span('20:00:30', '21:59:30') }),
      ).toEqual({
        id: sleep,
        source: 'oura',
        start_time: at('20:00:00'),
      })
    })

    test('ignores a deleted session and prefers the closest of several', async () => {
      const user = getTestUser()
      await store({ activity_type: 'running', external_id: 'oura-deleted' })
      await softDeleteActivityByExternalId(user, 'oura', 'oura-deleted')
      expect(
        await findEquivalentActivity(user, {
          activity_type: 'running',
          end_time: at('08:00:00'),
          start_time: at('07:00:00'),
        }),
      ).toBeNull()

      await store({
        activity_type: 'running',
        end_time: at('08:00:40'),
        external_id: 'strava-1',
        source: 'strava',
      })
      const closest = await store({
        activity_type: 'running',
        end_time: at('08:00:10'),
        external_id: 'garmin-1',
        source: 'garmin',
      })
      expect(
        await findEquivalentActivity(user, {
          activity_type: 'running',
          end_time: at('08:00:00'),
          start_time: at('07:00:00'),
        }),
      ).toEqual({ id: closest, source: 'garmin', start_time: at('07:00:00') })
    })
  })

  describe('softDeleteActivityByExternalId', () => {
    test('leaves a tombstone a re-delivered record cannot resurrect', async () => {
      const user = getTestUser()
      const id = await insertActivity(user, {
        activity_type: 'strength_training',
        data: { set_count: 3 },
        external_id: 'gravl-workout-tombstone',
        source: 'gravl',
        start_time: new Date('2026-09-04T05:16:21Z'),
        title: 'External round-trip',
      })

      expect(await softDeleteActivityByExternalId(user, 'gravl', 'gravl-workout-tombstone')).toBe(true)
      expect(await findActivityByExternalId(user, 'gravl', 'gravl-workout-tombstone')).toBeNull()
      expect(await softDeleteActivityByExternalId(user, 'gravl', 'gravl-workout-tombstone')).toBe(false)

      await insertActivity(user, {
        activity_type: 'exercise',
        external_id: 'gravl-workout-tombstone',
        source: 'gravl',
        start_time: new Date('2026-09-04T05:16:21Z'),
        title: 'Re-delivered',
      })

      expect(await findActivityByExternalId(user, 'gravl', 'gravl-workout-tombstone')).toBeNull()
      expect(await getActivityById(user, id)).toBeNull()

      const tombstone = await getActivityById(user, id, true)
      expect(tombstone).toMatchObject({ activity_type: 'strength_training', title: 'External round-trip' })
      expect(tombstone?.deleted_at).toBeInstanceOf(Date)
    })
  })

  describe('softDeleteSourceActivitiesAt', () => {
    test('removes the live rows of the source without an external id at that start, of the types given, for good', async () => {
      const user = getTestUser()
      const start = new Date('2026-04-19T23:00:00Z')
      const at = (
        source: Activity['source'],
        activity_type: string,
        startTime = start,
        external_id?: string,
      ) =>
        insertActivity(user, {
          activity_type,
          end_time: new Date(startTime.getTime() + 8 * 3600_000),
          external_id,
          source,
          start_time: startTime,
        })
      const sleep = await at('oura', 'sleep')
      const otherType = await at('oura', 'exercise')
      const otherSource = await at('garmin', 'sleep')
      const otherStart = await at('oura', 'sleep', new Date('2026-04-18T23:00:00Z'))
      const withId = await at('oura', 'nap', start, 'oura-nap-1')

      expect(await softDeleteSourceActivitiesAt(user, 'oura', start, ['sleep', 'nap'])).toBe(1)

      expect(await getActivityById(user, sleep)).toBeNull()
      for (const id of [otherType, otherSource, otherStart, withId]) {
        expect(await getActivityById(user, id)).not.toBeNull()
      }

      await at('oura', 'sleep')
      expect(await getActivityById(user, sleep)).toBeNull()
      expect(await softDeleteSourceActivitiesAt(user, 'oura', start, ['sleep'])).toBe(0)
    })
  })

  describe('softDeleteActivitiesCoveredBy', () => {
    const visitAt = (
      external_id: string,
      start: string,
      end: string,
      source: Activity['source'] = 'location-detection',
    ) =>
      insertActivity(getTestUser(), {
        activity_type: 'location_visit',
        end_time: new Date(`2026-04-19T${end}:00Z`),
        external_id,
        source,
        start_time: new Date(`2026-04-19T${start}:00Z`),
      })
    const covering = [{ external_id: 'locvisit_home_1', external_id_prefix: 'locvisit_home_' }]

    test('removes the rows of the same prefix inside a covering row, for good', async () => {
      const user = getTestUser()
      const full = await visitAt('locvisit_home_1', '08:00', '20:00')
      const inside = await visitAt('locvisit_home_2', '10:00', '15:00')
      const atEnd = await visitAt('locvisit_home_3', '12:00', '20:00')
      const overhanging = await visitAt('locvisit_home_4', '19:00', '21:00')
      const otherPlace = await visitAt('locvisit_home2_5', '10:00', '15:00')
      const otherSource = await visitAt('locvisit_home_6', '10:00', '15:00', 'manual')

      expect(await softDeleteActivitiesCoveredBy(user, 'location-detection', covering)).toBe(2)

      expect(await getActivityById(user, inside)).toBeNull()
      expect(await getActivityById(user, atEnd)).toBeNull()
      for (const id of [full, overhanging, otherPlace, otherSource]) {
        expect(await getActivityById(user, id)).not.toBeNull()
      }

      await visitAt('locvisit_home_2', '10:00', '15:00')
      expect(await getActivityById(user, inside)).toBeNull()
    })

    test('a covering row that is deleted removes nothing', async () => {
      const user = getTestUser()
      const full = await visitAt('locvisit_home_1', '08:00', '20:00')
      const inside = await visitAt('locvisit_home_2', '10:00', '15:00')
      await deleteActivity(user, full)

      expect(await softDeleteActivitiesCoveredBy(user, 'location-detection', covering)).toBe(0)
      expect(await getActivityById(user, inside)).not.toBeNull()
    })

    test('nothing to cover removes nothing', async () => {
      expect(await softDeleteActivitiesCoveredBy(getTestUser(), 'location-detection', [])).toBe(0)
    })
  })

  describe('restoreEmptyImportTombstone', () => {
    const tombstoned = async (user: string, externalId: string, data: Record<string, unknown>) => {
      const id = await insertActivity(user, {
        activity_type: 'strength_training',
        data,
        external_id: externalId,
        source: 'gravl',
        start_time: new Date('2026-09-08T07:04:51Z'),
        title: 'Gravl workout',
      })
      await softDeleteActivityByExternalId(user, 'gravl', externalId)
      return id
    }

    test('restores the retracted empty import of a set-less workout', async () => {
      const user = getTestUser()
      const id = await tombstoned(user, 'gravl-workout-empty', { sets: [], workout_type: 'today' })

      expect(await restoreEmptyImportTombstone(user, 'gravl', 'gravl-workout-empty')).toBe(true)
      expect(await findActivityByExternalId(user, 'gravl', 'gravl-workout-empty')).toMatchObject({ id })
      expect(await restoreEmptyImportTombstone(user, 'gravl', 'gravl-workout-empty')).toBe(false)
    })

    test('leaves any other tombstone deleted', async () => {
      const user = getTestUser()
      await tombstoned(user, 'gravl-workout-full', { sets: [{ exercise: 'Bench Press' }] })
      await tombstoned(user, 'gravl-workout-hc', { metadata: { dataOrigin: 'com.liteup.getgains' } })
      await tombstoned(user, 'gravl-workout-hc-legacy', {
        metadata: { dataOrigin: 'com.liteup.getgains' },
        sets: [],
      })

      expect(await restoreEmptyImportTombstone(user, 'gravl', 'gravl-workout-full')).toBe(false)
      expect(await restoreEmptyImportTombstone(user, 'gravl', 'gravl-workout-hc')).toBe(false)
      expect(await restoreEmptyImportTombstone(user, 'gravl', 'gravl-workout-hc-legacy')).toBe(false)
      expect(await findActivityByExternalId(user, 'gravl', 'gravl-workout-full')).toBeNull()
      expect(await findActivityByExternalId(user, 'gravl', 'gravl-workout-hc')).toBeNull()
      expect(await findActivityByExternalId(user, 'gravl', 'gravl-workout-hc-legacy')).toBeNull()
    })

    test('returns false when nothing matches', async () => {
      const user = getTestUser()
      expect(await restoreEmptyImportTombstone(user, 'gravl', 'gravl-workout-unknown')).toBe(false)
    })
  })

  describe('restoreSetlessTombstone', () => {
    const tombstoned = async (user: string, externalId: string, data?: Record<string, unknown>) => {
      const id = await insertActivity(user, {
        activity_type: 'strength_training',
        data,
        external_id: externalId,
        source: 'gravl',
        start_time: new Date('2026-08-30T12:03:00Z'),
        title: 'External Workout',
      })
      await softDeleteActivityByExternalId(user, 'gravl', externalId)
      return id
    }

    test('restores a removed Health Connect copy, whatever else its data holds', async () => {
      const user = getTestUser()
      const hc = await tombstoned(user, 'gravl-workout-ext-hc', {
        metadata: { dataOrigin: 'com.liteup.getgains' },
      })
      const legacy = await tombstoned(user, 'gravl-workout-ext-legacy', {
        metadata: { dataOrigin: 'com.liteup.getgains' },
        sets: [],
      })
      const bare = await tombstoned(user, 'gravl-workout-ext-bare')

      expect(await restoreSetlessTombstone(user, 'gravl', 'gravl-workout-ext-hc')).toBe(true)
      expect(await restoreSetlessTombstone(user, 'gravl', 'gravl-workout-ext-legacy')).toBe(true)
      expect(await restoreSetlessTombstone(user, 'gravl', 'gravl-workout-ext-bare')).toBe(true)
      expect(await findActivityByExternalId(user, 'gravl', 'gravl-workout-ext-hc')).toMatchObject({ id: hc })
      expect(await findActivityByExternalId(user, 'gravl', 'gravl-workout-ext-legacy')).toMatchObject({
        id: legacy,
      })
      expect(await findActivityByExternalId(user, 'gravl', 'gravl-workout-ext-bare')).toMatchObject({
        id: bare,
      })
      expect(await restoreSetlessTombstone(user, 'gravl', 'gravl-workout-ext-hc')).toBe(false)
    })

    test('leaves a tombstone that carries sets deleted', async () => {
      const user = getTestUser()
      await tombstoned(user, 'gravl-workout-ext-full', { sets: [{ exercise: 'Bench Press' }] })

      expect(await restoreSetlessTombstone(user, 'gravl', 'gravl-workout-ext-full')).toBe(false)
      expect(await findActivityByExternalId(user, 'gravl', 'gravl-workout-ext-full')).toBeNull()
    })

    test('touches neither a live row nor another source', async () => {
      const user = getTestUser()
      await insertActivity(user, {
        activity_type: 'strength_training',
        external_id: 'gravl-workout-ext-live',
        source: 'gravl',
        start_time: new Date('2026-08-30T12:03:00Z'),
        title: 'Live',
      })
      await tombstoned(user, 'gravl-workout-ext-other')

      expect(await restoreSetlessTombstone(user, 'gravl', 'gravl-workout-ext-live')).toBe(false)
      expect(await restoreSetlessTombstone(user, 'garmin', 'gravl-workout-ext-other')).toBe(false)
      expect(await restoreSetlessTombstone(user, 'gravl', 'gravl-workout-ext-unknown')).toBe(false)
    })
  })

  describe('findDeletedActivityByExternalId', () => {
    test('finds only a tombstoned row, telling a removal apart from a never-seen record', async () => {
      const user = getTestUser()
      const id = await insertActivity(user, {
        activity_type: 'strength_training',
        external_id: 'gravl-workout-deleted-lookup',
        source: 'gravl',
        start_time: new Date('2026-09-05T05:16:21Z'),
        title: 'External round-trip',
      })

      expect(await findDeletedActivityByExternalId(user, 'gravl', 'gravl-workout-deleted-lookup')).toBeNull()

      expect(await softDeleteActivityByExternalId(user, 'gravl', 'gravl-workout-deleted-lookup')).toBe(true)

      const tombstone = await findDeletedActivityByExternalId(user, 'gravl', 'gravl-workout-deleted-lookup')
      expect(tombstone?.id).toBe(id)
      expect(tombstone?.deleted_at).toBeInstanceOf(Date)

      expect(await findDeletedActivityByExternalId(user, 'garmin', 'gravl-workout-deleted-lookup')).toBeNull()
      expect(await findDeletedActivityByExternalId(user, 'gravl', 'gravl-workout-never-seen')).toBeNull()
    })
  })

  describe('getGarminActivitiesNeedingSets', () => {
    const garminStrength = (n: number, overrides: Partial<Activity> = {}): Activity => ({
      activity_type: 'strength_training',
      data: { garmin_activity_id: 1000 + n },
      external_id: `garmin-sets-${n}`,
      source: 'garmin',
      start_time: new Date(`2026-10-${String(n).padStart(2, '0')}T07:00:00Z`),
      title: `Strength ${n}`,
      ...overrides,
    })

    test('picks only Garmin strength rows with a Garmin activity id, newest first', async () => {
      const user = getTestUser()
      const older = await insertActivity(user, garminStrength(1))
      const newer = await insertActivity(user, garminStrength(2))
      await insertActivity(user, garminStrength(3, { activity_type: 'exercise' }))
      await insertActivity(user, garminStrength(4, { source: 'gravl' }))
      await insertActivity(user, garminStrength(5, { data: { calories: 100 } }))

      const ids = (await getGarminActivitiesNeedingSets(user)).map((a) => a.id)

      expect(ids).toEqual([newer, older])
    })

    test('skips flagged rows unless forceAll, and skips deleted rows', async () => {
      const user = getTestUser()
      const flagged = await insertActivity(user, garminStrength(1))
      await setGarminActivitySets(user, flagged, [])
      const open = await insertActivity(user, garminStrength(2))
      const deleted = await insertActivity(user, garminStrength(3))
      await deleteActivity(user, deleted)

      expect((await getGarminActivitiesNeedingSets(user)).map((a) => a.id)).toEqual([open])
      expect((await getGarminActivitiesNeedingSets(user, { forceAll: true })).map((a) => a.id)).toEqual([
        open,
        flagged,
      ])
    })

    test('honours the limit', async () => {
      const user = getTestUser()
      for (const n of [1, 2, 3]) await insertActivity(user, garminStrength(n))

      const picked = await getGarminActivitiesNeedingSets(user, { limit: 2 })

      expect(picked.map((a) => a.title)).toEqual(['Strength 3', 'Strength 2'])
    })
  })

  describe('setGarminActivitySets', () => {
    const summary: Activity = {
      activity_type: 'strength_training',
      data: { average_hr: 110, garmin_activity_id: 77 },
      external_id: 'garmin-77',
      source: 'garmin',
      start_time: new Date('2026-10-10T07:00:00Z'),
      title: 'Strength',
    }
    const sets = [{ exercise: 'Bench Press', reps: 8, weight: 60 }]

    test('writes the sets, their source and the flag, keeping the other keys', async () => {
      const user = getTestUser()
      const id = await insertActivity(user, summary)

      await setGarminActivitySets(user, id, sets)

      expect((await getActivityById(user, id))?.data).toEqual({
        average_hr: 110,
        garmin_activity_id: 77,
        garmin_sets_synced: true,
        sets,
        sets_source: 'garmin',
      })
    })

    test('with no sets, removes an earlier import and still sets the flag', async () => {
      const user = getTestUser()
      const id = await insertActivity(user, summary)
      await setGarminActivitySets(user, id, sets)

      await setGarminActivitySets(user, id, [])

      expect((await getActivityById(user, id))?.data).toEqual({
        average_hr: 110,
        garmin_activity_id: 77,
        garmin_sets_synced: true,
      })
    })

    test('a later upsert of the summary keeps the sets', async () => {
      const user = getTestUser()
      const id = await insertActivity(user, summary)
      await setGarminActivitySets(user, id, sets)

      await upsertActivity(user, { ...summary, data: { average_hr: 115, garmin_activity_id: 77 } })
      await insertActivity(user, { ...summary, data: { average_hr: 116, garmin_activity_id: 77 } })

      expect((await getActivityById(user, id))?.data).toEqual({
        average_hr: 116,
        garmin_activity_id: 77,
        garmin_sets_synced: true,
        sets,
        sets_source: 'garmin',
      })
    })

    test("replaces the FIT file's sets and clears their origin", async () => {
      const user = getTestUser()
      const id = await insertActivity(user, summary)
      await setGarminActivityFitSets(user, id, [{ exercise: 'Squat', reps: 5 }])

      await setGarminActivitySets(user, id, sets)

      expect((await getActivityById(user, id))?.data).toEqual({
        average_hr: 110,
        garmin_activity_id: 77,
        garmin_sets_synced: true,
        sets,
        sets_source: 'garmin',
      })
    })
  })

  describe('setGarminActivityFitSets', () => {
    const summary: Activity = {
      activity_type: 'strength_training',
      data: { average_hr: 110, garmin_activity_id: 78 },
      external_id: 'garmin-78',
      source: 'garmin',
      start_time: new Date('2026-10-11T07:00:00Z'),
      title: 'Strength',
    }
    const sets = [{ exercise: 'Bench Press', reps: 8, weight: 60 }]

    test('writes the sets, their source and origin on a fresh strength row, without the flag', async () => {
      const user = getTestUser()
      const id = await insertActivity(user, summary)

      expect(await setGarminActivityFitSets(user, id, sets)).toBe(true)

      expect((await getActivityById(user, id))?.data).toEqual({
        average_hr: 110,
        garmin_activity_id: 78,
        garmin_sets_origin: 'fit',
        sets,
        sets_source: 'garmin',
      })
      expect((await getGarminActivitiesNeedingSets(user)).map((a) => a.id)).toEqual([id])
    })

    test('replaces sets an earlier FIT read wrote', async () => {
      const user = getTestUser()
      const id = await insertActivity(user, summary)
      await setGarminActivityFitSets(user, id, [{ exercise: 'Squat', reps: 5 }])

      await setGarminActivityFitSets(user, id, sets)

      expect((await getActivityById(user, id))?.data?.sets).toEqual(sets)
    })

    test("leaves a row the login's reader already wrote", async () => {
      const user = getTestUser()
      const id = await insertActivity(user, summary)
      const fromLogin = [{ exercise: 'Deadlift', reps: 3, weight: 140 }]
      await setGarminActivitySets(user, id, fromLogin)

      expect(await setGarminActivityFitSets(user, id, sets)).toBe(false)

      expect((await getActivityById(user, id))?.data).toEqual({
        average_hr: 110,
        garmin_activity_id: 78,
        garmin_sets_synced: true,
        sets: fromLogin,
        sets_source: 'garmin',
      })
    })

    test('leaves a row that is not strength training', async () => {
      const user = getTestUser()
      const id = await insertActivity(user, { ...summary, activity_type: 'running' })

      expect(await setGarminActivityFitSets(user, id, sets)).toBe(false)

      expect((await getActivityById(user, id))?.data).toEqual({ average_hr: 110, garmin_activity_id: 78 })
    })

    test('an empty list writes nothing', async () => {
      const user = getTestUser()
      const id = await insertActivity(user, summary)

      expect(await setGarminActivityFitSets(user, id, [])).toBe(false)

      expect((await getActivityById(user, id))?.data).toEqual({ average_hr: 110, garmin_activity_id: 78 })
    })
  })

  describe('getDaysSinceActivity', () => {
    const add = (user: string, activity_type: string, start: string) =>
      insertActivity(user, { activity_type, source: 'manual', start_time: new Date(start) })

    test('counts calendar days to the latest occurrence on or before the day', async () => {
      const user = getTestUser()
      await add(user, 'meditation', '2024-03-01T18:00:00Z')
      await add(user, 'meditation', '2024-03-05T18:00:00Z')
      await add(user, 'meditation', '2024-03-12T18:00:00Z')
      await add(user, 'yoga', '2024-03-09T18:00:00Z')

      expect(await getDaysSinceActivity(user, 'meditation', '2024-03-05', 'UTC')).toBe(0)
      expect(await getDaysSinceActivity(user, 'meditation', '2024-03-10', 'UTC')).toBe(5)
      expect(await getDaysSinceActivity(user, 'meditation', '2024-02-28', 'UTC')).toBeUndefined()
      expect(await getDaysSinceActivity(user, 'walking', '2024-03-10', 'UTC')).toBeUndefined()
    })

    test('reads the day boundaries in tz', async () => {
      const user = getTestUser()
      await add(user, 'meditation', '2024-03-05T23:30:00Z')

      expect(await getDaysSinceActivity(user, 'meditation', '2024-03-05', 'UTC')).toBe(0)
      expect(await getDaysSinceActivity(user, 'meditation', '2024-03-05', 'Europe/Stockholm')).toBeUndefined()
      expect(await getDaysSinceActivity(user, 'meditation', '2024-03-06', 'Europe/Stockholm')).toBe(0)
      expect(await getDaysSinceActivity(user, 'meditation', '2024-03-08', 'Europe/Stockholm')).toBe(2)
    })

    test('ignores deleted activities', async () => {
      const user = getTestUser()
      const id = await add(user, 'meditation', '2024-03-05T18:00:00Z')
      await deleteActivity(user, id)

      expect(await getDaysSinceActivity(user, 'meditation', '2024-03-10', 'UTC')).toBeUndefined()
    })
  })
})
