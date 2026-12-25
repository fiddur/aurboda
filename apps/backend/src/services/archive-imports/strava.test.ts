import { ARCHIVE_IMPORT_COMPLETE_BATCH } from '@aurboda/api-spec'
import { randomUUID } from 'node:crypto'
import { readFileSync } from 'node:fs'
import { join } from 'node:path'
import { gzipSync } from 'node:zlib'
import { describe, expect, test } from 'vitest'

import type { ActivitySample } from '../activity-files/parse.ts'

import { fakeArchiveImport } from '../../test/fake-archive-import-deps.ts'
import { parseActivityFileBytes } from '../activity-files/parse.ts'
import {
  checkArchiveImportPaths,
  completeArchiveImport,
  importArchiveFile,
  listArchiveImportItems,
  startArchiveImport,
} from './index.ts'
import { stravaActivityFromArchive, stravaStreamsFromSamples } from './strava.ts'

const USER = 'alice'
const here = import.meta.dirname
const read = (...path: string[]) => readFileSync(join(here, ...path))
const csvBase64 = () => read('__fixtures__', 'strava-activities.csv').toString('base64')
const fileBase64 = (name: string, gzip = false) => {
  const bytes = read('..', 'activity-files', '__fixtures__', name)
  return (gzip ? gzipSync(bytes) : bytes).toString('base64')
}

const unwrap = <T>(result: { ok: true; value: T } | { ok: false; error: string }): T => {
  if (!result.ok) throw new Error(result.error)
  return result.value
}

const startWithIndex = async (fake = fakeArchiveImport(), csv = csvBase64()) => {
  const run = await startArchiveImport(USER, 'strava', fake.deps)
  const index = unwrap(
    await importArchiveFile(
      USER,
      run.id,
      { content_base64: csv, path: 'export_1/activities.csv' },
      fake.deps,
    ),
  )
  return { fake, index, run }
}

const send = async (
  fake: ReturnType<typeof fakeArchiveImport>,
  runId: string,
  path: string,
  content: string,
) => unwrap(await importArchiveFile(USER, runId, { content_base64: content, path }, fake.deps))

