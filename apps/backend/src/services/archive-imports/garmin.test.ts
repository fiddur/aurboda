import { ARCHIVE_IMPORT_COMPLETE_BATCH } from '@aurboda/api-spec'
import { readFileSync } from 'node:fs'
import { join } from 'node:path'
import { describe, expect, test } from 'vitest'

import { fakeArchiveImport } from '../../test/fake-archive-import-deps.ts'
import { encodeActivityFit, encodeMonitoringFit } from './__fixtures__/garmin-fit.ts'
import {
  checkArchiveImportPaths,
  completeArchiveImport,
  importArchiveFile,
  startArchiveImport,
} from './index.ts'

const USER = 'alice'
const INDEX = 'DI_CONNECT/DI-Connect-Fitness/someone@example.com_0_summarizedActivities.json'
const UPLOADS = 'DI_CONNECT/DI-Connect-Uploaded-Files/UploadedFiles_0-_Part1.zip'
const SLEEP = 'DI_CONNECT/DI-Connect-Wellness/2026-08-01_2026-11-09_12345_sleepData.json'
const UDS = 'DI_CONNECT/DI-Connect-Aggregator/UDSFile_2026-08-01_2026-11-09.json'

const RUN_START = new Date('2026-09-01T06:00:00Z')
const STRENGTH_START = new Date('2026-09-02T17:00:00Z')
const UNLISTED_START = new Date('2026-09-03T08:00:00Z')
const GYM_START = new Date('2026-01-28T08:40:00Z')

const summarized = [
  {
    activityId: 12345678901,
    activityType: 'running',
    name: 'Morning Run',
    startTimeGmt: RUN_START.getTime() + 20_000,
  },
  {
    activityId: 22222222222,
    activityType: { typeKey: 'strength_training' },
    beginTimestamp: STRENGTH_START.getTime() + 600_000,
    name: 'Legs',
  },
  { activityId: 33333333333, activityType: 'walking', startTimeGmt: Date.parse('2026-08-01T10:00:00Z') },
  { activityId: 44444444444, activityType: 'walking', startTimeGmt: Date.parse('2026-08-02T10:00:00Z') },
  { activityId: 55555555555, activityType: 'yoga', startTimeGmt: Date.parse('2026-08-03T10:00:00Z') },
  {
    activityId: 66666666666,
    activityType: 'strength_training',
    name: 'Gym',
    startTimeGmt: GYM_START.getTime(),
  },
  { name: 'No id' },
]

const json = (value: unknown) => Buffer.from(JSON.stringify(value))
const base64 = (bytes: Uint8Array) => Buffer.from(bytes).toString('base64')
const tcx = () =>
  readFileSync(join(import.meta.dirname, '..', 'activity-files', '__fixtures__', 'weight-training.tcx'))

const unwrap = <T>(result: { ok: true; value: T } | { ok: false; error: string }): T => {
  if (!result.ok) throw new Error(result.error)
  return result.value
}

const send = async (
  fake: ReturnType<typeof fakeArchiveImport>,
  runId: string,
  path: string,
  bytes: Uint8Array,
) => unwrap(await importArchiveFile(USER, runId, { content_base64: base64(bytes), path }, fake.deps))

const startWithIndex = async (
  fake = fakeArchiveImport(),
  index: unknown = [{ summarizedActivitiesExport: summarized }],
) => {
  const run = await startArchiveImport(USER, 'garmin', fake.deps)
  const indexed = await send(fake, run.id, INDEX, json(index))
  return { fake, indexed, run }
}

const DAY = 86_400_000

const itemOf = (fake: ReturnType<typeof fakeArchiveImport>, runId: string, key: string) =>
  fake.items(runId).find((item) => item.key === key)

describe('Garmin export import: the activity list', () => {
  test('lists each activity under its id, warning about records without one; files merge', async () => {
    const { fake, indexed, run } = await startWithIndex()

    expect(indexed).toMatchObject({ message: '6 activities listed', outcome: 'indexed' })
    expect(indexed.run.warnings).toEqual([
      '1 record(s) of someone@example.com_0_summarizedActivities.json have no activityId and were left out',
    ])
    expect(itemOf(fake, run.id, 'activity:22222222222')?.data).toEqual({
      activity_id: 22222222222,
      name: 'Legs',
      start_ms: STRENGTH_START.getTime() + 600_000,
      type_key: 'strength_training',
    })

    const second = await send(
      fake,
      run.id,
      'DI_CONNECT/DI-Connect-Fitness/someone@example.com_1_summarizedActivities.json',
      json([{ activityId: 77777777777, activityType: 'cycling' }]),
    )
    expect(second.run.counts.indexed).toBe(7)
  })

  test('a file without a list, or that is no JSON, fails', async () => {
    const { indexed } = await startWithIndex(fakeArchiveImport(), { version: 1 })
    expect(indexed).toMatchObject({
      message: 'No activity list in someone@example.com_0_summarizedActivities.json: keys version',
      outcome: 'failed',
    })

    const fake = fakeArchiveImport()
    const run = await startArchiveImport(USER, 'garmin', fake.deps)
    expect((await send(fake, run.id, INDEX, Buffer.from('{'))).outcome).toBe('failed')
  })
})

