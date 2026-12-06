import { afterAll, beforeAll, describe, expect, test } from 'vitest'

import { insertActivity, insertLocations } from '../../db/index.ts'
import {
  cleanTestDb,
  getTestDbClient,
  getTestUser,
  startTestDb,
  stopTestDb,
} from '../../test/db-test-helper.ts'
import { encodeActivityFit } from './__fixtures__/garmin-fit.ts'
import {
  checkArchiveImportPaths,
  completeArchiveImport,
  defaultArchiveImportDeps,
  importArchiveFile,
  startArchiveImport,
} from './index.ts'

const CONTAINER_TIMEOUT = 120_000

const RUN_START = new Date('2025-06-01T07:00:00Z')
const RIDE_START = new Date('2025-06-02T17:00:00Z')

const unwrap = <T>(result: { ok: true; value: T } | { ok: false; error: string }): T => {
  if (!result.ok) throw new Error(result.error)
  return result.value
}

const activities = async () =>
  (
    await getTestDbClient().query<{
      id: string
      source: string
      external_id: string
      activity_type: string
      title: string
      data: Record<string, unknown>
    }>(
      `SELECT id, source, external_id, activity_type, title, data FROM activities
        WHERE deleted_at IS NULL ORDER BY start_time`,
    )
  ).rows

const tracks = async (activityId: string) =>
  (
    await getTestDbClient().query<{ source: string; point_count: number; full_resolution: boolean }>(
      `SELECT source, point_count, full_resolution FROM activity_tracks WHERE activity_id = $1`,
      [activityId],
    )
  ).rows

const liveLocations = async () =>
  (
    await getTestDbClient().query<{ source: string; time: Date }>(
      `SELECT source, time FROM locations WHERE deleted_at IS NULL ORDER BY time, source`,
    )
  ).rows.map((row) => `${row.source} ${new Date(row.time).toISOString()}`)

const heartRates = async () =>
  (
    await getTestDbClient().query<{ source: string; value: number }>(
      `SELECT source, value FROM time_series WHERE metric = 'heart_rate' AND deleted_at IS NULL ORDER BY time`,
    )
  ).rows.map((row) => `${row.source} ${Number(row.value)}`)

describe('activity files import through the database', () => {
  const user = getTestUser()
  const deps = defaultArchiveImportDeps({})

  const startRun = async () => {
    const run = await startArchiveImport(user, 'activity_files', deps)
    const send = async (path: string, bytes: Uint8Array) => {
      const result = unwrap(
        await importArchiveFile(
          user,
          run.id,
          { content_base64: Buffer.from(bytes).toString('base64'), path },
          deps,
        ),
      )
      return { activity_id: result.activity_id, message: result.message, outcome: result.outcome }
    }
    const check = async (paths: string[]) => unwrap(await checkArchiveImportPaths(user, run.id, paths, deps))
    const complete = async () => unwrap(await completeArchiveImport(user, run.id, deps))
    return { check, complete, send }
  }

  beforeAll(async () => {
    await startTestDb()
    await cleanTestDb()
    await insertLocations(user, [
      { lat: 57.7, lon: 11.9, source: 'owntracks', time: new Date('2025-06-01T07:00:01Z') },
      { lat: 57.7, lon: 11.9, source: 'owntracks', time: new Date('2025-06-01T09:00:00Z') },
    ])
    await insertActivity(user, {
      activity_type: 'biking',
      end_time: new Date('2025-06-02T17:10:20Z'),
      external_id: 'strava-activity-88',
      source: 'strava',
      start_time: new Date('2025-06-02T16:59:40Z'),
    })
  }, CONTAINER_TIMEOUT)

  afterAll(async () => {
    await stopTestDb()
  })

  test('a FIT file is stored with its samples, locations and track, once', async () => {
    const run = encodeActivityFit({ heartRates: [120, 125, 130], start: RUN_START })
    const first = await startRun()
    expect(await first.check(['run.fit', 'ride.fit'])).toEqual({ needed: ['run.fit', 'ride.fit'] })

    const imported = await first.send('run.fit', run)
    expect(imported).toMatchObject({
      message: 'run.fit: Running 10min imported; 3 heart rate samples, 1 locations',
      outcome: 'imported',
    })
    expect(await first.complete()).toMatchObject({ counts: { imported: 1 }, status: 'completed' })

    const stored = (await activities()).find((a) => a.source === 'aurboda')!
    expect(stored).toMatchObject({
      activity_type: 'running',
      data: { calories: 321, distance: 2500, source_detail: 'fit_import' },
      id: imported.activity_id,
      source: 'aurboda',
      title: 'Running 10min',
    })
    expect(stored.external_id).toMatch(/^activity-file-[0-9a-f]{64}$/)
    expect(await tracks(stored.id)).toEqual([{ full_resolution: true, point_count: 3, source: 'aurboda' }])
    expect(await heartRates()).toEqual(['aurboda 120', 'aurboda 125', 'aurboda 130'])
    expect(await liveLocations()).toEqual([
      'aurboda 2025-06-01T07:00:00.000Z',
      'owntracks 2025-06-01T09:00:00.000Z',
    ])

    const again = await startRun()
    expect(await again.send('copy of run.fit', run)).toMatchObject({
      message: 'copy of run.fit: Already in Aurboda',
      outcome: 'duplicate',
    })
    expect((await activities()).filter((a) => a.source === 'aurboda')).toHaveLength(1)
  })

  test('a session Aurboda has from another source without a route gets the file’s route', async () => {
    const ride = encodeActivityFit({ seconds: 630, sport: 'cycling', start: RIDE_START })
    const { send } = await startRun()

    const result = await send('ride.fit', ride)

    const strava = (await activities()).find((a) => a.source === 'strava')!
    expect(result).toEqual({
      activity_id: strava.id,
      message: 'ride.fit: Already in Aurboda from strava; route added from the file',
      outcome: 'updated',
    })
    expect(await tracks(strava.id)).toEqual([{ full_resolution: true, point_count: 3, source: 'aurboda' }])
    expect((await activities()).map((a) => a.source)).toEqual(['aurboda', 'strava'])

    const again = await startRun()
    expect(await again.send('ride.fit', ride)).toMatchObject({
      message: 'ride.fit: Already in Aurboda from strava',
      outcome: 'duplicate',
    })
  })
})