describe('Strava archive import', () => {
  test('index, check, import and complete', async () => {
    const fake = fakeArchiveImport()
    fake.states.set('strava-activity-12345678902', 'live')
    const { index, run } = await startWithIndex(fake)

    expect(index).toMatchObject({ message: '6 activities listed', outcome: 'indexed' })
    expect(index.run.counts.indexed).toBe(6)
    expect(index.run.warnings).toEqual([
      '1 row(s) of activities.csv have no valid Activity ID and were left out',
    ])

    const check = unwrap(
      await checkArchiveImportPaths(
        USER,
        run.id,
        [
          'export_1/activities.csv',
          'export_1/activities/14000000001.gpx',
          'export_1/activities/14000000002.fit.gz',
          'export_1/activities/14000000004.bin.gz',
          'export_1/activities/99.gpx',
          'export_1/media/1.jpg',
        ],
        fake.deps,
      ),
    )
    expect(check.needed).toEqual([
      'export_1/activities.csv',
      'export_1/activities/14000000001.gpx',
      'export_1/activities/14000000004.bin.gz',
    ])

    const imported = await send(
      fake,
      run.id,
      'export_1/activities/14000000001.gpx',
      fileBase64('strava-run.gpx'),
    )
    expect(imported).toMatchObject({ outcome: 'imported', path: 'export_1/activities/14000000001.gpx' })
    expect(fake.activities).toHaveLength(1)
    expect(fake.activities[0]).toMatchObject({
      activity_type: 'running',
      data: { distance: 4210.5, elapsed_time: 1430, strava_activity_id: '12345678901' },
      external_id: 'strava-activity-12345678901',
      id: imported.activity_id,
      source: 'strava',
      start_time: new Date('2025-05-12T08:54:00Z'),
      title: 'Lunch Run',
    })
    expect(fake.rawRecords[0].data).toMatchObject({ archive_import: true, id: '12345678901', manual: false })
    expect(fake.timeSeries.filter((p) => p.metric === 'heart_rate').map((p) => p.value)).toEqual([
      100, 112, 121,
    ])
    expect(fake.locations).toHaveLength(1)
    expect(fake.tracks).toHaveLength(1)
    expect(fake.mutated).toEqual([
      {
        end: new Date('2025-05-12T09:17:50Z'),
        start: new Date('2025-05-12T08:54:00Z'),
        type: '*',
        user: USER,
      },
    ])

    const again = await send(
      fake,
      run.id,
      'export_1/activities/14000000001.gpx',
      fileBase64('strava-run.gpx'),
    )
    expect(again).toMatchObject({ activity_id: imported.activity_id, outcome: 'imported' })
    expect(fake.activities).toHaveLength(1)

    const notListed = await send(fake, run.id, 'export_1/activities/99.gpx', fileBase64('strava-run.gpx'))
    expect(notListed).toMatchObject({ message: 'Not listed in activities.csv', outcome: 'skipped' })

    const completed = unwrap(await completeArchiveImport(USER, run.id, fake.deps))
    expect(completed.status).toBe('completed')
    expect(completed.counts).toEqual({
      duplicate: 1,
      failed: 1,
      imported: 4,
      indexed: 0,
      skipped: 1,
      updated: 0,
    })

    const byKey = new Map(fake.items(run.id).map((item) => [item.key, item]))
    expect(byKey.get('activities/14000000002.fit.gz')).toMatchObject({
      message: 'Already in Aurboda',
      outcome: 'duplicate',
    })
    expect(byKey.get('activities/14000000004.bin.gz')).toMatchObject({
      message: 'Imported from activities.csv without its file; choose the archive again to add it',
      outcome: 'imported',
    })
    const unsent = fake.activities.find((a) => a.external_id === 'strava-activity-12345678904')
    expect(unsent).toMatchObject({ start_time: new Date('2023-10-16T09:57:56Z'), title: 'Testing, "quoted"' })
    expect(fake.rawRecords.find((r) => (r.data as { id?: string }).id === '12345678904')?.data).toMatchObject(
      { manual: false },
    )
    expect(byKey.get('activities/99.gpx')).toMatchObject({ outcome: 'skipped' })
    expect(byKey.get('row:12345678905')).toMatchObject({
      message: 'Unrecognised Activity Date: "16 okt. 2023 09:57:56"',
      outcome: 'failed',
    })
    expect(byKey.get('row:12345678903')).toMatchObject({ outcome: 'imported' })
    const gym = fake.activities.find((a) => a.external_id === 'strava-activity-12345678903')
    expect(gym).toMatchObject({
      activity_type: 'strength_training',
      end_time: new Date('2026-02-03T19:19:27Z'),
      start_time: new Date('2026-02-03T18:15:00Z'),
      title: 'Gym',
    })
    expect(fake.rawRecords.at(-1)?.data).toMatchObject({ manual: true })

    const failed = unwrap(
      await listArchiveImportItems(USER, run.id, { limit: 10, outcome: 'failed' }, fake.deps),
    )
    expect(failed.map((item) => item.key)).toEqual(['row:12345678905'])
  })

  test('imports a GPX stored as .bin.gz, sent gzipped again', async () => {
    const { fake, run } = await startWithIndex()
    const result = unwrap(
      await importArchiveFile(
        USER,
        run.id,
        {
          content_base64: gzipSync(read('..', 'activity-files', '__fixtures__', 'oura.bin')).toString(
            'base64',
          ),
          path: 'activities/14000000004.bin.gz',
        },
        fake.deps,
      ),
    )

    expect(result.outcome).toBe('imported')
    expect(fake.activities[0]).toMatchObject({
      activity_type: 'running_treadmill',
      start_time: new Date('2023-10-16T09:57:56Z'),
      title: 'Testing, "quoted"',
    })
  })

  test('an activity deleted in Aurboda is skipped at check, and is not needed', async () => {
    const fake = fakeArchiveImport()
    fake.states.set('strava-activity-12345678901', 'deleted')
    const { run } = await startWithIndex(fake)

    const check = unwrap(
      await checkArchiveImportPaths(USER, run.id, ['activities/14000000001.gpx'], fake.deps),
    )

    expect(check.needed).toEqual([])
    expect(fake.items(run.id).find((item) => item.key === 'activities/14000000001.gpx')).toMatchObject({
      message: 'Deleted in Aurboda',
      outcome: 'skipped',
    })
  })

  test('an activity that arrived after the check is a duplicate on import', async () => {
    const { fake, run } = await startWithIndex()
    fake.states.set('strava-activity-12345678901', 'live')

    const result = await send(fake, run.id, 'activities/14000000001.gpx', fileBase64('strava-run.gpx'))

    expect(result).toMatchObject({ message: 'Already in Aurboda', outcome: 'duplicate' })
    expect(fake.activities).toEqual([])
  })

  test('an insert that hits a row deleted in Aurboda is skipped', async () => {
    const { fake, run } = await startWithIndex()
    fake.tombstones.add('strava-activity-12345678901')

    const result = await send(fake, run.id, 'activities/14000000001.gpx', fileBase64('strava-run.gpx'))

    expect(result).toMatchObject({ message: 'Deleted in Aurboda', outcome: 'skipped' })
    expect(fake.mutated).toEqual([])
  })

  test('a file without an activity is skipped; one that cannot be read fails', async () => {
    const { fake, run } = await startWithIndex()

    const empty = await send(
      fake,
      run.id,
      'activities/14000000001.gpx',
      Buffer.from('hello').toString('base64'),
    )
    const broken = await send(
      fake,
      run.id,
      'activities/14000000002.fit.gz',
      Buffer.from([0x1f, 0x8b, 1, 2, 3, 4]).toString('base64'),
    )

    expect(empty).toMatchObject({ message: 'No activity in activities/14000000001.gpx', outcome: 'skipped' })
    expect(broken.outcome).toBe('failed')
    expect(broken.message).toBeTruthy()
    expect(fake.activities).toEqual([])
  })

  test('complete imports at most a batch of rows per call, the import staying open while more remain', async () => {
    const rows = Array.from(
      { length: ARCHIVE_IMPORT_COMPLETE_BATCH + 1 },
      (_, i) => `${1000 + i},"Mar 4, 2019, 7:12:34 AM",Walk\n`,
    )
    const { fake, run } = await startWithIndex(
      fakeArchiveImport(),
      Buffer.from(`Activity ID,Activity Date,Activity Type\n${rows.join('')}`).toString('base64'),
    )

    const first = unwrap(await completeArchiveImport(USER, run.id, fake.deps))
    expect(first).toMatchObject({
      counts: { imported: ARCHIVE_IMPORT_COMPLETE_BATCH, indexed: 1 },
      status: 'open',
    })
    expect(fake.activities).toHaveLength(ARCHIVE_IMPORT_COMPLETE_BATCH)

    const second = unwrap(await completeArchiveImport(USER, run.id, fake.deps))
    expect(second).toMatchObject({
      counts: { imported: ARCHIVE_IMPORT_COMPLETE_BATCH + 1, indexed: 0 },
      status: 'completed',
    })
  })

  test('an activities.csv without Activity ID fails, recording nothing', async () => {
    const { fake, index } = await startWithIndex(
      fakeArchiveImport(),
      Buffer.from('Name,Filename\nRun,activities/1.gpx\n').toString('base64'),
    )

    expect(index).toMatchObject({ message: 'activities.csv has no Activity ID column', outcome: 'failed' })
    expect(index.run.counts.indexed).toBe(0)
    expect(fake.activities).toEqual([])
  })
})

