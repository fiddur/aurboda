import { ARCHIVE_IMPORT_COMPLETE_BATCH } from '@aurboda/api-spec'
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
    expect(completed.counts).toEqual({ duplicate: 1, failed: 1, imported: 4, indexed: 0, skipped: 1 })

    const byKey = new Map(fake.items(run.id).map((item) => [item.key, item]))
    expect(byKey.get('activities/14000000002.fit.gz')).toMatchObject({
      message: 'Already in Aurboda',
      outcome: 'duplicate',
    })
    expect(byKey.get('activities/14000000004.bin.gz')).toMatchObject({
      message: 'Imported from activities.csv; its file was not in the archive',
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

describe('stravaActivityFromArchive', () => {
  const gpx = () =>
    parseActivityFileBytes(read('..', 'activity-files', '__fixtures__', 'strava-run.gpx'), 'x')!

  test('takes the row first, the file for the start and what the row lacks', () => {
    const activity = stravaActivityFromArchive(
      { activity_id: '9', elapsed_time: 30, start_time: '2025-05-12T08:53:00.000Z', type: 'Trail Run' },
      gpx(),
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

  test('is null without samples', () => {
    expect(stravaStreamsFromSamples(start, [])).toBeNull()
  })
})
