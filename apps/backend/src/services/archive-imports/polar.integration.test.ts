import { afterAll, beforeAll, describe, expect, test } from 'vitest'

import { insertActivity, insertLocations } from '../../db/index.ts'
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

const UUID = '0f8fad5b-d9cb-469f-a165-70867728950e'
const sessionPath = (id: string) => `training-session_2022-04-10T08-00-00_${id}-${UUID}.json`
const dayPath = (date: string) => `activity-${date}-${UUID}.json`
const SLEEP = `sleep_result_77-${UUID}.json`
const FIT_STEPS =
  'Takeout/Fit/All Data/derived_com.google.step_count.delta_com.google.android.gms_merge_step_deltas.json'

const RUN = {
  durationMillis: 300_000,
  exercises: [
    {
      routes: {
        route: {
          startTime: '2022-04-10T08:00:00.000',
          wayPoints: [0, 60, 120, 180, 240].map((seconds, i) => ({
            altitude: 15 + i,
            elapsedMillis: seconds * 1000,
            latitude: 40.1 + i / 1000,
            longitude: -3.5,
          })),
        },
      },
      samples: {
        samples: [
          { intervalMillis: 1000, type: 'HEART_RATE', values: ['NaN', 130, 131, 132] },
          { intervalMillis: 1000, type: 'SPEED', values: [0, 9, 9, 'NaN'] },
        ],
      },
      startTime: '2022-04-10T08:00:00',
      timezoneOffsetMinutes: 120,
    },
  ],
  hrAvg: 131,
  identifier: { id: '5001' },
  sport: { id: '1' },
  startTime: '2022-04-10T08:00:00',
  timezoneOffsetMinutes: 120,
}

const WALK = {
  durationMillis: 1_800_000,
  identifier: { id: '5002' },
  sport: { id: '3' },
  startTime: '2022-04-11T18:00:00',
  timezoneOffsetMinutes: 120,
}

const daySteps = (date: string, ...minutes: [string, number][]) => ({
  date,
  samples: { steps: minutes.map(([time, value]) => ({ localTime: `${time}:00.000`, value })) },
})

const nanos = (iso: string) => Date.parse(iso) * 1_000_000

const fitSteps = (...points: [string, number][]) => ({
  'Data Points': points.map(([iso, steps]) => ({
    dataTypeName: 'com.google.step_count.delta',
    endTimeNanos: nanos(iso) + 60_000_000_000,
    fitValue: [{ value: { intVal: steps } }],
    startTimeNanos: nanos(iso),
  })),
  'Data Source': 'derived:com.google.step_count.delta:com.google.android.gms:merge_step_deltas',
})

const SLEEP_JSON = [
  {
    evaluation: { asleepDuration: 'PT6H30M', interruptions: { totalCount: 9 }, sleepType: 'SLEEP_PLUS' },
    night: '2022-04-12',
    sleepResult: {
      hypnogram: {
        rating: 'SLEPT_WELL',
        sleepEnd: '2022-04-12T06:30:00+02:00',
        sleepStart: '2022-04-11T23:30:00+02:00',
        sleepStateChanges: [
          { offsetFromStart: 'PT0S', state: 'WAKE' },
          { offsetFromStart: 'PT20M', state: 'NONREM3' },
        ],
      },
    },
  },
]

const unwrap = <T>(result: { ok: true; value: T } | { ok: false; error: string }): T => {
  if (!result.ok) throw new Error(result.error)
  return result.value
}

const series = async (metric: string) =>
  (
    await getTestDbClient().query<{ source: string; time: Date; value: number }>(
      `SELECT source, time, value FROM time_series WHERE metric = $1 AND deleted_at IS NULL ORDER BY time, source`,
      [metric],
    )
  ).rows.map((row) => `${row.source} ${new Date(row.time).toISOString().slice(0, 19)} ${Number(row.value)}`)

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

const liveLocations = async () =>
  (
    await getTestDbClient().query<{ source: string; time: Date }>(
      `SELECT source, time FROM locations WHERE deleted_at IS NULL ORDER BY time, source`,
    )
  ).rows.map((row) => `${row.source} ${new Date(row.time).toISOString().slice(11, 19)}`)