describe('Strava archive import over activities synced with a coarse route', () => {
  const RUN_START = new Date('2025-05-12T08:54:00Z')
  const RUN_END = new Date('2025-05-12T09:17:50Z')
  const COARSE = 'SRID=4326;LINESTRING ZM(18.06 59.33 0 0, 18.0603 59.3302 0 10)'

  /**
   * A Strava activity synced through the API, with a track of that quality (none without one) and, with
   * `samples`, a time series from its streams.
   */
  const stored = (
    fake: ReturnType<typeof fakeArchiveImport>,
    stravaId: string,
    track: 'full' | 'approximate' | 'none',
    { samples = false, state = 'live' }: { samples?: boolean; state?: 'live' | 'deleted' } = {},
  ) => {
    const id = randomUUID()
    const externalId = `strava-activity-${stravaId}`
    fake.activities.push({
      activity_type: 'running',
      data: { distance: 4200, strava_activity_id: stravaId },
      end_time: RUN_END,
      external_id: externalId,
      id,
      source: 'strava',
      start_time: RUN_START,
      title: 'Synced Run',
    })
    fake.states.set(externalId, state)
    if (track !== 'none') {
      fake.tracks.push({ activity_id: id, ewkt: COARSE, full_resolution: track === 'full', source: 'strava' })
    }
    if (samples) {
      fake.timeSeries.push({
        metric: 'heart_rate',
        source: 'strava',
        time: new Date(RUN_START.getTime() + 60_000),
        unit: 'bpm',
        value: 130,
      })
    }
    return id
  }

  test('one with an approximate route is needed, and its file replaces the route, leaving the row', async () => {
    const fake = fakeArchiveImport()
    const id = stored(fake, '12345678901', 'approximate')
    const { run } = await startWithIndex(fake)

    const check = unwrap(
      await checkArchiveImportPaths(USER, run.id, ['export_1/activities/14000000001.gpx'], fake.deps),
    )
    expect(check.needed).toEqual(['export_1/activities/14000000001.gpx'])

    const result = await send(
      fake,
      run.id,
      'export_1/activities/14000000001.gpx',
      fileBase64('strava-run.gpx'),
    )

    expect(result).toMatchObject({
      activity_id: id,
      message: 'Route updated to full resolution from the archive',
      outcome: 'updated',
    })
    expect(result.run.counts.updated).toBe(1)
    expect(fake.activities).toHaveLength(1)
    expect(fake.activities[0]).toMatchObject({ data: { distance: 4200 }, id, title: 'Synced Run' })
    expect(fake.rawRecords).toEqual([])
    expect(fake.tracks.at(-1)).toEqual({
      activity_id: id,
      ewkt: 'SRID=4326;LINESTRING ZM(18.06 59.33 12.4 0, 18.06015 59.33008 12.8 5, 18.06031 59.33017 13.1 10)',
      full_resolution: true,
      source: 'strava',
    })
    expect(fake.timeSeries.filter((p) => p.metric === 'heart_rate').map((p) => p.value)).toEqual([
      100, 112, 121,
    ])
    expect(fake.mutated).toEqual([{ end: RUN_END, start: RUN_START, type: '*', user: USER }])

    const again = await send(
      fake,
      run.id,
      'export_1/activities/14000000001.gpx',
      fileBase64('strava-run.gpx'),
    )
    expect(again).toMatchObject({ activity_id: id, outcome: 'updated' })
    expect(fake.tracks).toHaveLength(2)

    const completed = unwrap(await completeArchiveImport(USER, run.id, fake.deps))
    expect(completed.counts).toMatchObject({ updated: 1 })

    const { run: next } = await startWithIndex(fake)
    const recheck = unwrap(
      await checkArchiveImportPaths(USER, next.id, ['export_1/activities/14000000001.gpx'], fake.deps),
    )
    expect(recheck.needed).toEqual([])
  })

  test.each([
    ['a full-resolution route', 'full', {}, { message: 'Already in Aurboda', outcome: 'duplicate' }],
    [
      'no route and its samples',
      'none',
      { samples: true },
      { message: 'Already in Aurboda', outcome: 'duplicate' },
    ],
    [
      'an approximate route, deleted',
      'approximate',
      { state: 'deleted' },
      { message: 'Deleted in Aurboda', outcome: 'skipped' },
    ],
  ] as const)('one with %s is settled at check and not needed', async (_, track, options, outcome) => {
    const fake = fakeArchiveImport()
    stored(fake, '12345678901', track, options)
    const { run } = await startWithIndex(fake)

    const check = unwrap(
      await checkArchiveImportPaths(USER, run.id, ['activities/14000000001.gpx'], fake.deps),
    )

    expect(check.needed).toEqual([])
    expect(fake.items(run.id).find((item) => item.key === 'activities/14000000001.gpx')).toMatchObject(
      outcome,
    )
    expect(fake.tracks).toHaveLength(track === 'none' ? 0 : 1)
  })

  test('one with an approximate route and its samples, whose file has no positions, stays as it is', async () => {
    const fake = fakeArchiveImport()
    stored(fake, '12345678906', 'approximate', { samples: true })
    const { run } = await startWithIndex(fake)

    const result = await send(
      fake,
      run.id,
      'activities/14000000006.tcx.gz',
      fileBase64('weight-training.tcx', true),
    )

    expect(result).toMatchObject({ message: 'The file has no route either', outcome: 'duplicate' })
    expect(fake.tracks).toHaveLength(1)
    expect(fake.timeSeries).toHaveLength(1)
    expect(fake.mutated).toEqual([])
  })

  test('one with an approximate route and no samples gets the samples of a file without positions', async () => {
    const fake = fakeArchiveImport()
    const id = stored(fake, '12345678906', 'approximate')
    const { run } = await startWithIndex(fake)

    const result = await send(
      fake,
      run.id,
      'activities/14000000006.tcx.gz',
      fileBase64('weight-training.tcx', true),
    )

    expect(result).toMatchObject({
      activity_id: id,
      message: 'Samples added from its file in the archive',
      outcome: 'updated',
    })
    expect(fake.tracks).toHaveLength(1)
    expect(fake.timeSeries.map((p) => p.value)).toEqual([71, 74, 90])
    expect(fake.detailSynced).toEqual([id])
  })

  /** A file of the row 12345678906 with two samples, only the first of them positioned: no line to draw. */
  const onePosition = () =>
    gzipSync(`<?xml version="1.0" encoding="UTF-8"?>
<TrainingCenterDatabase xmlns="http://www.garmin.com/xmlschemas/TrainingCenterDatabase/v2"><Activities>
<Activity Sport="Running"><Id>2025-05-12T08:54:00Z</Id><Lap StartTime="2025-05-12T08:54:00Z"><Track>
<Trackpoint><Time>2025-05-12T08:54:01Z</Time><Position><LatitudeDegrees>59.33</LatitudeDegrees>
<LongitudeDegrees>18.06</LongitudeDegrees></Position><HeartRateBpm><Value>100</Value></HeartRateBpm></Trackpoint>
<Trackpoint><Time>2025-05-12T08:55:01Z</Time><HeartRateBpm><Value>110</Value></HeartRateBpm></Trackpoint>
</Track></Lap></Activity></Activities></TrainingCenterDatabase>`).toString('base64')

  test('one with an approximate route and its samples, whose file makes no route, stays a duplicate', async () => {
    const fake = fakeArchiveImport()
    stored(fake, '12345678906', 'approximate', { samples: true })
    const { run } = await startWithIndex(fake)

    const result = await send(fake, run.id, 'activities/14000000006.tcx.gz', onePosition())

    expect(result).toMatchObject({ message: 'The file has no route either', outcome: 'duplicate' })
    expect(result.run.counts).toMatchObject({ duplicate: 1, updated: 0 })
    expect(fake.tracks).toEqual([expect.objectContaining({ ewkt: COARSE, full_resolution: false })])
    expect(fake.activities[0].data).toMatchObject({ distance: 4200, route_checked: true })
  })

  test.each([
    ['its samples', { samples: true }],
    ['no samples', {}],
  ] as const)(
    'one with an approximate route and %s, whose file made no route, is not asked for again',
    async (_, options) => {
      const path = 'activities/14000000006.tcx.gz'
      const fake = fakeArchiveImport()
      stored(fake, '12345678906', 'approximate', options)
      const { run } = await startWithIndex(fake)
      expect(unwrap(await checkArchiveImportPaths(USER, run.id, [path], fake.deps)).needed).toEqual([path])
      await send(fake, run.id, path, onePosition())
      unwrap(await completeArchiveImport(USER, run.id, fake.deps))

      const { run: next } = await startWithIndex(fake)
      const check = unwrap(await checkArchiveImportPaths(USER, next.id, [path], fake.deps))

      expect(check.needed).toEqual([])
      expect(fake.items(next.id).find((item) => item.key === path)).toMatchObject({
        message: 'Already in Aurboda',
        outcome: 'duplicate',
      })
    },
  )

  test('one with an approximate route whose file holds no activity is asked for again', async () => {
    const path = 'activities/14000000001.gpx'
    const fake = fakeArchiveImport()
    stored(fake, '12345678901', 'approximate', { samples: true })
    const { run } = await startWithIndex(fake)
    await send(fake, run.id, path, Buffer.from('hello').toString('base64'))
    unwrap(await completeArchiveImport(USER, run.id, fake.deps))

    const { run: next } = await startWithIndex(fake)

    expect(unwrap(await checkArchiveImportPaths(USER, next.id, [path], fake.deps)).needed).toEqual([path])
    expect(fake.activities[0].data).not.toHaveProperty('route_checked')
  })

  test('one with an approximate route and no samples, whose file makes no route, gets the samples only', async () => {
    const fake = fakeArchiveImport()
    const id = stored(fake, '12345678906', 'approximate')
    const { run } = await startWithIndex(fake)

    const result = await send(fake, run.id, 'activities/14000000006.tcx.gz', onePosition())

    expect(result).toMatchObject({
      activity_id: id,
      message: 'Samples added from its file in the archive',
      outcome: 'updated',
    })
    expect(fake.tracks).toEqual([expect.objectContaining({ ewkt: COARSE, full_resolution: false })])
    expect(fake.timeSeries.filter((p) => p.metric === 'heart_rate').map((p) => p.value)).toEqual([100, 110])
    expect(fake.detailSynced).toEqual([id])
  })

  test.each([
    ['its samples', { samples: true }],
    ['no samples', {}],
  ] as const)(
    'one with an approximate route and %s, whose file holds no activity, is skipped as on an insert',
    async (_, options) => {
      const fake = fakeArchiveImport()
      stored(fake, '12345678901', 'approximate', options)
      const { run } = await startWithIndex(fake)

      const result = await send(
        fake,
        run.id,
        'activities/14000000001.gpx',
        Buffer.from('hello').toString('base64'),
      )

      expect(result).toMatchObject({
        message: 'No activity in activities/14000000001.gpx',
        outcome: 'skipped',
      })
      expect(fake.tracks).toHaveLength(1)
      expect(fake.mutated).toEqual([])
    },
  )

  test('one with an approximate route whose file was not sent is a duplicate at complete', async () => {
    const fake = fakeArchiveImport()
    stored(fake, '12345678901', 'approximate')
    const { run } = await startWithIndex(fake)

    await completeArchiveImport(USER, run.id, fake.deps)

    expect(fake.items(run.id).find((item) => item.key === 'activities/14000000001.gpx')).toMatchObject({
      message: 'Already in Aurboda',
      outcome: 'duplicate',
    })
    expect(fake.tracks).toHaveLength(1)
  })
})

