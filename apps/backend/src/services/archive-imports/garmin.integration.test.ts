import { afterAll, beforeAll, describe, expect, test } from 'vitest'

import { insertRawRecord, insertTimeSeries } from '../../db/index.ts'
import {
  cleanTestDb,
  getTestDbClient,
  getTestUser,
  startTestDb,
  stopTestDb,
} from '../../test/db-test-helper.ts'
import { encodeActivityFit, encodeMonitoringFit } from './__fixtures__/garmin-fit.ts'
import {
  checkArchiveImportPaths,
  completeArchiveImport,
  defaultArchiveImportDeps,
  importArchiveFile,
  startArchiveImport,
} from './index.ts'

const CONTAINER_TIMEOUT = 120_000

const INDEX_PATH = 'DI_CONNECT/DI-Connect-Fitness/someone@example.com_0_summarizedActivities.json'
const FIT_PATH = 'DI_CONNECT/DI-Connect-Uploaded-Files/UploadedFiles_0-_Part1.zip/someone_12345678901.fit'
const MONITORING_PATH = 'DI_CONNECT/DI-Connect-Uploaded-Files/UploadedFiles_0-_Part1.zip/someone_100.fit'
const SLEEP_PATH = 'DI_CONNECT/DI-Connect-Wellness/2026-08-01_2026-11-09_1_sleepData.json'
const UDS_PATH = 'DI_CONNECT/DI-Connect-Aggregator/UDSFile_2026-08-01_2026-11-09.json'

const RUN_START = new Date('2026-09-01T06:00:00Z')

const archiveFiles = () => [
  {
    content: Buffer.from(
      JSON.stringify([
        {
          summarizedActivitiesExport: [
            {
              activityId: 12345678901,
              activityType: 'running',
              name: 'Morning Run',
              startTimeGmt: RUN_START.getTime(),
            },
            {
              activityId: 55555555555,
              activityType: 'yoga',
              startTimeGmt: Date.parse('2026-08-03T10:00:00Z'),
            },
          ],
        },
      ]),
    ),
    path: INDEX_PATH,
  },
  { content: Buffer.from(encodeActivityFit({ start: RUN_START })), path: FIT_PATH },
  { content: Buffer.from(encodeMonitoringFit(RUN_START)), path: MONITORING_PATH },
  {
    content: Buffer.from(
      JSON.stringify([
        {
          awakeSleepSeconds: 600,
          calendarDate: '2026-09-02',
          deepSleepSeconds: 3600,
          lightSleepSeconds: 18000,
          remSleepSeconds: 5400,
          sleepEndTimestampGMT: '2026-09-02T05:40:00.0',
          sleepStartTimestampGMT: '2026-09-01T21:10:00.0',
        },
      ]),
    ),
    path: SLEEP_PATH,
  },
  {
    content: Buffer.from(
      JSON.stringify([
        {
          allDayStress: { aggregatorList: [{ averageStressLevel: 31, type: 'TOTAL' }] },
          calendarDate: '2026-09-02',
          restingHeartRate: 52,
          totalSteps: 10234,
        },
      ]),
    ),
    path: UDS_PATH,
  },
]

const unwrap = <T>(result: { ok: true; value: T } | { ok: false; error: string }): T => {
  if (!result.ok) throw new Error(result.error)
  return result.value
}

const garminActivities = async () =>
  (
    await getTestDbClient().query<{
      id: string
      external_id: string
      activity_type: string
      title: string
      start_time: Date
      end_time: Date
      data: Record<string, unknown>
    }>(
      `SELECT id, external_id, activity_type, title, start_time, end_time, data FROM activities
        WHERE source = 'garmin' AND deleted_at IS NULL
        ORDER BY external_id`,
    )
  ).rows

const series = async (metric: string, start: string, end: string) =>
  (
    await getTestDbClient().query<{ value: number }>(
      `SELECT value FROM time_series
        WHERE source = 'garmin' AND metric = $1 AND time BETWEEN $2 AND $3
        ORDER BY time`,
      [metric, start, end],
    )
  ).rows.map((row) => Number(row.value))

