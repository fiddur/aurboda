import { createHash } from 'node:crypto'
import { readFileSync } from 'node:fs'
import { join } from 'node:path'
import { gzipSync } from 'node:zlib'
import { describe, expect, test } from 'vitest'

import type { Activity } from '../../db/types.ts'

import { fakeArchiveImport } from '../../test/fake-archive-import-deps.ts'
import { encodeActivityFit, encodeMonitoringFit } from './__fixtures__/garmin-fit.ts'
import {
  checkArchiveImportPaths,
  completeArchiveImport,
  importArchiveFile,
  startArchiveImport,
} from './index.ts'

const USER = 'alice'
const START = new Date('2026-05-01T06:00:00Z')

const fixture = (name: string): Uint8Array =>
  new Uint8Array(readFileSync(join(import.meta.dirname, '..', 'activity-files', '__fixtures__', name)))
const hashOf = (bytes: Uint8Array) => createHash('sha256').update(bytes).digest('hex')

const unwrap = <T>(result: { ok: true; value: T } | { ok: false; error: string }): T => {
  if (!result.ok) throw new Error(result.error)
  return result.value
}

const start = async (fake = fakeArchiveImport()) => {
  const run = await startArchiveImport(USER, 'activity_files', fake.deps)
  const send = async (path: string, bytes: Uint8Array) =>
    unwrap(
      await importArchiveFile(
        USER,
        run.id,
        { content_base64: Buffer.from(bytes).toString('base64'), path },
        fake.deps,
      ),
    )
  const check = async (paths: string[]) =>
    unwrap(await checkArchiveImportPaths(USER, run.id, paths, fake.deps))
  const complete = async () => unwrap(await completeArchiveImport(USER, run.id, fake.deps))
  return { check, complete, fake, run, send }
}

describe('activity files import: check', () => {
  test('needs every activity file, and leaves out what it does not read', async () => {
    const { check } = await start()

    expect(await check(['a.fit', 'rides.zip/b.gpx.gz', 'notes.txt', 'rides.zip/__MACOSX/._b.gpx'])).toEqual({
      needed: ['a.fit', 'rides.zip/b.gpx.gz'],
    })
  })
})

describe('activity files import: a FIT file', () => {
  const fit = encodeActivityFit({ heartRates: [120, 0, 130], start: START })

  test('stores the activity as the FIT upload does, with its samples, locations and track', async () => {
    const { complete, fake, run, send } = await start()

    const result = await send('Morning_Run.fit', fit)

    const hash = hashOf(fit)
    expect(result).toMatchObject({
      message: 'Morning_Run.fit: Running 10min imported; 2 heart rate samples, 1 locations',
      outcome: 'imported',
      run: { counts: { imported: 1 } },
    })
    expect(fake.activities).toEqual([
      {
        activity_type: 'running',
        data: { calories: 321, distance: 2500, source_detail: 'fit_import' },
        end_time: new Date('2026-05-01T06:10:00Z'),
        external_id: `activity-file-${hash}`,
        id: result.activity_id,
        source: 'aurboda',
        start_time: START,
        title: 'Running 10min',
      },
    ])
    expect(fake.timeSeries.map((p) => [p.metric, p.value, p.source, p.unit])).toEqual([
      ['heart_rate', 120, 'aurboda', 'bpm'],
      ['heart_rate', 130, 'aurboda', 'bpm'],
    ])
    expect(fake.locations).toMatchObject([{ source: 'aurboda', time: START }])
    expect(fake.tracks).toMatchObject([
      { activity_id: result.activity_id, full_resolution: true, source: 'aurboda' },
    ])
    expect(fake.items(run.id)).toMatchObject([{ key: `sha256:${hash}`, outcome: 'imported' }])
    expect(fake.mutated).toHaveLength(1)

    expect(await complete()).toMatchObject({ counts: { imported: 1, indexed: 0 }, status: 'completed' })
  })

  test('answers its first outcome when the same content comes again in the run, under any name or gzipped', async () => {
    const { fake, send } = await start()
    const first = await send('a.fit', fit)

    const again = await send('rides.zip/copy.fit.gz', new Uint8Array(gzipSync(fit)))

    expect(again).toMatchObject({
      activity_id: first.activity_id,
      message: first.message,
      outcome: 'imported',
    })
    expect(again.run.counts).toMatchObject({ imported: 1 })
    expect(fake.activities).toHaveLength(1)
  })

  test('is already there in a later import, and stays deleted once deleted', async () => {
    const fake = fakeArchiveImport()
    await (await start(fake)).send('a.fit', fit)

    expect(await (await start(fake)).send('a.fit', fit)).toMatchObject({
      message: 'a.fit: Already in Aurboda',
      outcome: 'duplicate',
    })

    fake.states.set(`activity-file-${hashOf(fit)}`, 'deleted')
    expect(await (await start(fake)).send('a.fit', fit)).toMatchObject({
      message: 'a.fit: Deleted in Aurboda',
      outcome: 'skipped',
    })
    expect(fake.activities).toHaveLength(1)
  })

  test('types a virtual ride (Zwift) as stationary biking', async () => {
    const { fake, send } = await start()

    await send(
      'zwift.fit',
      encodeActivityFit({ sport: 'cycling', start: START, subSport: 'virtualActivity' }),
    )

    expect(fake.activities[0]).toMatchObject({
      activity_type: 'biking_stationary',
      title: 'Biking Stationary 10min',
    })
  })

  test('skips a FIT file without an activity', async () => {
    const { fake, send } = await start()

    expect(await send('settings.fit', encodeMonitoringFit(START))).toMatchObject({
      message: 'settings.fit: No activity in the file',
      outcome: 'skipped',
    })
    expect(fake.activities).toEqual([])
  })

  test('fails a gzip file that does not inflate, and imports it when sent again whole', async () => {
    const { send } = await start()
    const broken = new Uint8Array(gzipSync(fit)).subarray(0, 40)

    expect(await send('a.fit.gz', broken)).toMatchObject({
      outcome: 'failed',
      run: { counts: { failed: 1 } },
    })
    expect(await send('a.fit.gz', new Uint8Array(gzipSync(fit)))).toMatchObject({ outcome: 'imported' })
  })
})