describe('Strava archive import over activities imported without their file', () => {
  const GPX = 'export_1/activities/14000000001.gpx'
  const TCX = 'export_1/activities/14000000006.tcx.gz'

  const check = async (fake: ReturnType<typeof fakeArchiveImport>, runId: string, paths: string[]) =>
    unwrap(await checkArchiveImportPaths(USER, runId, paths, fake.deps)).needed
  const itemOf = (fake: ReturnType<typeof fakeArchiveImport>, runId: string, key: string) =>
    fake.items(runId).find((item) => item.key === key)
  const idOf = (fake: ReturnType<typeof fakeArchiveImport>, stravaId: string) =>
    fake.activities.find((a) => a.external_id === `strava-activity-${stravaId}`)?.id

  /** A run whose files all fail to arrive, so that complete imports every row from activities.csv alone. */
  const listOnly = async () => {
    const { fake, run } = await startWithIndex()
    expect(await check(fake, run.id, [GPX, TCX])).toEqual([GPX, TCX])
    unwrap(await completeArchiveImport(USER, run.id, fake.deps))
    return { fake, run }
  }

  test('a later run asks for their files and adds the samples, with and without a route', async () => {
    const { fake, run } = await listOnly()
    expect(itemOf(fake, run.id, 'activities/14000000001.gpx')).toMatchObject({
      message: 'Imported from activities.csv without its file; choose the archive again to add it',
      outcome: 'imported',
    })
    const imported = fake.activities.length
    const mutated = fake.mutated.length
    expect(fake.timeSeries).toEqual([])
    expect(fake.tracks).toEqual([])

    const { run: next } = await startWithIndex(fake)
    expect(await check(fake, next.id, [GPX, TCX])).toEqual([GPX, TCX])

    const outdoor = await send(fake, next.id, GPX, fileBase64('strava-run.gpx'))
    const indoor = await send(fake, next.id, TCX, fileBase64('weight-training.tcx', true))

    const runId = idOf(fake, '12345678901')
    const strengthId = idOf(fake, '12345678906')
    expect(outdoor).toMatchObject({
      activity_id: runId,
      message: 'Samples added from its file in the archive',
      outcome: 'updated',
    })
    expect(indoor).toMatchObject({
      activity_id: strengthId,
      message: 'Samples added from its file in the archive',
      outcome: 'updated',
    })
    expect(fake.activities).toHaveLength(imported)
    expect(fake.timeSeries.filter((p) => p.metric === 'heart_rate').map((p) => p.value)).toEqual([
      100, 112, 121, 71, 74, 90,
    ])
    expect(fake.tracks).toMatchObject([{ activity_id: runId, full_resolution: true, source: 'strava' }])
    expect(fake.locations).toHaveLength(1)
    expect(fake.mutated.slice(mutated)).toEqual([
      {
        end: new Date('2025-05-12T09:17:50Z'),
        start: new Date('2025-05-12T08:54:00Z'),
        type: '*',
        user: USER,
      },
      {
        end: new Date('2026-01-28T09:44:37Z'),
        start: new Date('2026-01-28T08:40:10Z'),
        type: '*',
        user: USER,
      },
    ])

    const completed = unwrap(await completeArchiveImport(USER, next.id, fake.deps))
    expect(completed.counts).toMatchObject({ imported: 0, updated: 2 })

    const { run: third } = await startWithIndex(fake)
    expect(await check(fake, third.id, [GPX, TCX])).toEqual([])
    expect(itemOf(fake, third.id, 'activities/14000000006.tcx.gz')).toMatchObject({
      message: 'Already in Aurboda',
      outcome: 'duplicate',
    })
  })

  test('a file with no samples is settled as a duplicate and not asked for again', async () => {
    const { fake } = await listOnly()
    const mutated = fake.mutated.length
    const { run: next } = await startWithIndex(fake)
    expect(await check(fake, next.id, [TCX])).toEqual([TCX])
    const timesOnly = `<?xml version="1.0" encoding="UTF-8"?>
<TrainingCenterDatabase xmlns="http://www.garmin.com/xmlschemas/TrainingCenterDatabase/v2"><Activities>
<Activity Sport="Other"><Id>2026-01-28T08:40:10Z</Id><Lap StartTime="2026-01-28T08:40:10Z"><Track>
<Trackpoint><Time>2026-01-28T08:40:11Z</Time></Trackpoint><Trackpoint><Time>2026-01-28T08:41:11Z</Time></Trackpoint>
</Track></Lap></Activity></Activities></TrainingCenterDatabase>`

    const result = await send(fake, next.id, TCX, gzipSync(timesOnly).toString('base64'))

    expect(result).toMatchObject({ message: 'The file has no samples either', outcome: 'duplicate' })
    expect(fake.timeSeries).toEqual([])
    expect(fake.mutated).toHaveLength(mutated)
    const { run: third } = await startWithIndex(fake)
    expect(await check(fake, third.id, [TCX])).toEqual([])
  })

  test('one imported with its file is not asked for by a later run', async () => {
    const { fake, run } = await startWithIndex()
    await send(fake, run.id, GPX, fileBase64('strava-run.gpx'))
    unwrap(await completeArchiveImport(USER, run.id, fake.deps))

    const { run: next } = await startWithIndex(fake)

    expect(await check(fake, next.id, [GPX, TCX])).toEqual([TCX])
    expect(itemOf(fake, next.id, 'activities/14000000001.gpx')).toMatchObject({
      message: 'Already in Aurboda',
      outcome: 'duplicate',
    })
  })
})