const trackCount = async (activityId: string) =>
  Number(
    (
      await getTestDbClient().query<{ n: string }>(
        `SELECT COUNT(*) AS n FROM activity_tracks WHERE activity_id = $1 AND source = 'garmin'`,
        [activityId],
      )
    ).rows[0].n,
  )

describe('Garmin export import through the database', () => {
  const user = getTestUser()
  const deps = defaultArchiveImportDeps({})

  const runImport = async () => {
    const files = archiveFiles()
    const run = await startArchiveImport(user, 'garmin', deps)
    const index = unwrap(
      await importArchiveFile(
        user,
        run.id,
        { content_base64: files[0].content.toString('base64'), path: INDEX_PATH },
        deps,
      ),
    )
    const { needed } = unwrap(
      await checkArchiveImportPaths(user, run.id, [FIT_PATH, MONITORING_PATH, SLEEP_PATH, UDS_PATH], deps),
    )
    const sent = []
    for (const { content, path } of files.filter((file) => needed.includes(file.path))) {
      sent.push(
        unwrap(
          await importArchiveFile(user, run.id, { content_base64: content.toString('base64'), path }, deps),
        ),
      )
    }
    const completed = unwrap(await completeArchiveImport(user, run.id, deps))
    return { completed, index, needed, sent }
  }

  beforeAll(async () => {
    await startTestDb()
    await cleanTestDb()
  }, CONTAINER_TIMEOUT)

  afterAll(async () => {
    await stopTestDb()
  })

  test('imports the activity, a night and a day, then a second run over the same export adds nothing', async () => {
    const first = await runImport()

    expect(first.index).toMatchObject({ message: '2 activities listed', outcome: 'indexed' })
    expect(first.needed).toEqual([FIT_PATH, MONITORING_PATH, SLEEP_PATH, UDS_PATH])
    expect(first.sent.map(({ message, outcome }) => ({ message, outcome }))).toEqual([
      { message: undefined, outcome: 'imported' },
      { message: `No monitoring samples in ${MONITORING_PATH}`, outcome: 'skipped' },
      { message: '1 nights imported, 0 already there, 0 skipped', outcome: 'imported' },
      { message: '1 days imported, 0 already there, 0 skipped', outcome: 'imported' },
    ])
    expect(first.completed).toMatchObject({
      counts: { duplicate: 0, failed: 0, imported: 3, indexed: 0, skipped: 2 },
      status: 'completed',
    })

    const activities = await garminActivities()
    expect(
      activities.map(({ activity_type, end_time, external_id, start_time, title }) => ({
        activity_type,
        end_time,
        external_id,
        start_time,
        title,
      })),
    ).toEqual([
      {
        activity_type: 'running',
        end_time: new Date('2026-09-01T06:10:00Z'),
        external_id: 'garmin-activity-12345678901',
        start_time: RUN_START,
        title: 'Morning Run',
      },
      {
        activity_type: 'sleep',
        end_time: new Date('2026-09-02T05:40:00Z'),
        external_id: 'garmin-sleep-2026-09-02',
        start_time: new Date('2026-09-01T21:10:00Z'),
        title: 'Sleep',
      },
    ])
    const run = activities[0]
    expect(first.sent[0].activity_id).toBe(run.id)
    expect(run.data).toMatchObject({ detail_synced: true, distance: 2500, garmin_activity_id: 12345678901 })
    expect(activities[1].data).toMatchObject({ deep_sleep_seconds: 3600, rem_sleep_seconds: 5400 })

    expect(await series('heart_rate', '2026-09-01T06:00:00Z', '2026-09-01T06:10:00Z')).toEqual([
      120, 125, 130,
    ])
    expect(await trackCount(run.id)).toBe(1)
    expect(await series('steps', '2026-09-02T00:00:00Z', '2026-09-02T23:59:59Z')).toEqual([10234])
    expect(await series('resting_heart_rate', '2026-09-02T00:00:00Z', '2026-09-02T23:59:59Z')).toEqual([52])
    expect(await series('stress_level', '2026-09-02T00:00:00Z', '2026-09-02T23:59:59Z')).toEqual([31])

    const second = await runImport()

    expect(second.needed).toEqual([SLEEP_PATH, UDS_PATH])
    expect(second.sent.map(({ message, outcome }) => ({ message, outcome }))).toEqual([
      { message: '0 nights imported, 1 already there, 0 skipped', outcome: 'duplicate' },
      { message: '0 days imported, 1 already there, 0 skipped', outcome: 'duplicate' },
    ])
    expect(second.completed).toMatchObject({
      counts: { duplicate: 3, failed: 0, imported: 0, indexed: 0, skipped: 2 },
      status: 'completed',
    })
    expect(await garminActivities()).toEqual(activities)
    expect(await series('steps', '2026-09-02T00:00:00Z', '2026-09-02T23:59:59Z')).toEqual([10234])
  })

  const sendOne = async (path: string, bytes: Uint8Array) => {
    const run = await startArchiveImport(user, 'garmin', deps)
    return unwrap(
      await importArchiveFile(
        user,
        run.id,
        { content_base64: Buffer.from(bytes).toString('base64'), path },
        deps,
      ),
    )
  }

  test("a monitoring file's samples are stored on days the Garmin sync has none of, once", async () => {
    await insertRawRecord(user, {
      data: {},
      external_id: 'garmin-hr-2026-10-05',
      record_type: 'garmin_heart_rate',
      recorded_at: new Date('2026-10-05T12:00:00Z'),
      source: 'garmin',
    })
    await insertTimeSeries(user, [
      {
        metric: 'heart_rate',
        source: 'garmin',
        time: new Date('2026-10-05T08:00:00Z'),
        unit: 'bpm',
        value: 70,
      },
    ])
    const bytes = encodeMonitoringFit(new Date('2026-10-05T00:00:00Z'), {
      heartRates: [
        { time: new Date('2026-10-05T08:00:00Z'), value: 58 },
        { short: true, time: new Date('2026-10-05T08:01:00Z'), value: 59 },
        { time: new Date('2026-10-06T08:00:00Z'), value: 60 },
        { short: true, time: new Date('2026-10-06T08:01:00Z'), value: 61 },
      ],
      stress: [{ time: new Date('2026-10-05T08:00:00Z'), value: 22 }],
    })

    const first = await sendOne(MONITORING_PATH, bytes)

    expect(first).toMatchObject({
      message: '2 heart rate and 1 stress samples imported, 2 already in Aurboda',
      outcome: 'imported',
    })
    expect(await series('heart_rate', '2026-10-05T00:00:00Z', '2026-10-05T23:59:59Z')).toEqual([70])
    expect(await series('heart_rate', '2026-10-06T00:00:00Z', '2026-10-06T23:59:59Z')).toEqual([60, 61])
    expect(await series('stress_level', '2026-10-05T00:00:00Z', '2026-10-05T23:59:59Z')).toEqual([22])

    const again = await sendOne(MONITORING_PATH, bytes)

    expect(again).toMatchObject({ message: 'Monitoring data already in Aurboda', outcome: 'duplicate' })
    expect(await series('heart_rate', '2026-10-06T00:00:00Z', '2026-10-06T23:59:59Z')).toEqual([60, 61])
  })

  test('a listed activity without a file is created from the list, without its detail', async () => {
    const start = Date.parse('2026-10-10T07:00:00Z')
    const run = await startArchiveImport(user, 'garmin', deps)
    const index = [
      {
        summarizedActivitiesExport: [
          {
            activityId: 70000000001,
            activityType: 'walking',
            duration: 1_800_000,
            name: 'Walk',
            startTimeGmt: start,
          },
        ],
      },
    ]
    unwrap(
      await importArchiveFile(
        user,
        run.id,
        { content_base64: Buffer.from(JSON.stringify(index)).toString('base64'), path: INDEX_PATH },
        deps,
      ),
    )

    const completed = unwrap(await completeArchiveImport(user, run.id, deps))

    expect(completed.counts).toMatchObject({ imported: 1, indexed: 0 })
    const walk = (await garminActivities()).find((a) => a.external_id === 'garmin-activity-70000000001')
    expect(walk).toMatchObject({
      activity_type: 'walking',
      end_time: new Date(start + 1_800_000),
      start_time: new Date(start),
      title: 'Walk',
    })
    expect(walk?.data).toMatchObject({ garmin_activity_id: 70000000001 })
    expect(walk?.data).not.toHaveProperty('detail_synced')
    expect(walk?.data).not.toHaveProperty('distance')
  })
})