describe('Garmin export import: check', () => {
  test('wellness files are needed; a file named by a listed activity in Aurboda is settled and left out', async () => {
    const fake = fakeArchiveImport()
    fake.states.set('garmin-activity-33333333333', 'live')
    fake.states.set('garmin-activity-44444444444', 'deleted')
    const { run } = await startWithIndex(fake)
    const paths = [
      `${UPLOADS}/someone_33333333333.fit`,
      `${UPLOADS}/someone_44444444444.fit`,
      `${UPLOADS}/someone_12345678901.fit`,
      `${UPLOADS}/someone_99999999999.fit`,
      `${UPLOADS}/2026-09-03-08-00-00.fit`,
      SLEEP,
      UDS,
      INDEX,
      'DI_CONNECT/DI-Connect-Fitness/someone_personalRecord.json',
    ]

    const { needed } = unwrap(await checkArchiveImportPaths(USER, run.id, paths, fake.deps))

    expect(needed).toEqual([
      `${UPLOADS}/someone_12345678901.fit`,
      `${UPLOADS}/someone_99999999999.fit`,
      `${UPLOADS}/2026-09-03-08-00-00.fit`,
      SLEEP,
      UDS,
      INDEX,
    ])
    expect(itemOf(fake, run.id, 'activity:33333333333')).toMatchObject({
      message: 'Already in Aurboda',
      outcome: 'duplicate',
    })
    expect(itemOf(fake, run.id, 'activity:44444444444')).toMatchObject({
      message: 'Deleted in Aurboda',
      outcome: 'skipped',
    })
  })

  test('a file an earlier completed run read as monitoring or found nothing in is settled and left out', async () => {
    const monitoring = `${UPLOADS}/someone_100.fit`
    const again = `${UPLOADS}/someone_102.fit`
    const empty = `${UPLOADS}/someone_103.fit`
    const internal = `${UPLOADS}/someone_104.fit`
    const broken = `${UPLOADS}/someone_101.fit`
    const paths = [monitoring, again, empty, internal, broken, SLEEP]
    const samples = { heartRates: [{ time: RUN_START, value: 61 }] }
    const { fake, run } = await startWithIndex()
    await send(fake, run.id, monitoring, encodeMonitoringFit(RUN_START, samples))
    await send(fake, run.id, again, encodeMonitoringFit(RUN_START, samples))
    await send(fake, run.id, empty, encodeMonitoringFit(RUN_START))
    await send(fake, run.id, internal, encodeMonitoringFit(RUN_START, { type: 44 }))
    await send(fake, run.id, broken, new Uint8Array([0x1f, 0x8b, 1, 2, 3]))
    expect(
      fake
        .items(run.id)
        .filter((item) => item.key.endsWith('.fit'))
        .map((i) => i.outcome),
    ).toEqual(['imported', 'duplicate', 'skipped', 'skipped', 'failed'])
    unwrap(await completeArchiveImport(USER, run.id, fake.deps))

    const { run: next } = await startWithIndex(fake)
    const { needed } = unwrap(await checkArchiveImportPaths(USER, next.id, paths, fake.deps))

    expect(needed).toEqual([broken, SLEEP])
    for (const path of [monitoring, again]) {
      expect(itemOf(fake, next.id, path)).toMatchObject({
        message: 'Its monitoring data was read by an earlier import',
        outcome: 'duplicate',
      })
    }
    for (const path of [empty, internal]) {
      expect(itemOf(fake, next.id, path)).toMatchObject({
        message: 'Read by an earlier import, which found no activity or monitoring data in it',
        outcome: 'skipped',
      })
    }
    expect(itemOf(fake, next.id, broken)).toBeUndefined()

    unwrap(await completeArchiveImport(USER, next.id, fake.deps))
    const { run: third } = await startWithIndex(fake)
    expect(unwrap(await checkArchiveImportPaths(USER, third.id, paths, fake.deps)).needed).toEqual([
      broken,
      SLEEP,
    ])
  })

  test('a file only a run from before monitoring files were read found no activity in is needed again', async () => {
    const monitoring = `${UPLOADS}/someone_100.fit`
    const settings = `${UPLOADS}/someone_101.fit`
    const { fake, run } = await startWithIndex()
    await fake.deps.db.setItemOutcomes(USER, run.id, [
      { key: monitoring, message: `No activity in ${monitoring}`, outcome: 'skipped' },
      { key: settings, message: `No activity in ${settings}`, outcome: 'skipped' },
    ])
    unwrap(await completeArchiveImport(USER, run.id, fake.deps))

    const { run: next } = await startWithIndex(fake)

    expect(
      unwrap(await checkArchiveImportPaths(USER, next.id, [monitoring, settings], fake.deps)).needed,
    ).toEqual([monitoring, settings])
  })

  test('a file a run that did not complete found no activity in is needed again', async () => {
    const monitoring = `${UPLOADS}/someone_100.fit`
    const { fake, run } = await startWithIndex()
    await send(fake, run.id, monitoring, encodeMonitoringFit(RUN_START))

    const { run: next } = await startWithIndex(fake)

    expect(unwrap(await checkArchiveImportPaths(USER, next.id, [monitoring], fake.deps)).needed).toEqual([
      monitoring,
    ])
  })
})