describe('activity files import: the same session from another source', () => {
  const fit = encodeActivityFit({ start: START })
  const garminRun: Activity & { id: string } = {
    activity_type: 'running',
    end_time: new Date('2026-05-01T06:10:20Z'),
    external_id: 'garmin-activity-1',
    id: '00000000-0000-4000-8000-000000000001',
    source: 'garmin',
    start_time: new Date('2026-05-01T06:00:30Z'),
  }

  test('adds the route to one without a track, its times from the stored start', async () => {
    const fake = fakeArchiveImport()
    fake.activities.push(garminRun)
    const { send } = await start(fake)

    expect(await send('a.fit', fit)).toMatchObject({
      activity_id: garminRun.id,
      message: 'a.fit: Already in Aurboda from garmin; route added from the file',
      outcome: 'updated',
    })
    expect(fake.activities).toHaveLength(1)
    expect(fake.timeSeries).toEqual([])
    expect(fake.tracks).toMatchObject([
      { activity_id: garminRun.id, full_resolution: true, source: 'aurboda' },
    ])
    expect(fake.tracks[0].ewkt).toContain('11.97 57.7 0 0')
  })

  test('leaves one with a track as it is', async () => {
    const fake = fakeArchiveImport()
    fake.activities.push(garminRun)
    fake.tracks.push({
      activity_id: garminRun.id,
      ewkt: 'SRID=4326;LINESTRING ZM(0 0 0 0, 1 1 0 1)',
      full_resolution: true,
      source: 'garmin',
    })
    const { send } = await start(fake)

    expect(await send('a.fit', fit)).toMatchObject({
      activity_id: garminRun.id,
      message: 'a.fit: Already in Aurboda from garmin',
      outcome: 'duplicate',
    })
    expect(fake.tracks).toHaveLength(1)
    expect(fake.locations).toEqual([])
  })
})

describe('activity files import: GPX and TCX', () => {
  test('takes a GPX file’s name as the title', async () => {
    const { fake, send } = await start()

    expect(await send('run.gpx', fixture('strava-run.gpx'))).toMatchObject({ outcome: 'imported' })
    expect(fake.activities[0]).toMatchObject({
      activity_type: 'running',
      data: { source_detail: 'gpx_import' },
      title: 'Lunch Run',
    })
    expect(fake.tracks).toHaveLength(1)
  })

  test('stores a TCX ride with its calories, distance, power and speed', async () => {
    const { fake, send } = await start()

    await send('ride.tcx.gz', new Uint8Array(gzipSync(fixture('ride.tcx'))))

    expect(fake.activities[0]).toMatchObject({
      activity_type: 'biking',
      data: { calories: 180, distance: 3010, source_detail: 'tcx_import' },
      title: 'Biking 15min',
    })
    expect(new Set(fake.timeSeries.map((p) => p.metric))).toEqual(
      new Set(['heart_rate', 'cadence', 'power', 'speed', 'elevation']),
    )
  })

  test('stores a session without positions, and without distance, as a workout without a track', async () => {
    const { fake, send } = await start()

    await send('gym.tcx', fixture('weight-training.tcx'))

    expect(fake.activities[0]).toMatchObject({
      activity_type: 'exercise',
      data: { calories: 608, source_detail: 'tcx_import' },
    })
    expect(fake.activities[0].data).not.toHaveProperty('distance')
    expect(fake.tracks).toEqual([])
    expect(fake.locations).toEqual([])
  })
})