describe('stravaActivityFromArchive', () => {
  const gpx = async () =>
    (await parseActivityFileBytes(read('..', 'activity-files', '__fixtures__', 'strava-run.gpx'), 'x'))!

  test('takes the row first, the file for the start and what the row lacks', async () => {
    const activity = stravaActivityFromArchive(
      { activity_id: '9', elapsed_time: 30, start_time: '2025-05-12T08:53:00.000Z', type: 'Trail Run' },
      await gpx(),
    )

    expect(activity).toMatchObject({
      archive_import: true,
      average_heartrate: 111,
      distance: 0,
      elapsed_time: 30,
      end_latlng: [59.33017, 18.06031],
      has_heartrate: true,
      id: '9',
      manual: false,
      max_heartrate: 121,
      moving_time: 30,
      name: 'Lunch Run',
      sport_type: 'TrailRun',
      start_date: '2025-05-12T08:54:00.000Z',
      start_latlng: [59.33, 18.06],
      type: 'TrailRun',
    })
  })

  test('without a file: from the row alone, named by its type; without a date there is none', () => {
    expect(
      stravaActivityFromArchive(
        { activity_id: '9', moving_time: 50, start_time: '2025-01-01T10:00:00.000Z', type: 'Yoga' },
        null,
      ),
    ).toMatchObject({
      end_latlng: null,
      has_heartrate: false,
      manual: true,
      moving_time: 50,
      name: 'Yoga',
      start_latlng: null,
    })
    expect(stravaActivityFromArchive({ activity_id: '9' }, null)).toBeNull()
  })
})

describe('stravaStreamsFromSamples', () => {
  const start = new Date('2024-01-01T00:00:00Z')
  const at = (seconds: number) => new Date(start.getTime() + seconds * 1000)

  test('aligns every stream with time, null where a sample has no value', () => {
    const samples: ActivitySample[] = [
      { heart_rate: 100, time: at(0) },
      { altitude: 12, heart_rate: 101, lat: 59.3, lon: 18.1, time: at(1.4) },
      { lat: 59.31, lon: 18.11, time: at(2.6) },
    ]

    const streams = stravaStreamsFromSamples(start, samples)!

    expect(Object.keys(streams).sort()).toEqual(['altitude', 'heartrate', 'latlng', 'time'])
    expect(streams.time.data).toEqual([0, 1, 3])
    expect(streams.latlng.data).toEqual([null, [59.3, 18.1], [59.31, 18.11]])
    expect(streams.heartrate.data).toEqual([100, 101, null])
    expect(streams.altitude.data).toEqual([null, 12, null])
  })

  test('is null without samples, or when none has a value or a position', () => {
    expect(stravaStreamsFromSamples(start, [])).toBeNull()
    expect(stravaStreamsFromSamples(start, [{ time: at(0) }, { time: at(1) }])).toBeNull()
  })
})