describe('Garmin export import: activity files', () => {
  test('a FIT file starting within a minute of a listed activity is stored as it, with its detail', async () => {
    const { fake, run } = await startWithIndex()

    const result = await send(
      fake,
      run.id,
      `${UPLOADS}/2026-09-01-06-00-00.fit`,
      encodeActivityFit({ start: RUN_START, subSport: 'trail' }),
    )

    expect(result).toMatchObject({ outcome: 'imported' })
    expect(result.message).toBeUndefined()
    expect(fake.activities).toHaveLength(1)
    expect(fake.activities[0]).toMatchObject({
      activity_type: 'running',
      data: {
        average_hr: 125,
        calories: 321,
        distance: 2500,
        elevation_gain: 12,
        garmin_activity_id: 12345678901,
        max_hr: 130,
      },
      end_time: new Date('2026-09-01T06:10:00Z'),
      external_id: 'garmin-activity-12345678901',
      id: result.activity_id,
      source: 'garmin',
      start_time: RUN_START,
      title: 'Morning Run',
    })
    expect(fake.rawRecords.map((r) => [r.record_type, r.external_id])).toEqual([
      ['garmin_activity', 'garmin-activity-12345678901'],
      ['garmin_activity_fit', 'garmin-activity-fit-12345678901'],
    ])
    expect(fake.rawRecords[0].data).toMatchObject({
      archive_import: true,
      startTimeGMT: RUN_START.toISOString(),
    })
    expect(fake.timeSeries.filter((p) => p.metric === 'heart_rate').map((p) => p.value)).toEqual([
      120, 125, 130,
    ])
    expect(fake.locations).toHaveLength(3)
    expect(fake.tracks).toMatchObject([{ activity_id: result.activity_id, source: 'garmin' }])
    expect(fake.detailSynced).toEqual([result.activity_id])
    expect(fake.mutated).toEqual([
      { end: new Date('2026-09-01T06:10:00Z'), start: RUN_START, type: '*', user: USER },
    ])
    expect(itemOf(fake, run.id, 'activity:12345678901')).toMatchObject({
      activity_id: result.activity_id,
      outcome: 'imported',
    })

    const again = await send(
      fake,
      run.id,
      `${UPLOADS}/copy.fit`,
      encodeActivityFit({ start: RUN_START, subSport: 'trail' }),
    )
    expect(again).toMatchObject({ activity_id: result.activity_id, outcome: 'imported' })
    expect(fake.activities).toHaveLength(1)
  })

  test('a FIT file whose start matches nothing listed is found by the id its name ends with', async () => {
    const { fake, run } = await startWithIndex()

    const result = await send(
      fake,
      run.id,
      `${UPLOADS}/someone@example.com_22222222222.fit`,
      encodeActivityFit({ sport: 'training', start: STRENGTH_START, subSport: 'strengthTraining' }),
    )

    expect(result.outcome).toBe('imported')
    expect(fake.activities[0]).toMatchObject({
      activity_type: 'strength_training',
      external_id: 'garmin-activity-22222222222',
      start_time: STRENGTH_START,
      title: 'Legs',
    })
  })

  test('among listed activities starting near a file, the one its name names wins over the closest', async () => {
    const { fake, run } = await startWithIndex(fakeArchiveImport(), [
      { activityId: 81111111111, activityType: 'running', startTimeGmt: RUN_START.getTime() },
      { activityId: 82222222222, activityType: 'walking', startTimeGmt: RUN_START.getTime() + 30_000 },
    ])

    await send(fake, run.id, `${UPLOADS}/someone_82222222222.fit`, encodeActivityFit({ start: RUN_START }))

    expect(fake.activities.map((a) => a.external_id)).toEqual(['garmin-activity-82222222222'])
  })

  test('a file not in the list is stored as an activity of its own, without a Garmin activity id', async () => {
    const { fake, run } = await startWithIndex()
    const path = `${UPLOADS}/2026-09-03-08-00-00.fit`

    const result = await send(
      fake,
      run.id,
      path,
      encodeActivityFit({ start: UNLISTED_START, subSport: 'trail' }),
    )

    expect(result).toMatchObject({
      message: 'Not in the activity list; stored as an activity of its own',
      outcome: 'imported',
    })
    const created = Math.floor(UNLISTED_START.getTime() / 1000)
    expect(fake.activities[0]).toMatchObject({
      activity_type: 'other_workout',
      data: { average_hr: 125, distance: 2500, garmin_type_key: 'trail_running' },
      external_id: `garmin-file-3456789012-${created}`,
      source: 'garmin',
      start_time: UNLISTED_START,
      title: 'trail_running',
    })
    expect(fake.activities[0].data).not.toHaveProperty('garmin_activity_id')
    expect(fake.rawRecords.map((r) => [r.record_type, r.external_id])).toEqual([
      ['garmin_activity_fit', `garmin-file-3456789012-${created}`],
    ])
    expect(fake.tracks).toHaveLength(1)
    expect(fake.audits).toContainEqual({
      level: 'warn',
      message: '⚠️ Unmapped Garmin activity type "trail_running" stored as other_workout',
    })
    expect(itemOf(fake, run.id, path)).toMatchObject({ activity_id: result.activity_id, outcome: 'imported' })

    const again = await send(
      fake,
      run.id,
      path,
      encodeActivityFit({ start: UNLISTED_START, subSport: 'trail' }),
    )
    expect(again).toMatchObject({ message: 'Already in Aurboda', outcome: 'duplicate' })
    expect(fake.activities).toHaveLength(1)
  })

  test('a file not in the list starting within two minutes of a stored Garmin activity is a duplicate', async () => {
    const fake = fakeArchiveImport()
    await fake.deps.garmin.process.insertActivity(USER, {
      activity_type: 'running',
      external_id: 'garmin-activity-90000000001',
      source: 'garmin',
      start_time: new Date(UNLISTED_START.getTime() + 90_000),
    })
    const { run } = await startWithIndex(fake)

    const result = await send(fake, run.id, `${UPLOADS}/x.fit`, encodeActivityFit({ start: UNLISTED_START }))

    expect(result).toMatchObject({
      activity_id: fake.activities[0].id,
      message: 'Already in Aurboda',
      outcome: 'duplicate',
    })
    expect(fake.activities).toHaveLength(1)
  })

  test('a listed activity already in Aurboda or deleted here is not written again', async () => {
    const fake = fakeArchiveImport()
    const { run } = await startWithIndex(fake)
    fake.states.set('garmin-activity-12345678901', 'live')
    fake.states.set('garmin-activity-22222222222', 'deleted')

    const live = await send(fake, run.id, `${UPLOADS}/a.fit`, encodeActivityFit({ start: RUN_START }))
    const deleted = await send(
      fake,
      run.id,
      `${UPLOADS}/b_22222222222.fit`,
      encodeActivityFit({ start: STRENGTH_START }),
    )

    expect(live).toMatchObject({ message: 'Already in Aurboda', outcome: 'duplicate' })
    expect(deleted).toMatchObject({ message: 'Deleted in Aurboda', outcome: 'skipped' })
    expect(fake.activities).toEqual([])
  })

  test('a TCX file is stored without per-sample detail', async () => {
    const { fake, run } = await startWithIndex()

    const result = await send(fake, run.id, `${UPLOADS}/gym.tcx`, tcx())

    expect(result).toMatchObject({
      message: 'Stored without per-sample detail, which is read from FIT files only',
      outcome: 'imported',
    })
    expect(fake.activities[0]).toMatchObject({
      activity_type: 'strength_training',
      data: { average_hr: 78, calories: 608, max_hr: 90 },
      external_id: 'garmin-activity-66666666666',
      title: 'Gym',
    })
    expect(fake.timeSeries).toEqual([])
    expect(fake.detailSynced).toEqual([])
  })

  test('a FIT file without an activity or monitoring samples is skipped; one that cannot be read fails', async () => {
    const { fake, run } = await startWithIndex()
    const monitoring = `${UPLOADS}/someone_12345678901_monitoring.fit`
    const sleep = `${UPLOADS}/someone_200.fit`

    const empty = await send(fake, run.id, monitoring, encodeMonitoringFit(RUN_START))
    const internal = await send(fake, run.id, sleep, encodeMonitoringFit(RUN_START, { type: 49 }))
    const broken = await send(fake, run.id, `${UPLOADS}/b.fit`, new Uint8Array([0x1f, 0x8b, 1, 2, 3]))

    expect(empty).toMatchObject({ message: `No monitoring samples in ${monitoring}`, outcome: 'skipped' })
    expect(internal).toMatchObject({
      message: `No activity or monitoring data in ${sleep}`,
      outcome: 'skipped',
    })
    expect(broken.outcome).toBe('failed')
    expect(itemOf(fake, run.id, 'activity:12345678901')?.outcome).toBe('indexed')
    expect(fake.activities).toEqual([])
  })
})

