import { afterAll, beforeAll, beforeEach, describe, expect, test, vi } from 'vitest'

import type { Activity } from './types.ts'

import { deleteActivity } from '../services/mutations.ts'
import { restoreActivity } from '../services/restore.ts'
import { cleanTestDb, getTestUser, startTestDb, stopTestDb } from '../test/db-test-helper.ts'
import { getSleepSessions, insertActivity, insertOverride } from './activities/index.ts'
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

/** The night at `id` as a user leaves it who moves its start an hour and forty minutes later. */
const editNight = async (user: string, id: string, over: Partial<Activity> = {}): Promise<string> => {
  const edited = await insertOverride(user, [id], {
    activity_type: 'sleep',
    end_time: new Date('2026-12-11T04:30:00.000Z'),
    start_time: new Date('2026-12-10T22:40:00.000Z'),
    title: 'Edited',
    ...over,
  })
  return edited!.id!
}

const liveIds = async (user: string): Promise<string[]> =>
  (await sleeps(user)).filter((row) => row.superseded_by === null && !row.deleted).map((row) => row.id)

const expectOnlyEdited = async (user: string, edited: string): Promise<void> => {
  const rows = await sleeps(user)
  expect(rows).toHaveLength(3)
  expect(rows.filter((row) => row.superseded_by === null).map((row) => row.id)).toEqual([edited])
  const nights = await getSleepSessions(
    user,
    new Date('2026-12-10T12:00:00Z'),
    new Date('2026-12-11T12:00:00Z'),
  )
  expect(nights).toHaveLength(1)
  expect(nights[0]).toMatchObject({
    end_time: new Date('2026-12-11T04:30:00.000Z'),
    id: edited,
    start_time: new Date('2026-12-10T22:40:00.000Z'),
    title: 'Edited',
  })
}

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

    test('and a copy in one batch keep the notes of their own record', async () => {
      const user = getTestUser()
      await processHealthConnectBatch(user, 'SleepSessionRecord', [own, { ...copy, notes: 'from the copy' }])
      const [session, other] = await sleeps(user)
      expect(await notesOf(user, session.id)).toEqual(['#home'])
      expect(await notesOf(user, other.id)).toEqual(['from the copy'])
    })

    test('without notes does not get those of a copy in the same batch', async () => {
      const user = getTestUser()
      await processHealthConnectBatch(user, 'SleepSessionRecord', [
        { ...own, notes: undefined },
        { ...copy, notes: 'from the copy' },
      ])
      const [session, other] = await sleeps(user)
      expect(await notesOf(user, session.id)).toEqual([])
      expect(await notesOf(user, other.id)).toEqual(['from the copy'])
    })

    test('takes over a title changed in Sleep as Android', async () => {
      const user = getTestUser()
      await processHealthConnectBatch(user, 'SleepSessionRecord', [own])
      await processHealthConnectBatch(user, 'SleepSessionRecord', [{ ...own, title: 'Nap' }])
      expect((await sleeps(user)).map((row) => row.title)).toEqual(['Nap'])
    })

    test('that the user edited stays on top of a copy that arrives later and starts earlier', async () => {
      const user = getTestUser()
      await processHealthConnectBatch(user, 'SleepSessionRecord', [own])
      const [session] = await sleeps(user)
      const edited = await editNight(user, session.id)
      await processHealthConnectBatch(user, 'SleepSessionRecord', [copy])
      await expectOnlyEdited(user, edited)
    })

    test('that the user changed to a nap takes a copy along that arrives later', async () => {
      const user = getTestUser()
      await processHealthConnectBatch(user, 'SleepSessionRecord', [own])
      const [session] = await sleeps(user)
      const nap = await editNight(user, session.id, { activity_type: 'nap' })
      await processHealthConnectBatch(user, 'SleepSessionRecord', [copy])
      expect(await liveIds(user)).toEqual([nap])
    })

    test('that arrives after the user changed the copy to a nap goes along with it', async () => {
      const user = getTestUser()
      await processHealthConnectBatch(user, 'SleepSessionRecord', [copy])
      const [first] = await sleeps(user)
      const nap = await editNight(user, first.id, { activity_type: 'nap' })
      await processHealthConnectBatch(user, 'SleepSessionRecord', [own])
      expect(await liveIds(user)).toEqual([nap])
    })

    test('that the user moved past its copy takes the copy along', async () => {
      const user = getTestUser()
      await processHealthConnectBatch(user, 'SleepSessionRecord', [own])
      const [session] = await sleeps(user)
      const moved = await editNight(user, session.id, {
        end_time: new Date('2026-12-11T08:00:00.000Z'),
        start_time: new Date('2026-12-11T06:00:00.000Z'),
      })
      await processHealthConnectBatch(user, 'SleepSessionRecord', [copy])
      expect(await liveIds(user)).toEqual([moved])
      const nights = await getSleepSessions(
        user,
        new Date('2026-12-10T12:00:00Z'),
        new Date('2026-12-11T12:00:00Z'),
      )
      expect(nights.map((n) => n.id)).toEqual([moved])
    })

    test('that the user changes to a nap once its copy is there takes the copy along', async () => {
      const user = getTestUser()
      await processHealthConnectBatch(user, 'SleepSessionRecord', [own, copy])
      const [session] = await sleeps(user)
      const nap = await editNight(user, session.id, { activity_type: 'nap' })
      expect(await liveIds(user)).toEqual([nap])
    })

    test('that the user edited keeps the edit over its copy when its own record goes', async () => {
      const user = getTestUser()
      await processHealthConnectBatch(user, 'SleepSessionRecord', [own, copy])
      const [session] = await sleeps(user)
      const nap = await editNight(user, session.id, { activity_type: 'nap' })
      await deleteHealthConnectRecords(user, ['own'])
      expect(await sleeps(user)).toHaveLength(2)
      expect(await liveIds(user)).toEqual([nap])
    })

    test('is on top of a Withings night that arrives later', async () => {
      const user = getTestUser()
      await processHealthConnectBatch(user, 'SleepSessionRecord', [own])
      await insertActivity(user, {
        activity_type: 'sleep',
        data: { deep_sleep_seconds: 5400, light_sleep_seconds: 14_400, rem_sleep_seconds: 5400 },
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

    test('keeps its phases however much is deep, where a copy of it does not', async () => {
      const user = getTestUser()
      const deep = sleepRecord(SLEEP_AS_ANDROID, 'deep', {
        stages: [stage(5, START, '2026-12-11T05:00:00.000Z')],
      })
      const deepCopy = sleepRecord(GOOGLE, 'deep-copy', { stages: deep.stages })
      const { rejected } = await processHealthConnectBatch(user, 'SleepSessionRecord', [deep, deepCopy])
      expect(rejected).toEqual([expect.objectContaining({ origin: GOOGLE })])
      const [session, other] = await sleeps(user)
      expect(session.data.stages).toEqual([expect.objectContaining({ stage: 5 })])
      expect(other.data.stages).toEqual([expect.objectContaining({ stage: 2 })])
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

    test('leaves one of two copies live that started before midnight UTC', async () => {
      const user = getTestUser()
      const session = sleepRecord(SLEEP_AS_ANDROID, 'late', { startTime: '2026-12-11T00:10:00.000Z' })
      const copies = ['2026-12-10T23:20:00.000Z', '2026-12-10T23:40:00.000Z'].map((startTime, i) =>
        sleepRecord(GOOGLE, `early-${i}`, { startTime }),
      )
      await processHealthConnectBatch(user, 'SleepSessionRecord', [session, ...copies])
      await deleteHealthConnectRecords(user, ['late'])
      const [first, second, ...rest] = await sleeps(user)
      expect(rest).toEqual([])
      expect(first).toMatchObject({ origin: GOOGLE, superseded_by: null })
      expect(second).toMatchObject({ origin: GOOGLE, superseded_by: first.id })
    })

    test('goes with its record before the one-off has moved it, but not a copy that took its row', async () => {
      const user = getTestUser()
      const later = { startTime: '2026-12-12T21:00:00.000Z', endTime: '2026-12-13T05:00:00.000Z' }
      const overwritten = sleepRecord(SLEEP_AS_ANDROID, 'overwritten', later)
      const taker = sleepRecord(GOOGLE, 'taker', later)
      await storeRaw(user, [own, overwritten, taker])
      await oldRow(user, own)
      const kept = await oldRow(user, taker)
      await deleteHealthConnectRecords(user, ['own', 'overwritten'])
      expect((await sleeps(user)).map((row) => row.id)).toEqual([kept])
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

  describe('deleted by the user', () => {
    const own = sleepRecord(SLEEP_AS_ANDROID, 'own')
    const copy = sleepRecord(GOOGLE, 'copy')

    test.each(['sleep_as_android', 'health_connect'])(
      'takes the session and its copy along, and brings both back: %s',
      async (source) => {
        const user = getTestUser()
        await processHealthConnectBatch(user, 'SleepSessionRecord', [own, copy])
        const [session] = await sleeps(user)
        const { id } = (await sleeps(user)).find((row) => row.source === source)!

        expect(await deleteActivity(user, id)).toMatchObject({ deleted: true })
        expect((await sleeps(user)).map((row) => row.deleted)).toEqual([true, true])

        expect(await restoreActivity(user, id)).toMatchObject({ restored: true })
        expect((await sleeps(user)).map((row) => row.deleted)).toEqual([false, false])
        expect(await liveIds(user)).toEqual([session.id])
      },
    )

    test.each([
      ['a copy', own, copy],
      ['a session', copy, own],
    ])('stays deleted when %s arrives later, until it is restored', async (_name, first, later) => {
      const user = getTestUser()
      await processHealthConnectBatch(user, 'SleepSessionRecord', [first])
      const [{ id }] = await sleeps(user)
      await deleteActivity(user, id)

      await processHealthConnectBatch(user, 'SleepSessionRecord', [later])
      await processHealthConnectBatch(user, 'SleepSessionRecord', [first, later])
      expect((await sleeps(user)).map((row) => row.deleted)).toEqual([true, true])

      await restoreActivity(user, id)
      const rows = await sleeps(user)
      expect(rows.map((row) => row.deleted)).toEqual([false, false])
      expect(await liveIds(user)).toEqual([rows[0].id])
    })

    test('shows a Withings night again that an arriving session had hidden', async () => {
      const user = getTestUser()
      const withings = await insertActivity(user, {
        activity_type: 'sleep',
        end_time: new Date('2026-12-11T05:10:00.000Z'),
        source: 'withings',
        start_time: new Date('2026-12-10T21:10:00.000Z'),
      })
      await processHealthConnectBatch(user, 'SleepSessionRecord', [copy])
      await deleteActivity(user, (await sleeps(user)).find((row) => row.source === 'health_connect')!.id)
      await processHealthConnectBatch(user, 'SleepSessionRecord', [own])
      expect(await liveIds(user)).toEqual([withings])
    })

    test('leaves the other sleeps at the same start alone', async () => {
      const user = getTestUser()
      const garmin = await insertActivity(user, {
        activity_type: 'sleep',
        end_time: new Date('2026-12-11T05:00:00.000Z'),
        external_id: 'garmin-sleep',
        source: 'garmin',
        start_time: new Date(START),
      })
      await processHealthConnectBatch(user, 'SleepSessionRecord', [own])
      await deleteActivity(user, (await sleeps(user)).find((row) => row.source === 'sleep_as_android')!.id)
      expect(await liveIds(user)).toEqual([garmin])
    })

    test('keeps a session whose copy alone was deleted earlier', async () => {
      const user = getTestUser()
      await processHealthConnectBatch(user, 'SleepSessionRecord', [own, copy])
      await query(user, `UPDATE activities SET deleted_at = NOW() WHERE source = 'health_connect'`)
      await processHealthConnectBatch(user, 'SleepSessionRecord', [own, copy])
      const [session] = await sleeps(user)
      expect(await liveIds(user)).toEqual([session.id])
    })
  })

  describe('splitSleepAsAndroidSleepsOnce', () => {
    beforeEach(async () => {
      await query(getTestUser(), `DELETE FROM schema_migrations WHERE name = 'sleep_as_android_source_v2'`)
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
      const id = await oldRow(user, copy, { _marker: 'kept', from_a_rule: 'kept too' })
      await addNote(user, id, 'health_connect', '#home')
      await addNote(user, id, null, 'slept well')

      expect(await splitSleepAsAndroidSleepsOnce(user)).toEqual({
        failed: 0,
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
      expect(session.data).toMatchObject({ _marker: 'kept', from_a_rule: 'kept too', stages: own.stages })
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

    test('keeps a night the user edited on top of the copy that gets a row of its own', async () => {
      const user = getTestUser()
      const own = sleepRecord(SLEEP_AS_ANDROID, 'own')
      const copy = sleepRecord(GOOGLE, 'copy')
      await storeRaw(user, [own, copy])
      const edited = await editNight(user, await oldRow(user, copy))

      await splitSleepAsAndroidSleepsOnce(user)
      await expectOnlyEdited(user, edited)
    })

    test('keeps a night the user changed to a nap from coming back as the copy', async () => {
      const user = getTestUser()
      const copy = sleepRecord(GOOGLE, 'copy')
      await storeRaw(user, [sleepRecord(SLEEP_AS_ANDROID, 'own'), copy])
      const nap = await editNight(user, await oldRow(user, copy), { activity_type: 'nap' })

      await splitSleepAsAndroidSleepsOnce(user)
      expect(await sleeps(user)).toHaveLength(3)
      expect(await liveIds(user)).toEqual([nap])
    })

    test('stops on an error that is not about the record, and finishes at the next start', async () => {
      const user = getTestUser()
      const copy = sleepRecord(GOOGLE, 'copy')
      await storeRaw(user, [sleepRecord(SLEEP_AS_ANDROID, 'own'), copy])
      const id = await oldRow(user, copy)
      await query(
        user,
        `CREATE FUNCTION fail_insert() RETURNS TRIGGER AS $$
         BEGIN RAISE EXCEPTION 'out of order' USING ERRCODE = '55000'; END $$ LANGUAGE plpgsql`,
      )
      await query(
        user,
        `CREATE TRIGGER fail_insert BEFORE INSERT ON activities FOR EACH ROW EXECUTE FUNCTION fail_insert()`,
      )
      try {
        await expect(splitSleepAsAndroidSleepsOnce(user)).rejects.toThrow('out of order')
      } finally {
        await query(user, `DROP TRIGGER fail_insert ON activities`)
        await query(user, `DROP FUNCTION fail_insert`)
      }
      expect((await sleeps(user)).map((row) => row.origin)).toEqual([SLEEP_AS_ANDROID])

      expect(await splitSleepAsAndroidSleepsOnce(user)).toMatchObject({ failed: 0, skipped: false })
      const rows = await sleeps(user)
      expect(rows).toHaveLength(2)
      expect(await liveIds(user)).toEqual([id])
    })

    test('leaves the content of a deleted night, for when it is restored', async () => {
      const user = getTestUser()
      const own = sleepRecord(SLEEP_AS_ANDROID, 'own')
      const copy = sleepRecord(GOOGLE, 'copy')
      await storeRaw(user, [own, copy])
      const id = await oldRow(user, copy)
      await query(user, `UPDATE activities SET deleted_at = NOW() WHERE id = $1`, [id])

      await splitSleepAsAndroidSleepsOnce(user)
      await restoreActivity(user, id)

      const night = (await sleeps(user)).find((row) => row.id === id)
      expect(night).toMatchObject({ deleted: false, source: 'sleep_as_android', title: 'Sleep' })
      expect(night?.data.stages).toEqual(copy.stages)
    })

    test('passes over records that cannot be stored, with every other night moved', async () => {
      const user = getTestUser()
      const warn = vi.spyOn(console, 'warn').mockImplementation(() => {})
      const own = sleepRecord(SLEEP_AS_ANDROID, 'own')
      const brokenCopy = sleepRecord(GOOGLE, 'copy', { endTime: 'broken' })
      const brokenOwn = sleepRecord(SLEEP_AS_ANDROID, 'broken', {
        endTime: 'broken',
        startTime: '2026-12-09T21:00:00.000Z',
      })
      const next = sleepRecord(SLEEP_AS_ANDROID, 'next', {
        endTime: '2026-12-13T05:00:00.000Z',
        startTime: '2026-12-12T21:00:00.000Z',
      })
      await storeRaw(user, [brokenOwn, brokenCopy, own, next])
      const untouched = await oldRow(user, { ...brokenOwn, endTime: '2026-12-10T05:00:00.000Z' })
      const id = await oldRow(user, sleepRecord(GOOGLE, 'copy'))

      expect(await splitSleepAsAndroidSleepsOnce(user)).toEqual({
        failed: 2,
        overwritten: 1,
        sessions: 3,
        skipped: false,
      })
      expect(warn).toHaveBeenCalledTimes(2)
      warn.mockRestore()

      const rows = await sleeps(user)
      expect(rows).toHaveLength(3)
      expect(rows.find((row) => row.id === untouched)).toMatchObject({
        source: 'health_connect',
        title: 'Sleep as Android',
      })
      expect(rows.find((row) => row.id === id)).toMatchObject({
        origin: SLEEP_AS_ANDROID,
        source: 'sleep_as_android',
        title: 'Sleep as Android',
      })
      expect(await splitSleepAsAndroidSleepsOnce(user)).toMatchObject({ skipped: true })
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

    test('gives a stored session back the phases the plausibility limit took out', async () => {
      const user = getTestUser()
      const deep = sleepRecord(SLEEP_AS_ANDROID, 'deep', {
        stages: [stage(5, START, '2026-12-11T05:00:00.000Z')],
      })
      await storeRaw(user, [deep])
      await insertActivity(user, {
        activity_type: 'sleep',
        data: { ...deep, stages: [stage(2, START, '2026-12-11T05:00:00.000Z')] },
        end_time: new Date(deep.endTime),
        external_id: EXTERNAL_ID,
        source: 'sleep_as_android',
        start_time: new Date(START),
      })
      await splitSleepAsAndroidSleepsOnce(user)
      expect((await sleeps(user))[0]?.data.stages).toEqual([expect.objectContaining({ stage: 5 })])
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

    test('keeps a deleted night deleted that is sent again before the one-off', async () => {
      const user = getTestUser()
      const own = sleepRecord(SLEEP_AS_ANDROID, 'own')
      await storeRaw(user, [own])
      const id = await oldRow(user, own)
      await deleteActivity(user, id)
      await processHealthConnectBatch(user, 'SleepSessionRecord', [own])

      await splitSleepAsAndroidSleepsOnce(user)
      expect((await sleeps(user)).every((row) => row.deleted)).toBe(true)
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

    test('leaves a copy live that the user kept after deleting its session, when it runs again', async () => {
      const user = getTestUser()
      const own = sleepRecord(SLEEP_AS_ANDROID, 'own')
      const copy = sleepRecord(GOOGLE, 'copy')
      await storeRaw(user, [own, copy])
      const id = await oldRow(user, copy)
      await splitSleepAsAndroidSleepsOnce(user)
      await query(user, `UPDATE activities SET deleted_at = NOW() WHERE id = $1`, [id])
      await query(user, `DELETE FROM schema_migrations WHERE name LIKE 'sleep_as_android_source%'`)

      expect(await splitSleepAsAndroidSleepsOnce(user)).toMatchObject({ skipped: false })
      const kept = (await sleeps(user)).find((row) => row.source === 'health_connect')
      expect(await liveIds(user)).toEqual([kept?.id])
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
          failed: 0,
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
