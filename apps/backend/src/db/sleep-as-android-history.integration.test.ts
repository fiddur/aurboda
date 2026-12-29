import { afterAll, beforeAll, beforeEach, describe, expect, test } from 'vitest'

import { cleanTestDb, getTestUser, startTestDb, stopTestDb } from '../test/db-test-helper.ts'
import { insertActivity } from './activities/index.ts'
import { query } from './connection.ts'
import { deleteHealthConnectRecords, processHealthConnectBatch } from './health-connect.ts'
import { insertRawRecords } from './raw-records.ts'
import { splitSleepAsAndroidSleepsOnce } from './sleep-as-android-history.ts'

const CONTAINER_TIMEOUT = 120_000
/** Stores 201 nights one by one, which a busy machine does not finish in the default five seconds. */
const PAGED_TIMEOUT = 60_000

const SLEEP_AS_ANDROID = 'com.urbandroid.sleep'
const GOOGLE = 'com.google.android.apps.fitness'
const START = '2026-12-10T21:00:00.500Z'
const EXTERNAL_ID = `sleep-as-android-${Date.parse(START)}`

const stage = (stageType: number, startTime: string, endTime: string) => ({
  endTime,
  stage: stageType,
  startTime,
})

const sleepRecord = (origin: string, id: string, overrides: Record<string, unknown> = {}) => ({
  endTime: '2026-12-11T05:00:00.000Z',
  metadata: {
    clientRecordId: `client-${id}`,
    dataOrigin: origin,
    id,
    lastModifiedTime: '2026-12-11T06:00:00Z',
  },
  stages: [stage(4, START, '2026-12-11T05:00:00.000Z')],
  startTime: START,
  ...(origin === SLEEP_AS_ANDROID ? { notes: '#home', title: 'Sleep as Android' } : { title: 'Sleep' }),
  ...overrides,
})

type SleepRecord = ReturnType<typeof sleepRecord>

const storeRaw = (user: string, records: SleepRecord[]) =>
  insertRawRecords(
    user,
    records.map((data) => ({
      data,
      external_id: data.metadata.id,
      record_type: 'SleepSessionRecord',
      recorded_at: new Date(data.startTime),
      source: 'health_connect' as const,
    })),
  )

/** A `health_connect` row as ingest wrote it before Sleep as Android had a source of its own. */
const oldRow = (user: string, data: SleepRecord, extra: Record<string, unknown> = {}) =>
  insertActivity(user, {
    activity_type: 'sleep',
    data: { ...data, ...extra },
    end_time: new Date(data.endTime),
    source: 'health_connect',
    start_time: new Date(data.startTime),
    title: data.title as string,
  })

const sleeps = async (user: string) =>
  (
    await query(
      user,
      `SELECT id, source, external_id, title, end_time, superseded_by, deleted_at IS NOT NULL AS deleted,
              data->'metadata'->>'dataOrigin' AS origin, data
         FROM activities ORDER BY source DESC, start_time`,
    )
  ).rows

const addNote = (user: string, id: string, source: string | null, content: string) =>
  query(
    user,
    `INSERT INTO notes (entity_type, entity_id, source, content, start_time) VALUES ('activity', $1, $2, $3, NOW())`,
    [id, source, content],
  )

const notesOf = async (user: string, id: string) =>
  (await query(user, `SELECT content FROM notes WHERE entity_id = $1 ORDER BY content`, [id])).rows.map(
    (row) => row.content,
  )