describe('Garmin export import: monitoring files', () => {
  const MONITORING = `${UPLOADS}/someone_300.fit`
  const at = (iso: string) => new Date(iso)
  const day1 = (time: string) => at(`2026-09-01T${time}Z`)
  const day2 = (time: string) => at(`2026-09-02T${time}Z`)
  const file = () =>
    encodeMonitoringFit(day1('00:00:00'), {
      heartRates: [
        { time: day1('10:00:00'), value: 58 },
        { short: true, time: day1('10:01:00'), value: 0 },
        { short: true, time: day1('10:02:00'), value: 60 },
        { time: day2('10:00:00'), value: 62 },
      ],
      stress: [
        { time: day1('10:00:00'), value: 20 },
        { time: day1('10:03:00'), value: -1 },
        { time: day2('10:00:00'), value: 30 },
      ],
    })
  const points = (fake: ReturnType<typeof fakeArchiveImport>, metric: string) =>
    fake.timeSeries.filter((p) => p.metric === metric).map((p) => [p.time.toISOString(), p.value, p.unit])

  test('imports all-day heart rate and stress; the same file again is a duplicate', async () => {
    const { fake, run } = await startWithIndex()

    const result = await send(fake, run.id, MONITORING, file())

    expect(result).toMatchObject({
      message: '3 heart rate and 2 stress samples imported',
      outcome: 'imported',
    })
    expect(points(fake, 'heart_rate')).toEqual([
      ['2026-09-01T10:00:00.000Z', 58, 'bpm'],
      ['2026-09-01T10:02:00.000Z', 60, 'bpm'],
      ['2026-09-02T10:00:00.000Z', 62, 'bpm'],
    ])
    expect(points(fake, 'stress_level')).toEqual([
      ['2026-09-01T10:00:00.000Z', 20, 'score'],
      ['2026-09-02T10:00:00.000Z', 30, 'score'],
    ])
    expect(fake.timeSeries.every((p) => p.source === 'garmin')).toBe(true)
    expect(fake.mutated).toEqual([{ end: day2('10:00:00'), start: day1('10:00:00'), type: '*', user: USER }])
    expect(fake.rawRecords).toEqual([])
    expect(itemOf(fake, run.id, MONITORING)).toMatchObject({ outcome: 'imported' })

    const again = await send(fake, run.id, MONITORING, file())
    expect(again).toMatchObject({ message: 'Monitoring data already in Aurboda', outcome: 'duplicate' })
    expect(fake.timeSeries).toHaveLength(5)
  })

  test("a day the Garmin sync has a metric of keeps only the sync's samples of it", async () => {
    const fake = fakeArchiveImport()
    await fake.deps.garmin.process.insertRawRecord(USER, {
      data: {},
      external_id: 'garmin-hr-2026-09-01',
      record_type: 'garmin_heart_rate',
      recorded_at: day1('12:00:00'),
      source: 'garmin',
    })
    await fake.deps.garmin.process.insertRawRecord(USER, {
      data: {
        calendarDate: '2026-09-02',
        startTimeInSeconds: day2('00:00:00').getTime() / 1000,
        timeOffsetStressLevelValues: { '0': 25 },
      },
      external_id: 'summary-1',
      record_type: 'garmin_push_stress_details',
      recorded_at: day2('00:00:00'),
      source: 'garmin',
    })
    await fake.deps.garmin.process.insertRawRecord(USER, {
      data: { calendarDate: '2026-09-02', startTimeInSeconds: day2('00:00:00').getTime() / 1000 },
      external_id: 'summary-2',
      record_type: 'garmin_push_dailies',
      recorded_at: day2('00:00:00'),
      source: 'garmin',
    })
    const { run } = await startWithIndex(fake)

    const result = await send(fake, run.id, MONITORING, file())

    expect(result).toMatchObject({
      message: '1 heart rate and 1 stress samples imported, 3 already in Aurboda',
      outcome: 'imported',
    })
    expect(points(fake, 'heart_rate')).toEqual([['2026-09-02T10:00:00.000Z', 62, 'bpm']])
    expect(points(fake, 'stress_level')).toEqual([['2026-09-01T10:00:00.000Z', 20, 'score']])
  })

  test("the day of a sample is the user's calendar day", async () => {
    const fake = fakeArchiveImport()
    fake.timezone = 'Europe/Stockholm'
    await fake.deps.garmin.process.insertRawRecord(USER, {
      data: {},
      external_id: 'garmin-hr-2026-09-02',
      record_type: 'garmin_heart_rate',
      recorded_at: day2('12:00:00'),
      source: 'garmin',
    })
    const { run } = await startWithIndex(fake)

    const result = await send(
      fake,
      run.id,
      MONITORING,
      encodeMonitoringFit(day1('00:00:00'), {
        heartRates: [
          { time: day1('21:30:00'), value: 55 },
          { time: day1('22:30:00'), value: 56 },
        ],
      }),
    )

    expect(result).toMatchObject({
      message: '1 heart rate samples imported, 1 already in Aurboda',
      outcome: 'imported',
    })
    expect(points(fake, 'heart_rate')).toEqual([['2026-09-01T21:30:00.000Z', 55, 'bpm']])
  })

  test('respiration and SpO2 readings are imported too; a file whose every day is covered is a duplicate', async () => {
    const fake = fakeArchiveImport()
    const { run } = await startWithIndex(fake)
    const bytes = encodeMonitoringFit(day1('00:00:00'), {
      respiration: [{ time: day1('03:00:00'), value: 13.5 }],
      spo2: [{ time: day1('03:00:00'), value: 95 }],
    })

    expect(await send(fake, run.id, MONITORING, bytes)).toMatchObject({
      message: '1 respiration and 1 SpO2 samples imported',
      outcome: 'imported',
    })
    expect(points(fake, 'respiratory_rate')).toEqual([['2026-09-01T03:00:00.000Z', 13.5, 'brpm']])
    expect(points(fake, 'spo2')).toEqual([['2026-09-01T03:00:00.000Z', 95, 'percent']])

    const covered = fakeArchiveImport()
    for (const [record_type, external_id] of [
      ['garmin_respiration', 'garmin-resp-2026-09-01'],
      ['garmin_spo2', 'garmin-spo2-2026-09-01'],
    ]) {
      await covered.deps.garmin.process.insertRawRecord(USER, {
        data: {},
        external_id,
        record_type,
        recorded_at: day1('12:00:00'),
        source: 'garmin',
      })
    }
    const { run: other } = await startWithIndex(covered)
    expect(await send(covered, other.id, MONITORING, bytes)).toMatchObject({
      message: 'Monitoring data already in Aurboda',
      outcome: 'duplicate',
    })
    expect(covered.timeSeries).toEqual([])
  })
})