const tracks = async (activityId: string) =>
  (
    await getTestDbClient().query<{ source: string; point_count: number; full_resolution: boolean }>(
      `SELECT source, point_count, full_resolution FROM activity_tracks WHERE activity_id = $1`,
      [activityId],
    )
  ).rows

describe('Polar Flow import through the database', () => {
  const user = getTestUser()
  const deps = defaultArchiveImportDeps({})

  const startRun = async (source: 'polar' | 'google' = 'polar') => {
    const run = await startArchiveImport(user, source, deps)
    const send = async (path: string, content: unknown) => {
      const result = unwrap(
        await importArchiveFile(
          user,
          run.id,
          { content_base64: Buffer.from(JSON.stringify(content)).toString('base64'), path },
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
      { lat: 40.2, lon: -3.6, source: 'owntracks', time: new Date('2022-04-10T06:02:30Z') },
      { lat: 40.2, lon: -3.6, source: 'owntracks', time: new Date('2022-04-10T07:00:00Z') },
    ])
    await insertActivity(user, {
      activity_type: 'walking',
      end_time: new Date('2022-04-11T16:30:20Z'),
      external_id: 'strava-activity-77',
      source: 'strava',
      start_time: new Date('2022-04-11T15:59:50Z'),
    })
  }, CONTAINER_TIMEOUT)

  afterAll(async () => {
    await stopTestDb()
  })

  test('a training session is stored with its samples, locations and track, and only once', async () => {
    const first = await startRun()
    expect(await first.check([sessionPath('5001'), sessionPath('5002')])).toEqual({
      needed: [sessionPath('5001'), sessionPath('5002')],
    })

    expect(await first.send(sessionPath('5001'), RUN)).toMatchObject({
      message: 'Running imported; 3 heart rate samples, 3 speed samples, 5 locations',
      outcome: 'imported',
    })
    expect(await first.send(sessionPath('5002'), WALK)).toMatchObject({
      message: 'Already in Aurboda from strava',
      outcome: 'duplicate',
    })

    const stored = (await activities()).filter((a) => a.source === 'polar')
    expect(stored).toEqual([
      expect.objectContaining({
        activity_type: 'running',
        data: expect.objectContaining({ average_hr: 131, polar_session_id: '5001', sport_id: '1' }),
        external_id: 'polar-training-session-5001',
        title: 'Running',
      }),
    ])
    expect(await series('heart_rate')).toEqual([
      'polar 2022-04-10T06:00:01 130',
      'polar 2022-04-10T06:00:02 131',
      'polar 2022-04-10T06:00:03 132',
    ])
    expect(await series('speed')).toEqual([
      'polar 2022-04-10T06:00:00 0',
      'polar 2022-04-10T06:00:01 2.5',
      'polar 2022-04-10T06:00:02 2.5',
    ])
    expect(await liveLocations()).toEqual([
      'polar 06:00:00',
      'polar 06:01:00',
      'polar 06:02:00',
      'polar 06:03:00',
      'polar 06:04:00',
      'owntracks 07:00:00',
    ])
    expect(await tracks(stored[0].id)).toEqual([{ full_resolution: true, point_count: 5, source: 'polar' }])

    const second = await startRun()
    expect(await second.check([sessionPath('5001')])).toEqual({ needed: [] })
    expect(await second.send(sessionPath('5001'), RUN)).toMatchObject({
      message: 'Already in Aurboda',
      outcome: 'duplicate',
    })
    expect((await activities()).filter((a) => a.source === 'polar')).toHaveLength(1)
    expect(await series('heart_rate')).toHaveLength(3)
  })

  test("Polar's steps take a day over from Google Fit, whichever arrives first", async () => {
    const google = await startRun('google')
    expect(await google.send(`${FIT_STEPS}#1`, fitSteps(['2022-05-01T09:00:00Z', 500]))).toMatchObject({
      outcome: 'imported',
    })

    const polar = await startRun()
    expect(
      await polar.send(dayPath('2022-05-01'), daySteps('2022-05-01', ['10:00', 40], ['10:01', 60])),
    ).toMatchObject({
      message: '2 step samples imported, 0 already in Aurboda',
      outcome: 'imported',
    })
    expect(await polar.send(dayPath('2022-05-02'), daySteps('2022-05-02', ['08:00', 70]))).toMatchObject({
      outcome: 'imported',
    })

    const laterGoogle = await startRun('google')
    expect(await laterGoogle.send(`${FIT_STEPS}#2`, fitSteps(['2022-05-02T09:00:00Z', 800]))).toMatchObject({
      message: '0 step samples imported, 1 already in Aurboda',
      outcome: 'duplicate',
    })

    expect(await series('steps')).toEqual([
      'polar 2022-05-01T10:00:00 40',
      'polar 2022-05-01T10:01:00 60',
      'polar 2022-05-02T08:00:00 70',
    ])

    const again = await startRun()
    expect(
      await again.send(dayPath('2022-05-01'), daySteps('2022-05-01', ['10:00', 40], ['10:01', 60])),
    ).toMatchObject({
      outcome: 'duplicate',
    })
    expect(await series('steps')).toHaveLength(3)
  })

  test('a day imported again under another timezone replaces its steps rather than adding to them', async () => {
    const importIn = async (timezone: string) => {
      const zoned = { ...deps, polar: { ...deps.polar, getUserTimezone: async () => timezone } }
      const run = await startArchiveImport(user, 'polar', zoned)
      const day = daySteps('2022-06-01', ['08:00', 40], ['08:01', 60], ['12:00', 25])
      const result = unwrap(
        await importArchiveFile(
          user,
          run.id,
          {
            content_base64: Buffer.from(JSON.stringify(day)).toString('base64'),
            path: dayPath('2022-06-01'),
          },
          zoned,
        ),
      )
      return { message: result.message, outcome: result.outcome }
    }
    const stockholmDay = async () =>
      (
        await getTestDbClient().query<{ total: number }>(
          `SELECT COALESCE(SUM(value), 0) AS total FROM time_series
            WHERE metric = 'steps' AND source = 'polar' AND deleted_at IS NULL
              AND time >= '2022-05-31T22:00:00Z' AND time < '2022-06-01T22:00:00Z'`,
        )
      ).rows[0].total

    expect(await importIn('UTC')).toMatchObject({ outcome: 'imported' })
    expect(Number(await stockholmDay())).toBe(125)
    expect(await importIn('Europe/Stockholm')).toEqual({
      message: '3 step samples imported, 0 already in Aurboda',
      outcome: 'imported',
    })
    expect(Number(await stockholmDay())).toBe(125)
    expect(await importIn('Europe/Stockholm')).toEqual({
      message: '0 step samples imported, 3 already in Aurboda',
      outcome: 'duplicate',
    })
    expect(Number(await stockholmDay())).toBe(125)
  })

  test('the nights of the sleep results become sleeps at complete, once', async () => {
    const first = await startRun()
    expect(await first.send(SLEEP, SLEEP_JSON)).toMatchObject({
      message: '1 nights listed',
      outcome: 'indexed',
    })
    expect(await first.complete()).toMatchObject({
      counts: { duplicate: 0, imported: 1, indexed: 0 },
      status: 'completed',
    })
    const sleep = (await activities()).find((a) => a.external_id === 'polar-sleep-2022-04-12')
    expect(sleep).toMatchObject({
      activity_type: 'sleep',
      data: {
        asleep_seconds: 23_400,
        interruptions: 9,
        rating: 'SLEPT_WELL',
        sleep_type: 'SLEEP_PLUS',
        stages: [
          { endTime: '2022-04-11T21:50:00.000Z', stage: 1, startTime: '2022-04-11T21:30:00.000Z' },
          { endTime: '2022-04-12T04:30:00.000Z', stage: 2, startTime: '2022-04-11T21:50:00.000Z' },
        ],
      },
      source: 'polar',
      title: 'Sleep',
    })

    const second = await startRun()
    await second.send(SLEEP, SLEEP_JSON)
    expect(await second.complete()).toMatchObject({
      counts: { duplicate: 1, imported: 0, indexed: 0 },
      status: 'completed',
    })
  })
})
