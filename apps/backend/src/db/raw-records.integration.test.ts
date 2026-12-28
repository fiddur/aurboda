import { afterAll, beforeAll, beforeEach, describe, expect, test } from 'vitest'

import { createTableStatements } from '../schema.ts'
import { createUsageRecorder, installUsageRecorder, type UsageRow } from '../services/usage-recorder.ts'
import { cleanTestDb, getTestUser, startTestDb, stopTestDb } from '../test/db-test-helper.ts'
import { query } from './connection.ts'
import {
  deleteRawRecords,
  findRawRecordDataInRange,
  findRawRecordExternalIds,
  getEarliestRawRecordTime,
  getHealthConnectStepRecords,
  getRawDailyTotals,
  getRawRecordsByExternalIds,
  getScrobblePage,
  getScrobbles,
  getScrobbleSpan,
  hasRawRecord,
  insertRawRecord,
  insertRawRecords,
  mergeRawRecords,
  listRawRecordKeysReceivedSince,
  queryRawRecords,
} from './raw-records.ts'

const CONTAINER_TIMEOUT = 120_000

describe('Raw Records Integration Tests', () => {
  beforeAll(async () => {
    await startTestDb()
  }, CONTAINER_TIMEOUT)

  afterAll(async () => {
    await stopTestDb()
  })

  beforeEach(async () => {
    await cleanTestDb()
  })

  describe('first_received_at', () => {
    const record = (external_id: string) => ({
      data: { value: 1 },
      external_id,
      record_type: 'record',
      recorded_at: new Date('2026-02-17T10:05:00Z'),
      source: 'oura' as const,
    })
    const receivedTimes = async () =>
      (
        await query<{ first_received_at: Date | null; received_at: Date }>(
          getTestUser(),
          `SELECT first_received_at, received_at FROM raw_records`,
        )
      ).rows

    test.each([
      ['insertRawRecord', () => insertRawRecord(getTestUser(), record('a'))],
      ['insertRawRecords', () => insertRawRecords(getTestUser(), [record('a')])],
      ['mergeRawRecords', () => mergeRawRecords(getTestUser(), [record('a')])],
    ])('%s sets it once, where received_at follows the last copy', async (_name, insert) => {
      const user = getTestUser()
      await insert()
      const [stored] = await receivedTimes()
      expect(stored.first_received_at).toEqual(stored.received_at)

      const earlier = new Date('2026-02-18T00:00:00Z')
      await query(user, `UPDATE raw_records SET first_received_at = $1, received_at = $1`, [earlier])
      await insert()

      const [again] = await receivedTimes()
      expect(again.first_received_at).toEqual(earlier)
      expect(again.received_at.getTime()).toBeGreaterThan(earlier.getTime())
    })

    test('stays unknown for a row from before the column', async () => {
      const user = getTestUser()
      await insertRawRecord(user, record('a'))
      await query(user, `ALTER TABLE raw_records DROP COLUMN first_received_at`)
      await query(user, createTableStatements.raw_records_first_received_at)

      expect((await receivedTimes())[0].first_received_at).toBeNull()
    })
  })

  describe('getScrobbles', () => {
    test('returns scrobbles within time range', async () => {
      const user = getTestUser()

      await insertRawRecord(user, {
        data: { album: 'Album A', artist: 'Artist A', track: 'Track A' },
        external_id: '1-Track A-Artist A',
        record_type: 'scrobble',
        recorded_at: new Date('2026-02-17T10:05:00Z'),
        source: 'lastfm',
      })
      await insertRawRecord(user, {
        data: { album: 'Album B', artist: 'Artist B', track: 'Track B' },
        external_id: '2-Track B-Artist B',
        record_type: 'scrobble',
        recorded_at: new Date('2026-02-17T10:10:00Z'),
        source: 'lastfm',
      })
      // Outside range
      await insertRawRecord(user, {
        data: { album: 'Album C', artist: 'Artist C', track: 'Track C' },
        external_id: '3-Track C-Artist C',
        record_type: 'scrobble',
        recorded_at: new Date('2026-02-17T11:00:00Z'),
        source: 'lastfm',
      })

      const result = await getScrobbles(
        user,
        new Date('2026-02-17T10:00:00Z'),
        new Date('2026-02-17T10:15:00Z'),
      )

      expect(result).toHaveLength(2)
      expect(result[0].track).toBe('Track A')
      expect(result[0].artist).toBe('Artist A')
      expect(result[0].album).toBe('Album A')
      expect(result[1].track).toBe('Track B')
    })

    test('returns empty array when no scrobbles in range', async () => {
      const user = getTestUser()
      const result = await getScrobbles(
        user,
        new Date('2026-02-17T10:00:00Z'),
        new Date('2026-02-17T11:00:00Z'),
      )
      expect(result).toEqual([])
    })

    test('only returns lastfm scrobbles, not other raw records', async () => {
      const user = getTestUser()

      await insertRawRecord(user, {
        data: { album: 'Album', artist: 'Artist', track: 'Track' },
        external_id: '1-Track-Artist',
        record_type: 'scrobble',
        recorded_at: new Date('2026-02-17T10:05:00Z'),
        source: 'lastfm',
      })
      await insertRawRecord(user, {
        data: { some: 'data' },
        external_id: 'other-record',
        record_type: 'heartrate',
        recorded_at: new Date('2026-02-17T10:05:00Z'),
        source: 'health_connect',
      })

      const result = await getScrobbles(
        user,
        new Date('2026-02-17T10:00:00Z'),
        new Date('2026-02-17T11:00:00Z'),
      )
      expect(result).toHaveLength(1)
      expect(result[0].track).toBe('Track')
    })

    test('returns results ordered by recorded_at ascending', async () => {
      const user = getTestUser()

      await insertRawRecord(user, {
        data: { album: '', artist: 'A', track: 'Second' },
        external_id: '2-Second-A',
        record_type: 'scrobble',
        recorded_at: new Date('2026-02-17T10:10:00Z'),
        source: 'lastfm',
      })
      await insertRawRecord(user, {
        data: { album: '', artist: 'A', track: 'First' },
        external_id: '1-First-A',
        record_type: 'scrobble',
        recorded_at: new Date('2026-02-17T10:05:00Z'),
        source: 'lastfm',
      })

      const result = await getScrobbles(
        user,
        new Date('2026-02-17T10:00:00Z'),
        new Date('2026-02-17T11:00:00Z'),
      )
      expect(result[0].track).toBe('First')
      expect(result[1].track).toBe('Second')
    })
  })

  describe('getScrobblePage and getScrobbleSpan', () => {
    const minute = (m: number) => new Date(Date.UTC(2026, 1, 17, 10, m))

    const insertPlays = async (user: string, minutes: number[]) => {
      for (const m of minutes) {
        await insertRawRecord(user, {
          data: { artist: 'Artist', track: `Track ${m}` },
          external_id: `${m}-Track-Artist`,
          record_type: 'scrobble',
          recorded_at: minute(m),
          source: 'lastfm',
        })
      }
      await insertRawRecord(user, {
        data: { artist: 'Artist', track: 'Not a scrobble' },
        external_id: 'loved-1',
        record_type: 'loved',
        recorded_at: minute(30),
        source: 'lastfm',
      })
      await insertRawRecord(user, {
        data: { some: 'data' },
        external_id: 'hr-1',
        record_type: 'heartrate',
        recorded_at: minute(31),
        source: 'health_connect',
      })
    }

    const tracks = (rows: { data: Record<string, unknown> }[]) => rows.map((row) => row.data.track)

    test('without bounds, the newest plays first', async () => {
      const user = getTestUser()
      await insertPlays(user, [1, 2, 3, 4, 5])

      const rows = await getScrobblePage(user, { count: 3 })

      expect(tracks(rows)).toEqual(['Track 5', 'Track 4', 'Track 3'])
      expect(rows[0]?.recorded_at).toEqual(minute(5))
      expect(rows[0]?.received_at).toBeInstanceOf(Date)
    })

    test('max_ts is exclusive, newest first below it', async () => {
      const user = getTestUser()
      await insertPlays(user, [1, 2, 3, 4, 5])

      expect(tracks(await getScrobblePage(user, { count: 2, maxTs: minute(4) }))).toEqual([
        'Track 3',
        'Track 2',
      ])
    })

    test('min_ts alone gives the plays right after it, newest first', async () => {
      const user = getTestUser()
      await insertPlays(user, [1, 2, 3, 4, 5])

      expect(tracks(await getScrobblePage(user, { count: 2, minTs: minute(2) }))).toEqual([
        'Track 4',
        'Track 3',
      ])
    })

    test('both bounds are exclusive', async () => {
      const user = getTestUser()
      await insertPlays(user, [1, 2, 3, 4, 5])

      expect(tracks(await getScrobblePage(user, { count: 10, maxTs: minute(5), minTs: minute(1) }))).toEqual([
        'Track 4',
        'Track 3',
        'Track 2',
      ])
    })

    test('a user with no scrobbles has an empty page and span', async () => {
      const user = getTestUser()

      expect(await getScrobblePage(user, { count: 25 })).toEqual([])
      expect(await getScrobbleSpan(user)).toEqual({ count: 0, latest: null, oldest: null })
    })

    test('the span counts scrobbles only, with the oldest and newest', async () => {
      const user = getTestUser()
      await insertPlays(user, [3, 1, 7])

      expect(await getScrobbleSpan(user)).toEqual({ count: 3, latest: minute(7), oldest: minute(1) })
    })
  })

  describe('queryRawRecords', () => {
    const seed = async (user: string) => {
      await insertRawRecord(user, {
        data: { dailyNapDTOS: null, key: 'v1' },
        external_id: 'garmin-sleep-2026-02-17',
        record_type: 'garmin_sleep',
        recorded_at: new Date('2026-02-17T12:00:00Z'),
        source: 'garmin',
      })
      await insertRawRecord(user, {
        data: { calendarDate: '2026-02-18' },
        external_id: 'garmin-sleep-2026-02-18',
        record_type: 'garmin_sleep',
        recorded_at: new Date('2026-02-18T12:00:00Z'),
        source: 'garmin',
      })
      await insertRawRecord(user, {
        data: { calendarDate: '2026-02-17' },
        external_id: 'garmin-hrv-2026-02-17',
        record_type: 'garmin_hrv',
        recorded_at: new Date('2026-02-17T12:00:00Z'),
        source: 'garmin',
      })
      await insertRawRecord(user, {
        data: { album: 'A', artist: 'B', track: 'T' },
        external_id: 'lastfm-1',
        record_type: 'scrobble',
        recorded_at: new Date('2026-02-17T12:00:00Z'),
        source: 'lastfm',
      })
    }

    test('filters by source + record_type + date range, newest first', async () => {
      const user = getTestUser()
      await seed(user)

      const { rows, total } = await queryRawRecords(user, {
        end: new Date('2026-02-18T00:00:00Z'),
        record_type: 'garmin_sleep',
        source: 'garmin',
        start: new Date('2026-02-17T00:00:00Z'),
      })

      expect(total).toBe(1)
      expect(rows).toHaveLength(1)
      expect(rows[0].external_id).toBe('garmin-sleep-2026-02-17')
      expect(rows[0].data).toMatchObject({ key: 'v1' })
    })

    test('orders by recorded_at DESC', async () => {
      const user = getTestUser()
      await seed(user)

      const { rows } = await queryRawRecords(user, { source: 'garmin', record_type: 'garmin_sleep' })
      expect(rows.map((r) => r.external_id)).toEqual(['garmin-sleep-2026-02-18', 'garmin-sleep-2026-02-17'])
    })

    test('filters by external_id', async () => {
      const user = getTestUser()
      await seed(user)

      const { rows } = await queryRawRecords(user, { external_id: 'garmin-hrv-2026-02-17' })
      expect(rows).toHaveLength(1)
      expect(rows[0].record_type).toBe('garmin_hrv')
    })

    test('applies limit and offset and returns total unchanged', async () => {
      const user = getTestUser()
      await seed(user)

      const first = await queryRawRecords(user, { limit: 2, offset: 0 })
      const second = await queryRawRecords(user, { limit: 2, offset: 2 })

      expect(first.total).toBe(4)
      expect(second.total).toBe(4)
      expect(first.rows).toHaveLength(2)
      expect(second.rows).toHaveLength(2)
      // Pages don't overlap
      const ids = new Set(first.rows.map((r) => r.id))
      for (const row of second.rows) expect(ids.has(row.id)).toBe(false)
    })

    test('end bound is exclusive, start bound is inclusive', async () => {
      const user = getTestUser()
      await seed(user)

      const { rows } = await queryRawRecords(user, {
        end: new Date('2026-02-17T12:00:00Z'),
        start: new Date('2026-02-17T12:00:00Z'),
      })
      expect(rows).toEqual([])
    })
  })

  describe('insertRawRecords', () => {
    test('dedupes a batch sharing (source, record_type, external_id) — no 21000', async () => {
      const user = getTestUser()

      // Two copies of the same ExerciseSessionRecord (same external_id) in one
      // batch — the un-deduped upsert would raise 21000. Last write wins.
      await expect(
        insertRawRecords(user, [
          {
            data: { title: 'First' },
            external_id: 'dup-1',
            record_type: 'ExerciseSessionRecord',
            recorded_at: new Date('2026-04-01T10:00:00Z'),
            source: 'health_connect',
          },
          {
            data: { title: 'Second' },
            external_id: 'dup-1',
            record_type: 'ExerciseSessionRecord',
            recorded_at: new Date('2026-04-01T10:00:00Z'),
            source: 'health_connect',
          },
        ]),
      ).resolves.not.toThrow()

      const { rows, total } = await queryRawRecords(user, {
        record_type: 'ExerciseSessionRecord',
        source: 'health_connect',
      })
      expect(total).toBe(1)
      expect(rows[0].data).toEqual({ title: 'Second' })
    })

    test('keeps multiple rows with NULL external_id (they do not collide)', async () => {
      const user = getTestUser()

      await insertRawRecords(user, [
        {
          data: { n: 1 },
          record_type: 'StepsRecord',
          recorded_at: new Date('2026-04-02T10:00:00Z'),
          source: 'health_connect',
        },
        {
          data: { n: 2 },
          record_type: 'StepsRecord',
          recorded_at: new Date('2026-04-02T10:05:00Z'),
          source: 'health_connect',
        },
      ])

      const { total } = await queryRawRecords(user, {
        record_type: 'StepsRecord',
        source: 'health_connect',
      })
      expect(total).toBe(2)
    })
  })

  describe('mergeRawRecords', () => {
    test('merges into the stored record and never empties a field', async () => {
      const user = getTestUser()
      const play = {
        external_id: 'merge-1',
        record_type: 'scrobble',
        recorded_at: new Date('2026-04-03T10:00:00Z'),
        source: 'lastfm' as const,
      }
      await mergeRawRecords(user, [{ ...play, data: { album: 'A', artist: 'X', track: 'T' } }])
      await mergeRawRecords(user, [{ ...play, data: { album: '', artist: 'X', mbid: 'm', track: 'T' } }])

      const { rows, total } = await queryRawRecords(user, { record_type: 'scrobble', source: 'lastfm' })
      expect(total).toBe(1)
      expect(rows[0].data).toEqual({ album: 'A', artist: 'X', mbid: 'm', track: 'T' })
    })

    test('inserts every record without an external_id', async () => {
      const user = getTestUser()
      await mergeRawRecords(user, [
        {
          data: { n: 1, note: '' },
          record_type: 'StepsRecord',
          recorded_at: new Date('2026-04-04T10:00:00Z'),
          source: 'health_connect',
        },
        {
          data: { n: 2 },
          record_type: 'StepsRecord',
          recorded_at: new Date('2026-04-04T10:05:00Z'),
          source: 'health_connect',
        },
      ])

      const { rows, total } = await queryRawRecords(user, {
        record_type: 'StepsRecord',
        source: 'health_connect',
      })
      expect(total).toBe(2)
      expect(rows.map((r) => r.data).toSorted((a, b) => Number(a.n) - Number(b.n))).toEqual([
        { n: 1 },
        { n: 2 },
      ])
    })
  })

  describe('hasRawRecord', () => {
    test('finds a record by source, type and external id only', async () => {
      const user = getTestUser()
      await insertRawRecord(user, {
        data: { a: 1 },
        external_id: 'garmin-activity-detail-1',
        record_type: 'garmin_activity_detail',
        recorded_at: new Date('2026-02-17T10:05:00Z'),
        source: 'garmin',
      })

      expect(await hasRawRecord(user, 'garmin', 'garmin_activity_detail', 'garmin-activity-detail-1')).toBe(
        true,
      )
      expect(await hasRawRecord(user, 'garmin', 'garmin_activity_detail', 'garmin-activity-detail-2')).toBe(
        false,
      )
      expect(await hasRawRecord(user, 'garmin', 'garmin_activity_fit', 'garmin-activity-detail-1')).toBe(
        false,
      )
      expect(await hasRawRecord(user, 'strava', 'garmin_activity_detail', 'garmin-activity-detail-1')).toBe(
        false,
      )
    })
  })

  describe('getRawRecordsByExternalIds', () => {
    test('answers the data of the found records of one type by external id', async () => {
      const user = getTestUser()
      const at = new Date('2026-11-16T12:00:00Z')
      await insertRawRecords(user, [
        {
          data: { n: 1 },
          external_id: 'a',
          record_type: 'garmin_push_dailies',
          recorded_at: at,
          source: 'garmin',
        },
        {
          data: { n: 2 },
          external_id: 'b',
          record_type: 'garmin_push_dailies',
          recorded_at: at,
          source: 'garmin',
        },
        {
          data: { n: 3 },
          external_id: 'a',
          record_type: 'garmin_push_sleeps',
          recorded_at: at,
          source: 'garmin',
        },
        {
          data: { n: 4 },
          external_id: 'a',
          record_type: 'garmin_push_dailies',
          recorded_at: at,
          source: 'oura',
        },
      ])

      const found = await getRawRecordsByExternalIds(user, 'garmin', 'garmin_push_dailies', ['a', 'missing'])
      expect([...found]).toEqual([['a', { n: 1 }]])
      expect(await getRawRecordsByExternalIds(user, 'garmin', 'garmin_push_dailies', [])).toEqual(new Map())
    })
  })

  describe('getRawDailyTotals', () => {
    test('answers the data of the records of those types and calendar days, the latest received first', async () => {
      const user = getTestUser()
      const at = new Date('2026-11-16T00:00:00Z')
      const daily = (externalId: string, typeCode: string, day: string, value: number) => ({
        data: { metadata: { calendar_day: day }, type_code: typeCode, value },
        external_id: externalId,
        record_type: 'health_bridge_daily',
        recorded_at: at,
        source: 'apple_health' as const,
      })
      await insertRawRecords(user, [
        daily('energy-16', 'energy', '2026-11-16', 500),
        daily('basal-16', 'basal_energy', '2026-11-16', 1700),
        daily('steps-16', 'steps', '2026-11-16', 9000),
        daily('energy-15', 'energy', '2026-11-15', 400),
        { ...daily('other-type', 'energy', '2026-11-16', 1), record_type: 'health_bridge_sample' },
      ])
      await query(
        user,
        `UPDATE raw_records SET received_at = NOW() - INTERVAL '1 hour' WHERE external_id = 'energy-16'`,
      )

      const found = await getRawDailyTotals(
        user,
        'apple_health',
        'health_bridge_daily',
        ['energy', 'basal_energy'],
        ['2026-11-16'],
      )
      expect(found.map((d) => d.value)).toEqual([1700, 500])
      expect(await getRawDailyTotals(user, 'apple_health', 'health_bridge_daily', ['energy'], [])).toEqual([])
    })
  })

  describe('deleteRawRecords', () => {
    test('deletes only the records of the source and type with those external ids', async () => {
      const user = getTestUser()
      const at = new Date('2026-11-16T12:00:00Z')
      const record = (source: 'apple_health' | 'garmin', record_type: string, external_id: string) => ({
        data: {},
        external_id,
        record_type,
        recorded_at: at,
        source,
      })
      await insertRawRecords(user, [
        record('apple_health', 'health_bridge_sample', 'hk-a'),
        record('apple_health', 'health_bridge_sample', 'hk-b'),
        record('apple_health', 'health_bridge_daily', 'hk-a'),
        record('garmin', 'health_bridge_sample', 'hk-a'),
      ])

      expect(
        await deleteRawRecords(user, 'apple_health', 'health_bridge_sample', ['hk-a', 'hk-missing']),
      ).toBe(1)
      expect(await deleteRawRecords(user, 'apple_health', 'health_bridge_sample', [])).toBe(0)
      const left = await queryRawRecords(user, { limit: 10 })
      expect(left.rows.map((r) => `${r.source} ${r.record_type} ${r.external_id}`).toSorted()).toEqual([
        'apple_health health_bridge_daily hk-a',
        'apple_health health_bridge_sample hk-b',
        'garmin health_bridge_sample hk-a',
      ])
    })
  })

  describe('getEarliestRawRecordTime', () => {
    test("answers the source's oldest record of any type, and null for a source without any", async () => {
      const user = getTestUser()
      const raw = (
        record_type: string,
        external_id: string,
        iso: string,
        source: 'oura' | 'lastfm' = 'oura',
      ) =>
        insertRawRecord(user, {
          data: {},
          external_id,
          record_type,
          recorded_at: new Date(iso),
          source,
        })
      await raw('daily_sleep', 'ds-1', '2021-05-02T00:00:00Z')
      await raw('sleep', 'sl-1', '2019-07-01T22:00:00Z')
      await raw('scrobble', 'sc-1', '2010-01-01T00:00:00Z', 'lastfm')

      expect(await getEarliestRawRecordTime(user, 'oura')).toEqual(new Date('2019-07-01T22:00:00Z'))
      expect(await getEarliestRawRecordTime(user, 'garmin')).toBeNull()
    })
  })

  describe('findRawRecordExternalIds', () => {
    test('answers which external ids have a record of the source and type', async () => {
      const user = getTestUser()
      const at = new Date('2026-11-16T12:00:00Z')
      await insertRawRecords(user, [
        { data: {}, external_id: 'a', record_type: 'garmin_sleep', recorded_at: at, source: 'garmin' },
        {
          data: {},
          external_id: 'b',
          record_type: 'garmin_daily_summary',
          recorded_at: at,
          source: 'garmin',
        },
        { data: {}, external_id: 'c', record_type: 'garmin_sleep', recorded_at: at, source: 'oura' },
      ])

      expect(await findRawRecordExternalIds(user, 'garmin', 'garmin_sleep', ['a', 'b', 'c', 'd'])).toEqual(
        new Set(['a']),
      )
      expect(await findRawRecordExternalIds(user, 'garmin', 'garmin_sleep', [])).toEqual(new Set())
    })
  })

  describe('findRawRecordDataInRange', () => {
    test('returns the data of the source and type recorded in the half-open range, oldest first', async () => {
      const user = getTestUser()
      const record = (
        external_id: string,
        at: string,
        record_type = 'garmin_push_dailies',
        source: 'garmin' | 'oura' = 'garmin',
      ) => ({
        data: { name: external_id },
        external_id,
        record_type,
        recorded_at: new Date(at),
        source,
      })
      await insertRawRecords(user, [
        record('later', '2026-11-16T12:00:00Z'),
        record('first', '2026-11-15T00:00:00Z'),
        record('at-end', '2026-11-17T00:00:00Z'),
        record('before', '2026-11-14T23:59:59Z'),
        record('other-type', '2026-11-16T00:00:00Z', 'garmin_push_stress_details'),
        record('other-source', '2026-11-16T00:00:00Z', 'garmin_push_dailies', 'oura'),
      ])

      expect(
        await findRawRecordDataInRange(
          user,
          'garmin',
          'garmin_push_dailies',
          new Date('2026-11-15T00:00:00Z'),
          new Date('2026-11-17T00:00:00Z'),
        ),
      ).toEqual([{ name: 'first' }, { name: 'later' }])
    })
  })

  describe('listRawRecordKeysReceivedSince', () => {
    test('lists the keys of a type prefix received since the time, oldest first', async () => {
      const user = getTestUser()
      const at = new Date('2026-11-16T12:00:00Z')
      await insertRawRecords(user, [
        {
          data: {},
          external_id: 'old',
          record_type: 'garmin_push_dailies',
          recorded_at: at,
          source: 'garmin',
        },
        {
          data: {},
          external_id: 'new',
          record_type: 'garmin_push_sleeps',
          recorded_at: at,
          source: 'garmin',
        },
        {
          data: {},
          external_id: 'newer',
          record_type: 'garmin_push_dailies',
          recorded_at: at,
          source: 'garmin',
        },
        { data: {}, external_id: 'pull', record_type: 'garmin_sleep', recorded_at: at, source: 'garmin' },
        {
          data: {},
          external_id: 'look',
          record_type: 'garmin_pushXdailies',
          recorded_at: at,
          source: 'garmin',
        },
        {
          data: {},
          external_id: 'other',
          record_type: 'garmin_push_dailies',
          recorded_at: at,
          source: 'oura',
        },
      ])
      const received = (externalId: string, time: string) =>
        query(user, `UPDATE raw_records SET received_at = $1 WHERE external_id = $2`, [time, externalId])
      await received('old', '2026-11-01T00:00:00Z')
      await received('new', '2026-11-10T00:00:00Z')
      await received('newer', '2026-11-11T00:00:00Z')

      expect(
        await listRawRecordKeysReceivedSince(
          user,
          'garmin',
          'garmin_push_',
          new Date('2026-11-05T00:00:00Z'),
        ),
      ).toEqual([
        { external_id: 'new', record_type: 'garmin_push_sleeps' },
        { external_id: 'newer', record_type: 'garmin_push_dailies' },
      ])
    })
  })

  describe('ingest usage', () => {
    test('records one ingest per source with the rows stored', async () => {
      const user = getTestUser()
      const flushed: UsageRow[] = []
      const recorder = createUsageRecorder({ flush: async (rows) => void flushed.push(...rows) })
      installUsageRecorder(recorder)
      try {
        await insertRawRecords(user, [
          { data: {}, external_id: 'a', record_type: 'Sleep', recorded_at: new Date(), source: 'oura' },
          { data: {}, external_id: 'b', record_type: 'Sleep', recorded_at: new Date(), source: 'oura' },
          { data: {}, external_id: 'c', record_type: 'Hrv', recorded_at: new Date(), source: 'garmin' },
        ])
        await insertRawRecord(user, {
          data: {},
          external_id: 'd',
          record_type: 'Sleep',
          recorded_at: new Date(),
          source: 'oura',
        })
        await insertRawRecords(user, [])
        await recorder.flushNow()
      } finally {
        installUsageRecorder(null)
      }

      expect(flushed.map(({ channel, count, items, kind }) => ({ channel, count, items, kind }))).toEqual([
        { channel: 'oura', count: 2, items: 3, kind: 'ingest' },
        { channel: 'garmin', count: 1, items: 1, kind: 'ingest' },
      ])
    })
  })

  describe('getHealthConnectStepRecords', () => {
    const GARMIN = 'com.garmin.android.apps.connectmobile'
    const start = new Date('2026-11-10T10:00:00Z')
    const end = new Date('2026-11-10T11:00:00Z')

    const stepRecord = (
      id: string,
      from: string,
      to: string,
      count: unknown,
      origin = GARMIN,
      lastModifiedTime = '2026-11-10T12:00:00Z',
    ) => ({
      data: { count, endTime: to, metadata: { dataOrigin: origin, lastModifiedTime }, startTime: from },
      external_id: id,
      record_type: 'StepsRecord',
      recorded_at: new Date(from),
      source: 'health_connect' as const,
    })

    test('returns the origin’s records in the window, with the look-back, in order', async () => {
      const user = getTestUser()
      await insertRawRecords(user, [
        stepRecord('inside', '2026-11-10T10:30:00Z', '2026-11-10T10:31:00Z', 120),
        stepRecord('straddles', '2026-11-10T09:59:00Z', '2026-11-10T10:01:00Z', 80),
        stepRecord('before-ends-early', '2026-11-10T09:10:00Z', '2026-11-10T09:11:00Z', 50),
        stepRecord('too-early', '2026-11-10T08:30:00Z', '2026-11-10T08:31:00Z', 40),
        stepRecord('at-end', '2026-11-10T11:00:00Z', '2026-11-10T11:01:00Z', 30),
        stepRecord(
          'phone',
          '2026-11-10T10:30:00Z',
          '2026-11-10T10:31:00Z',
          99,
          'com.google.android.apps.fitness',
        ),
        {
          data: { count: 10, metadata: { dataOrigin: GARMIN } },
          external_id: 'other-type',
          record_type: 'DistanceRecord',
          recorded_at: new Date('2026-11-10T10:30:00Z'),
          source: 'health_connect' as const,
        },
      ])

      const records = await getHealthConnectStepRecords(user, GARMIN, start, end)

      expect(records).toEqual([
        {
          count: 50,
          end: new Date('2026-11-10T09:11:00Z'),
          modified: new Date('2026-11-10T12:00:00Z'),
          start: new Date('2026-11-10T09:10:00Z'),
        },
        {
          count: 80,
          end: new Date('2026-11-10T10:01:00Z'),
          modified: new Date('2026-11-10T12:00:00Z'),
          start: new Date('2026-11-10T09:59:00Z'),
        },
        {
          count: 120,
          end: new Date('2026-11-10T10:31:00Z'),
          modified: new Date('2026-11-10T12:00:00Z'),
          start: new Date('2026-11-10T10:30:00Z'),
        },
      ])
    })

    test('skips rows whose times or count do not parse', async () => {
      const user = getTestUser()
      await insertRawRecords(user, [
        stepRecord('good', '2026-11-10T10:10:00Z', '2026-11-10T10:11:00Z', 60),
        stepRecord('bad-count', '2026-11-10T10:20:00Z', '2026-11-10T10:21:00Z', 'many'),
        stepRecord('no-count', '2026-11-10T10:25:00Z', '2026-11-10T10:26:00Z', null),
        stepRecord('bad-end', '2026-11-10T10:30:00Z', 'later', 70),
      ])

      const records = await getHealthConnectStepRecords(user, GARMIN, start, end)

      expect(records.map((r) => r.count)).toEqual([60])
    })
  })
})