const nights = [
  {
    awakeSleepSeconds: 600,
    calendarDate: '2026-09-02',
    deepSleepSeconds: 3600,
    lightSleepSeconds: 18000,
    remSleepSeconds: 5400,
    sleepEndTimestampGMT: '2026-09-02T05:40:00.0',
    sleepStartTimestampGMT: '2026-09-01T21:10:00.0',
    sleepWindowConfirmationType: 'ENHANCED_CONFIRMED_FINAL',
  },
  {
    awakeSleepSeconds: 800,
    calendarDate: { date: 'Sep 3, 2026 12:00:00 AM' },
    deepSleepSeconds: 4000,
    lightSleepSeconds: 16000,
    remSleepSeconds: 6000,
    sleepEndTimestampGMT: Date.parse('2026-09-03T06:00:00Z'),
    sleepStartTimestampGMT: Date.parse('2026-09-02T22:00:00Z'),
  },
  { calendarDate: '2026-09-04', deepSleepSeconds: 0, sleepWindowConfirmationType: 'UNCONFIRMED' },
]

describe('Garmin export import: sleep', () => {
  test('imports each night through the sleep processing, skipping windows without times', async () => {
    const { fake, run } = await startWithIndex()

    const result = await send(fake, run.id, SLEEP, json(nights))

    expect(result).toMatchObject({
      message: '2 nights imported, 0 already there, 1 skipped',
      outcome: 'imported',
    })
    expect(fake.activities.map((a) => [a.external_id, a.start_time, a.end_time])).toEqual([
      ['garmin-sleep-2026-09-02', new Date('2026-09-01T21:10:00Z'), new Date('2026-09-02T05:40:00Z')],
      ['garmin-sleep-2026-09-03', new Date('2026-09-02T22:00:00Z'), new Date('2026-09-03T06:00:00Z')],
    ])
    expect(fake.activities[0]).toMatchObject({
      activity_type: 'sleep',
      data: {
        awake_seconds: 600,
        deep_sleep_seconds: 3600,
        light_sleep_seconds: 18000,
        rem_sleep_seconds: 5400,
      },
    })
    expect(fake.rawRecords[0]).toMatchObject({
      data: { archive_record: nights[0], dailySleepDTO: { calendarDate: '2026-09-02' } },
      external_id: 'garmin-sleep-2026-09-02',
      record_type: 'garmin_sleep',
    })
    expect(fake.mutated).toEqual([
      {
        end: new Date('2026-09-03T06:00:00Z'),
        start: new Date('2026-09-01T21:10:00Z'),
        type: '*',
        user: USER,
      },
    ])
    expect(itemOf(fake, run.id, SLEEP)).toMatchObject({ outcome: 'imported' })

    const again = await send(fake, run.id, SLEEP, json(nights))
    expect(again).toMatchObject({
      message: '0 nights imported, 2 already there, 1 skipped',
      outcome: 'duplicate',
    })
    expect(fake.activities).toHaveLength(2)
  })

  test('a night synced by the API, or deleted here, is already there', async () => {
    const fake = fakeArchiveImport()
    fake.states.set('garmin-sleep-2026-09-02', 'deleted')
    fake.rawRecords.push({
      data: {},
      external_id: 'garmin-sleep-2026-09-03',
      record_type: 'garmin_sleep',
      recorded_at: new Date('2026-09-03T12:00:00Z'),
      source: 'garmin',
    })
    const { run } = await startWithIndex(fake)

    const result = await send(fake, run.id, SLEEP, json(nights))

    expect(result).toMatchObject({
      message: '0 nights imported, 2 already there, 1 skipped',
      outcome: 'duplicate',
    })
    expect(fake.activities).toEqual([])
  })

  test('a file of records in no known shape is skipped with their keys', async () => {
    const { fake, run } = await startWithIndex()

    const unknown = await send(fake, run.id, SLEEP, json([{ calendarDate: 'soon', score: 80 }]))
    const notList = await send(fake, run.id, SLEEP, json({ calendarDate: '2026-09-02' }))

    expect(unknown).toMatchObject({
      message: 'No sleep record recognised; the first record has keys calendarDate, score',
      outcome: 'skipped',
    })
    expect(notList).toMatchObject({
      message: 'Not a list of sleep records: keys calendarDate',
      outcome: 'skipped',
    })
  })
})

