import type { DataSource } from '@aurboda/api-spec'

import { afterAll, beforeAll, beforeEach, describe, expect, test } from 'vitest'

import { cleanTestDb, getTestUser, startTestDb, stopTestDb } from '../test/db-test-helper.ts'
import { insertActivity } from './activities/index.ts'
import { getDbForUser, query } from './connection.ts'
import { insertNote, upsertSyncedNote } from './notes.ts'
import { backfillVeryFitSleepNotes } from './veryfit-sleep-backfill.ts'

const CONTAINER_TIMEOUT = 120_000

const VERYFIT_NOTES =
  'totalSeconds=27060;fallAsleep=2026-12-05 02:06:00;wakeUp=2026-12-05 09:37:00;deep=6600;light=16800;awake=300;rem=3360;breathQuality=70;avgRespirRate=14;score=77;nap=0;'

const sleep = async (user: string, day: number, notes: string, source: DataSource = 'health_connect') => {
  const startTime = new Date(`2026-12-0${day}T01:06:00Z`)
  const endTime = new Date(`2026-12-0${day}T08:37:00Z`)
  const id = await insertActivity(user, {
    activity_type: 'sleep',
    data: { notes, stages: [] },
    end_time: endTime,
    external_id: source === 'health_connect' ? undefined : `${source}-sleep-${day}`,
    source,
    start_time: startTime,
  })
  if (!id) throw new Error('sleep activity not inserted')
  await upsertSyncedNote(user, 'activity', id, 'health_connect', notes, startTime, endTime)
  return id
}

const activityData = async (user: string, id: string) =>
  (await query(user, `SELECT data FROM activities WHERE id = $1`, [id])).rows[0].data as Record<
    string,
    unknown
  >

const noteContents = async (user: string, id: string) =>
  (
    await query(user, `SELECT content FROM notes WHERE entity_type = 'activity' AND entity_id = $1`, [id])
  ).rows.map((r) => r.content as string)

const sleepScores = async (user: string) =>
  (
    await query(user, `SELECT time, value FROM time_series WHERE metric = 'sleep_score' ORDER BY time`)
  ).rows.map((r) => [(r.time as Date).toISOString(), Number(r.value)])

describe('backfillVeryFitSleepNotes', () => {
  beforeAll(async () => {
    await startTestDb()
  }, CONTAINER_TIMEOUT)

  afterAll(async () => {
    await stopTestDb()
  })

  beforeEach(async () => {
    await cleanTestDb()
  })

  test('parses stored VeryFit notes into data and a score, and drops or cuts the note', async () => {
    const user = getTestUser()
    const parsed = await sleep(user, 1, VERYFIT_NOTES)
    const replied = await sleep(user, 2, VERYFIT_NOTES)
    const [repliedNote] = await query(user, `SELECT id FROM notes WHERE entity_id = $1`, [replied]).then(
      (r) => r.rows,
    )
    await insertNote(user, 'note', repliedNote.id as string, 'Nice score')
    const leftover = await sleep(user, 3, `${VERYFIT_NOTES}Woke up once`)
    const plain = await sleep(user, 4, 'score was fine; slept well')
    const garmin = await sleep(user, 5, VERYFIT_NOTES, 'garmin')

    const db = await getDbForUser(user)
    expect(await backfillVeryFitSleepNotes(db)).toBe(3)

    const parsedData = await activityData(user, parsed)
    expect(parsedData).toMatchObject({
      avg_respiration_rate: 14,
      deep_sleep_seconds: 6600,
      sleep_score: 77,
      stages: [],
      veryfit: { breath_quality: 70, total_seconds: 27060 },
    })
    expect(parsedData).not.toHaveProperty('notes')
    expect(await noteContents(user, parsed)).toEqual([])

    expect(await activityData(user, replied)).toMatchObject({ sleep_score: 77 })
    expect(await activityData(user, replied)).not.toHaveProperty('notes')
    expect(await noteContents(user, replied)).toEqual([VERYFIT_NOTES])

    expect(await activityData(user, leftover)).toMatchObject({ notes: 'Woke up once', sleep_score: 77 })
    expect(await noteContents(user, leftover)).toEqual(['Woke up once'])

    expect(await activityData(user, plain)).toEqual({ notes: 'score was fine; slept well', stages: [] })
    expect(await noteContents(user, plain)).toEqual(['score was fine; slept well'])
    expect(await activityData(user, garmin)).toEqual({ notes: VERYFIT_NOTES, stages: [] })
    expect(await noteContents(user, garmin)).toEqual([VERYFIT_NOTES])

    expect(await sleepScores(user)).toEqual([
      ['2026-12-01T08:37:00.000Z', 77],
      ['2026-12-02T08:37:00.000Z', 77],
      ['2026-12-03T08:37:00.000Z', 77],
    ])

    expect(await backfillVeryFitSleepNotes(db)).toBe(0)
  })

  test('keeps a fully parsed note that has an attachment, a link or a revision', async () => {
    const user = getTestUser()
    const noteOf = async (activityId: string) =>
      (await query(user, `SELECT id FROM notes WHERE entity_id = $1`, [activityId])).rows[0].id as string
    const attached = await sleep(user, 1, VERYFIT_NOTES)
    await query(
      user,
      `INSERT INTO note_attachments (note_id, kind, mime, bytes, size, position)
       VALUES ($1, 'image', 'image/png', '\\x00'::bytea, 1, 0)`,
      [await noteOf(attached)],
    )
    const linked = await sleep(user, 2, VERYFIT_NOTES)
    await query(
      user,
      `INSERT INTO note_links (note_id, entity_type, entity_id) VALUES ($1, 'activity', $2)`,
      [await noteOf(linked), attached],
    )
    const revised = await sleep(user, 3, VERYFIT_NOTES)
    await query(user, `INSERT INTO note_revisions (note_id, content) VALUES ($1, 'earlier')`, [
      await noteOf(revised),
    ])

    expect(await backfillVeryFitSleepNotes(await getDbForUser(user))).toBe(3)

    for (const id of [attached, linked, revised]) {
      expect(await activityData(user, id)).toMatchObject({ sleep_score: 77 })
      expect(await noteContents(user, id)).toEqual([VERYFIT_NOTES])
    }
  })
})
