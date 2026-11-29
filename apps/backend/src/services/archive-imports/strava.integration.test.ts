import { readFileSync } from 'node:fs'
import { join } from 'node:path'
import { gzipSync } from 'node:zlib'
import { afterAll, beforeAll, describe, expect, test } from 'vitest'

import {
  cleanTestDb,
  getTestDbClient,
  getTestUser,
  startTestDb,
  stopTestDb,
} from '../../test/db-test-helper.ts'
import {
  checkArchiveImportPaths,
  completeArchiveImport,
  defaultArchiveImportDeps,
  importArchiveFile,
  startArchiveImport,
} from './index.ts'

const CONTAINER_TIMEOUT = 120_000

const here = import.meta.dirname
const csvGzipBase64 = () =>
  gzipSync(readFileSync(join(here, '__fixtures__', 'strava-activities.csv'))).toString('base64')
const activityFile = (name: string) => readFileSync(join(here, '..', 'activity-files', '__fixtures__', name))

const CSV_PATH = 'export_1/activities.csv'
const GPX_PATH = 'export_1/activities/14000000001.gpx'
const TCX_PATH = 'export_1/activities/14000000006.tcx.gz'

const unwrap = <T>(result: { ok: true; value: T } | { ok: false; error: string }): T => {
  if (!result.ok) throw new Error(result.error)
  return result.value
}

const stravaActivities = async () =>
  (
    await getTestDbClient().query<{ id: string; external_id: string; activity_type: string }>(
      `SELECT id, external_id, activity_type FROM activities
        WHERE source = 'strava' AND deleted_at IS NULL
        ORDER BY external_id`,
    )
  ).rows

const heartRates = async (start: string, end: string) =>
  (
    await getTestDbClient().query<{ value: number }>(
      `SELECT value FROM time_series
        WHERE source = 'strava' AND metric = 'heart_rate' AND time BETWEEN $1 AND $2
        ORDER BY time`,
      [start, end],
    )
  ).rows.map((row) => Number(row.value))

const trackCount = async (activityId: string) =>
  Number(
    (
      await getTestDbClient().query<{ n: string }>(
        `SELECT COUNT(*) AS n FROM activity_tracks WHERE activity_id = $1 AND source = 'strava'`,
        [activityId],
      )
    ).rows[0].n,
  )

describe('Strava archive import through the database', () => {
  const user = getTestUser()
  const deps = defaultArchiveImportDeps({})

  const runImport = async (send: { path: string; content: Buffer }[]) => {
    const run = await startArchiveImport(user, 'strava', deps)
    const index = unwrap(
      await importArchiveFile(
        user,
        run.id,
        { content_base64: csvGzipBase64(), encoding: 'gzip', path: CSV_PATH },
        deps,
      ),
    )
    const { needed } = unwrap(
      await checkArchiveImportPaths(user, run.id, [CSV_PATH, GPX_PATH, TCX_PATH], deps),
    )
    const files = []
    for (const { content, path } of send.filter((file) => needed.includes(file.path))) {
      files.push(
        unwrap(
          await importArchiveFile(user, run.id, { content_base64: content.toString('base64'), path }, deps),
        ),
      )
    }
    const completed = unwrap(await completeArchiveImport(user, run.id, deps))
    return { completed, files, index, needed }
  }

  const archiveFiles = () => [
    { content: activityFile('strava-run.gpx'), path: GPX_PATH },
    { content: gzipSync(activityFile('weight-training.tcx')), path: TCX_PATH },
  ]

  beforeAll(async () => {
    await startTestDb()
    await cleanTestDb()
  }, CONTAINER_TIMEOUT)

  afterAll(async () => {
    await stopTestDb()
  })

  test('imports the list and the files, then a second run over the same archive adds nothing', async () => {
    const first = await runImport(archiveFiles())

    expect(first.index).toMatchObject({ message: '6 activities listed', outcome: 'indexed' })
    expect(first.needed).toEqual([CSV_PATH, GPX_PATH, TCX_PATH])
    expect(first.files.map((file) => file.outcome)).toEqual(['imported', 'imported'])
    expect(first.completed).toMatchObject({
      counts: { duplicate: 0, failed: 1, imported: 5, indexed: 0, skipped: 0 },
      status: 'completed',
    })

    const activities = await stravaActivities()
    expect(activities.map(({ activity_type, external_id }) => ({ activity_type, external_id }))).toEqual([
      { activity_type: 'running', external_id: 'strava-activity-12345678901' },
      { activity_type: 'biking', external_id: 'strava-activity-12345678902' },
      { activity_type: 'strength_training', external_id: 'strava-activity-12345678903' },
      { activity_type: 'running_treadmill', external_id: 'strava-activity-12345678904' },
      { activity_type: 'strength_training', external_id: 'strava-activity-12345678906' },
    ])
    const byExternalId = new Map(activities.map((activity) => [activity.external_id, activity.id]))
    expect(first.files[0].activity_id).toBe(byExternalId.get('strava-activity-12345678901'))
    expect(first.files[1].activity_id).toBe(byExternalId.get('strava-activity-12345678906'))

    expect(await heartRates('2025-05-12T08:54:00Z', '2025-05-12T09:30:00Z')).toEqual([100, 112, 121])
    expect(await heartRates('2026-01-28T08:40:00Z', '2026-01-28T10:00:00Z')).toEqual([71, 74, 90])
    expect(await trackCount(byExternalId.get('strava-activity-12345678901')!)).toBe(1)
    expect(await trackCount(byExternalId.get('strava-activity-12345678906')!)).toBe(0)

    const second = await runImport(archiveFiles())

    expect(second.needed).toEqual([CSV_PATH])
    expect(second.files).toEqual([])
    expect(second.completed).toMatchObject({
      counts: { duplicate: 5, failed: 1, imported: 0, indexed: 0, skipped: 0 },
      status: 'completed',
    })
    expect(await stravaActivities()).toEqual(activities)
  })
})