const days = [
  {
    allDayStress: { aggregatorList: [{ averageStressLevel: 31, type: 'TOTAL' }] },
    bodyBattery: { chargedValue: 60 },
    calendarDate: '2026-09-02',
    currentDayRestingHeartRate: 52,
    totalDistanceMeters: 8123,
    totalSteps: 10234,
  },
  { averageStressLevel: -1, calendarDate: '2026-09-03', restingHeartRate: 50, totalSteps: 8000 },
  { averageStressLevel: -2, calendarDate: '2026-09-04' },
]

describe('Garmin export import: daily summaries', () => {
  test('imports each day with values through the daily summary processing', async () => {
    const { fake, run } = await startWithIndex()

    const result = await send(fake, run.id, UDS, json(days))

    expect(result).toMatchObject({
      message: '2 days imported, 0 already there, 1 skipped',
      outcome: 'imported',
    })
    expect(fake.timeSeries.map((p) => [p.time.toISOString().slice(0, 10), p.metric, p.value]).sort()).toEqual(
      [
        ['2026-09-02', 'distance', 8123],
        ['2026-09-02', 'resting_heart_rate', 52],
        ['2026-09-02', 'steps', 10234],
        ['2026-09-02', 'stress_level', 31],
        ['2026-09-03', 'resting_heart_rate', 50],
        ['2026-09-03', 'steps', 8000],
      ],
    )
    expect(fake.rawRecords.map((r) => [r.record_type, r.external_id])).toEqual([
      ['garmin_daily_summary', 'garmin-summary-2026-09-02'],
      ['garmin_daily_summary', 'garmin-summary-2026-09-03'],
    ])
    expect(fake.rawRecords[0].data).toMatchObject({ archive_record: days[0] })
    expect(fake.mutated).toEqual([
      {
        end: new Date('2026-09-04T00:00:00Z'),
        start: new Date('2026-09-02T00:00:00Z'),
        type: '*',
        user: USER,
      },
    ])

    const again = await send(fake, run.id, UDS, json(days))
    expect(again).toMatchObject({
      message: '0 days imported, 2 already there, 1 skipped',
      outcome: 'duplicate',
    })
    expect(fake.timeSeries).toHaveLength(6)
  })

  test('a file of records in no known shape is skipped with their keys', async () => {
    const { fake, run } = await startWithIndex()

    const result = await send(fake, run.id, UDS, json([{ bar: 2, foo: 1 }]))

    expect(result).toMatchObject({
      message: 'No daily summary recognised; the first record has keys bar, foo',
      outcome: 'skipped',
    })
  })

  test('a file that is no JSON fails', async () => {
    const { fake, run } = await startWithIndex()

    expect((await send(fake, run.id, UDS, Buffer.from('['))).outcome).toBe('failed')
  })
})