describe('Sleep as Android sleeps', () => {
  beforeAll(async () => {
    await startTestDb()
  }, CONTAINER_TIMEOUT)

  afterAll(async () => {
    await stopTestDb()
  })

  beforeEach(async () => {
    await cleanTestDb()
  })

  describe('from Health Connect', () => {
    const own = sleepRecord(SLEEP_AS_ANDROID, 'own')
    const copy = sleepRecord(GOOGLE, 'copy', { endTime: '2026-12-11T05:30:00.000Z' })

    test.each([
      ['the copy first', [[copy], [own]]],
      ['the copy last', [[own], [copy]]],
      ['both in one batch', [[own, copy]]],
      ['the copy sent again', [[copy], [own], [copy]]],
    ])('and a copy with the same start keep a row each, the session on top: %s', async (_name, batches) => {
      const user = getTestUser()
      for (const batch of batches) {
        expect((await processHealthConnectBatch(user, 'SleepSessionRecord', batch)).arrivals).toEqual([])
      }

      const [session, other, ...rest] = await sleeps(user)
      expect(rest).toEqual([])
      expect(session).toMatchObject({
        end_time: new Date(own.endTime),
        external_id: EXTERNAL_ID,
        origin: SLEEP_AS_ANDROID,
        source: 'sleep_as_android',
        superseded_by: null,
        title: 'Sleep as Android',
      })
      expect(other).toMatchObject({ origin: GOOGLE, source: 'health_connect', superseded_by: session.id })
      expect(await notesOf(user, session.id)).toEqual(['#home'])
    })

    test('is on top of a Withings night that arrives later', async () => {
      const user = getTestUser()
      await processHealthConnectBatch(user, 'SleepSessionRecord', [own])
      await insertActivity(user, {
        activity_type: 'sleep',
        end_time: new Date('2026-12-11T06:00:00Z'),
        external_id: 'withings-sleep-1',
        source: 'withings',
        start_time: new Date('2026-12-10T20:30:00Z'),
      })

      const rows = await sleeps(user)
      const session = rows.find((row) => row.source === 'sleep_as_android')
      expect(session?.superseded_by).toBeNull()
      expect(rows.find((row) => row.source === 'withings')?.superseded_by).toBe(session?.id)
    })

    test.each(['the session', 'the copy'])(
      'is on top of a copy that started before midnight UTC, with %s arriving last',
      async (last) => {
        const user = getTestUser()
        const session = sleepRecord(SLEEP_AS_ANDROID, 'late', { startTime: '2026-12-11T00:10:00.000Z' })
        const early = sleepRecord(GOOGLE, 'early', { startTime: '2026-12-10T23:20:00.000Z' })
        for (const record of last === 'the session' ? [early, session] : [session, early]) {
          await processHealthConnectBatch(user, 'SleepSessionRecord', [record])
        }
        const [onTop, hidden] = await sleeps(user)
        expect(onTop).toMatchObject({ source: 'sleep_as_android', superseded_by: null })
        expect(hidden).toMatchObject({ source: 'health_connect', superseded_by: onTop.id })
      },
    )

    test('has implausible stages taken out, as any Health Connect sleep', async () => {
      const user = getTestUser()
      const deep = sleepRecord(SLEEP_AS_ANDROID, 'deep', {
        stages: [stage(5, START, '2026-12-11T05:00:00.000Z')],
      })
      const { rejected } = await processHealthConnectBatch(user, 'SleepSessionRecord', [deep])
      expect(rejected).toHaveLength(1)
      expect((await sleeps(user))[0]?.data.stages).toEqual([
        expect.objectContaining({ stage: 2, startTime: START }),
      ])
    })

    test('gives way to a copy with sleep phases while it has none, and takes over once it has', async () => {
      const user = getTestUser()
      await processHealthConnectBatch(user, 'SleepSessionRecord', [{ ...own, stages: [] }, copy])
      const [session, other] = await sleeps(user)
      expect(session).toMatchObject({ source: 'sleep_as_android', superseded_by: other.id })
      expect(other).toMatchObject({ origin: GOOGLE, superseded_by: null })

      await processHealthConnectBatch(user, 'SleepSessionRecord', [own])
      const [onTop, hidden] = await sleeps(user)
      expect(onTop).toMatchObject({ source: 'sleep_as_android', superseded_by: null })
      expect(hidden).toMatchObject({ origin: GOOGLE, superseded_by: onTop.id })
    })

    test('goes with its record, and leaves the copy live', async () => {
      const user = getTestUser()
      await processHealthConnectBatch(user, 'SleepSessionRecord', [own, copy])
      await deleteHealthConnectRecords(user, ['own'])
      const rows = await sleeps(user)
      expect(rows).toHaveLength(1)
      expect(rows[0]).toMatchObject({ origin: GOOGLE, superseded_by: null })
    })

    test('stays when an earlier record of the same start is deleted, and goes with the last one', async () => {
      const user = getTestUser()
      const edited = sleepRecord(SLEEP_AS_ANDROID, 'edited', { endTime: '2026-12-11T04:00:00.000Z' })
      await processHealthConnectBatch(user, 'SleepSessionRecord', [own])
      await processHealthConnectBatch(user, 'SleepSessionRecord', [edited])
      await deleteHealthConnectRecords(user, ['own'])
      const rows = await sleeps(user)
      expect(rows).toHaveLength(1)
      expect(rows[0]).toMatchObject({ end_time: new Date(edited.endTime), source: 'sleep_as_android' })

      await deleteHealthConnectRecords(user, ['edited'])
      expect(await sleeps(user)).toEqual([])
    })

    test('stays when the copy is deleted', async () => {
      const user = getTestUser()
      await processHealthConnectBatch(user, 'SleepSessionRecord', [own, copy])
      await deleteHealthConnectRecords(user, ['copy'])
      const rows = await sleeps(user)
      expect(rows).toHaveLength(1)
      expect(rows[0]).toMatchObject({ source: 'sleep_as_android' })
    })
  })

  describe('splitSleepAsAndroidSleepsOnce', () => {
    beforeEach(async () => {
      await query(getTestUser(), `DELETE FROM schema_migrations WHERE name = 'sleep_as_android_source_v1'`)
    })

    test('gives an overwritten row back to its session with its notes, and the copy a row of its own', async () => {
      const user = getTestUser()
      const own = sleepRecord(SLEEP_AS_ANDROID, 'own')
      const copy = sleepRecord(GOOGLE, 'copy', {
        endTime: '2026-12-11T05:30:00.000Z',
        googleOnly: true,
        title: 'Sleep',
      })
      await storeRaw(user, [own, copy])
      const id = await oldRow(user, copy, { _marker: 'kept' })
      await addNote(user, id, 'health_connect', '#home')
      await addNote(user, id, null, 'slept well')

      expect(await splitSleepAsAndroidSleepsOnce(user)).toEqual({
        overwritten: 1,
        sessions: 1,
        skipped: false,
      })

      const [session, other, ...rest] = await sleeps(user)
      expect(rest).toEqual([])
      expect(session).toMatchObject({
        end_time: new Date(own.endTime),
        external_id: EXTERNAL_ID,
        id,
        origin: SLEEP_AS_ANDROID,
        source: 'sleep_as_android',
        superseded_by: null,
        title: 'Sleep as Android',
      })
      expect(session.data._marker).toBe('kept')
      expect(session.data).not.toHaveProperty('googleOnly')
      expect(await notesOf(user, id)).toEqual(['#home', 'slept well'])
      expect(other).toMatchObject({
        end_time: new Date(copy.endTime),
        origin: GOOGLE,
        source: 'health_connect',
        superseded_by: id,
        title: 'Sleep',
      })
    })

    test('brings a hidden session on top without writing it again', async () => {
      const user = getTestUser()
      const own = sleepRecord(SLEEP_AS_ANDROID, 'own')
      await storeRaw(user, [own])
      const withings = await insertActivity(user, {
        activity_type: 'sleep',
        end_time: new Date('2026-12-11T06:00:00Z'),
        external_id: 'withings-sleep-1',
        source: 'withings',
        start_time: new Date('2026-12-10T20:30:00Z'),
      })
      const id = await oldRow(user, own)
      await query(user, `UPDATE activities SET superseded_by = $1 WHERE id = $2`, [withings, id])

      expect(await splitSleepAsAndroidSleepsOnce(user)).toMatchObject({ overwritten: 0, sessions: 1 })

      const rows = await sleeps(user)
      expect(rows.find((row) => row.id === id)?.superseded_by).toBeNull()
      expect(rows.find((row) => row.id === withings)?.superseded_by).toBe(id)
    })

    test('hides a copy that started before midnight UTC', async () => {
      const user = getTestUser()
      const own = sleepRecord(SLEEP_AS_ANDROID, 'own', { startTime: '2026-12-11T00:10:00.000Z' })
      const early = sleepRecord(GOOGLE, 'early', { startTime: '2026-12-10T23:20:00.000Z' })
      await storeRaw(user, [own, early])
      const id = await oldRow(user, own)
      const earlyId = await oldRow(user, early)
      await query(user, `UPDATE activities SET superseded_by = $1 WHERE id = $2`, [earlyId, id])

      await splitSleepAsAndroidSleepsOnce(user)

      const rows = await sleeps(user)
      expect(rows.find((row) => row.id === id)?.superseded_by).toBeNull()
      expect(rows.find((row) => row.id === earlyId)?.superseded_by).toBe(id)
    })

    test('keeps a deleted night deleted, its copy too, also when both are sent again', async () => {
      const user = getTestUser()
      const own = sleepRecord(SLEEP_AS_ANDROID, 'own')
      const copy = sleepRecord(GOOGLE, 'copy')
      await storeRaw(user, [own, copy])
      const id = await oldRow(user, copy)
      await query(user, `UPDATE activities SET deleted_at = NOW() WHERE id = $1`, [id])

      await splitSleepAsAndroidSleepsOnce(user)
      await processHealthConnectBatch(user, 'SleepSessionRecord', [own, copy])

      const rows = await sleeps(user)
      expect(rows).toHaveLength(2)
      expect(rows.every((row) => row.deleted)).toBe(true)
    })

    test('uses the last modified record when a session was written more than once', async () => {
      const user = getTestUser()
      const metadata = (id: string, lastModifiedTime: string) => ({
        clientRecordId: `client-${id}`,
        dataOrigin: SLEEP_AS_ANDROID,
        id,
        lastModifiedTime,
      })
      await storeRaw(user, [
        sleepRecord(SLEEP_AS_ANDROID, 'edited', {
          endTime: '2026-12-11T04:00:00.000Z',
          metadata: metadata('edited', '2026-12-12T06:00:00Z'),
        }),
        sleepRecord(SLEEP_AS_ANDROID, 'first', { metadata: metadata('first', '2026-12-11T06:00:00Z') }),
      ])
      await splitSleepAsAndroidSleepsOnce(user)
      const rows = await sleeps(user)
      expect(rows).toHaveLength(1)
      expect(rows[0]?.end_time).toEqual(new Date('2026-12-11T04:00:00.000Z'))
    })

    test(
      'leaves other sleeps alone, goes past one page and runs once',
      async () => {
        const user = getTestUser()
        const other = sleepRecord(GOOGLE, 'other', { startTime: '2026-12-10T22:00:00.000Z' })
        await storeRaw(user, [
          other,
          ...Array.from({ length: 201 }, (_, i) => {
            const start = Date.parse('2025-01-01T21:00:00Z') + i * 86_400_000
            return sleepRecord(SLEEP_AS_ANDROID, `own-${i}`, {
              endTime: new Date(start + 7 * 3_600_000).toISOString(),
              stages: [],
              startTime: new Date(start).toISOString(),
            })
          }),
        ])
        const otherId = await oldRow(user, other)

        expect(await splitSleepAsAndroidSleepsOnce(user)).toEqual({
          overwritten: 0,
          sessions: 201,
          skipped: false,
        })
        expect(await splitSleepAsAndroidSleepsOnce(user)).toMatchObject({ skipped: true })

        const rows = await sleeps(user)
        expect(rows.filter((row) => row.source === 'sleep_as_android')).toHaveLength(201)
        expect(rows.find((row) => row.id === otherId)).toMatchObject({
          source: 'health_connect',
          superseded_by: null,
        })
      },
      PAGED_TIMEOUT,
    )
  })
})