describe('Garmin export import: complete', () => {
  test('settles listed activities without a file by whether Aurboda has them', async () => {
    const fake = fakeArchiveImport()
    const { run } = await startWithIndex(fake)
    fake.states.set('garmin-activity-33333333333', 'live')
    fake.states.set('garmin-activity-44444444444', 'deleted')
    await send(fake, run.id, `${UPLOADS}/a.fit`, encodeActivityFit({ start: RUN_START }))

    const completed = unwrap(await completeArchiveImport(USER, run.id, fake.deps))

    expect(completed.status).toBe('completed')
    expect(completed.counts).toEqual({
      duplicate: 1,
      failed: 0,
      imported: 1,
      indexed: 0,
      skipped: 4,
      updated: 0,
    })
    expect(itemOf(fake, run.id, 'activity:33333333333')).toMatchObject({ outcome: 'duplicate' })
    expect(itemOf(fake, run.id, 'activity:44444444444')).toMatchObject({
      message: 'Deleted in Aurboda',
      outcome: 'skipped',
    })
    expect(itemOf(fake, run.id, 'activity:55555555555')).toMatchObject({
      message: 'No original file in the export, and the list has no start or duration',
      outcome: 'skipped',
    })
    expect(fake.activities).toHaveLength(1)
  })

  test("creates a listed activity without a file from the list's start, duration, name and type", async () => {
    const start = Date.parse('2026-08-05T07:00:00Z')
    const listed = [
      {
        activityId: 77777777777,
        activityType: 'walking',
        duration: 1_800_000,
        name: 'Walk',
        startTimeGmt: start,
      },
      { activityId: 88888888888, activityType: 'running', beginTimestamp: start + DAY, duration: 600_500 },
      { activityId: 99999999999, activityType: 'yoga', duration: 0, startTimeGmt: start + 2 * DAY },
      { activityId: 11111111111, activityType: 'yoga', duration: 900_000 },
    ]
    const fake = fakeArchiveImport()
    fake.states.set('garmin-activity-88888888888', 'deleted')
    const { run } = await startWithIndex(fake, [{ summarizedActivitiesExport: listed }])

    const completed = unwrap(await completeArchiveImport(USER, run.id, fake.deps))

    expect(completed.counts).toMatchObject({ imported: 1, indexed: 0, skipped: 3 })
    const created = itemOf(fake, run.id, 'activity:77777777777')
    expect(created).toMatchObject({
      message: "Created from the export's list (no original file)",
      outcome: 'imported',
    })
    expect(fake.activities).toEqual([
      expect.objectContaining({
        activity_type: 'walking',
        end_time: new Date(start + 1_800_000),
        external_id: 'garmin-activity-77777777777',
        id: created?.activity_id,
        source: 'garmin',
        start_time: new Date(start),
        title: 'Walk',
      }),
    ])
    expect(fake.activities[0].data).toMatchObject({ garmin_activity_id: 77777777777 })
    expect(fake.activities[0].data).not.toHaveProperty('detail_synced')
    expect(fake.detailSynced).toEqual([])
    expect(fake.rawRecords).toEqual([
      expect.objectContaining({
        data: expect.objectContaining({ archive_import: true }),
        record_type: 'garmin_activity',
      }),
    ])
    expect(fake.mutated).toEqual([
      expect.objectContaining({ end: new Date(start + 1_800_000), start: new Date(start) }),
    ])
    expect(itemOf(fake, run.id, 'activity:88888888888')).toMatchObject({
      message: 'Deleted in Aurboda',
      outcome: 'skipped',
    })
    for (const id of [99999999999, 11111111111]) {
      expect(itemOf(fake, run.id, `activity:${id}`)).toMatchObject({
        message: 'No original file in the export, and the list has no start or duration',
        outcome: 'skipped',
      })
    }
  })

  test('settles at most a batch per call, the import staying open while more remain', async () => {
    const many = Array.from({ length: ARCHIVE_IMPORT_COMPLETE_BATCH + 50 }, (_, i) => ({
      activityId: 100_000_000 + i,
      activityType: 'walking',
    }))
    const { fake, run } = await startWithIndex(fakeArchiveImport(), many)

    const first = unwrap(await completeArchiveImport(USER, run.id, fake.deps))
    expect(first).toMatchObject({
      counts: { indexed: 50, skipped: ARCHIVE_IMPORT_COMPLETE_BATCH },
      status: 'open',
    })

    const second = unwrap(await completeArchiveImport(USER, run.id, fake.deps))
    expect(second).toMatchObject({
      counts: { indexed: 0, skipped: ARCHIVE_IMPORT_COMPLETE_BATCH + 50 },
      status: 'completed',
    })
  })
})
