import { afterAll, beforeAll, describe, expect, test } from 'vitest'

import { insertActivity, insertTimeSeries } from '../../db/index.ts'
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

const FITNESS = 'Takeout/Google Health/Health Fitness Data_GoogleData'
const ACTIVITY = 'Takeout/Google Health/Physical Activity_GoogleData'
const FIT_DATA = 'Takeout/Fit/All Data'
const FIT_STEPS = `${FIT_DATA}/derived_com.google.step_count.delta_com.google.android.gms_merge_step_deltas.json`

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

const csv = (...lines: string[]) => `${lines.join('\n')}\n`

const INDEX_FILES = [
  {
    content: csv(
      'sleep_id,sleep_stage_id,sleep_stage_type,start_utc_offset,sleep_stage_start,end_utc_offset,sleep_stage_end,data_source,algorithm_version,sleep_stage_created,sleep_stage_last_updated',
      '500,1,LIGHT,+01:00,2024-03-01T22:30:00Z,+01:00,2024-03-01T23:30:00Z,DERIVED,2,,',
      '500,2,DEEP,+01:00,2024-03-01T23:30:00Z,+01:00,2024-03-02T01:00:00Z,DERIVED,2,,',
      '500,3,REM,+01:00,2024-03-02T01:00:00Z,+01:00,2024-03-02T06:00:00Z,DERIVED,2,,',
    ),
    path: `${FITNESS}/UserSleepStages_2024-03-01.csv`,
  },
  {
    content: csv(
      'sleep_id,sleep_score_id,data_source,score_utc_offset,score_time,overall_score,duration_score',
      '500,1,DERIVED,+01:00,2024-03-02T06:00:00Z,84,40',
    ),
    path: `${FITNESS}/UserSleepScores_2024-03-01.csv`,
  },
  {
    content: csv(
      'sleep_id,sleep_type,minutes_in_sleep_period,minutes_after_wake_up,minutes_to_fall_asleep,minutes_asleep,minutes_awake,minutes_longest_awakening,minutes_to_persistent_sleep,start_utc_offset,sleep_start,end_utc_offset,sleep_end,data_source,algorithm_version,sleep_created,sleep_last_updated',
      '500,STAGES,450,0,0,420,30,10,5,+01:00,2024-03-01T22:30:00Z,+01:00,2024-03-02T06:00:00Z,DERIVED,2,,',
    ),
    path: `${FITNESS}/UserSleeps_2024-03-01.csv`,
  },
  {
    content: csv(
      'exercise_id,exercise_start,exercise_end,utc_offset,exercise_created,exercise_last_updated,activity_name,log_type,pool_length,pool_length_unit,intervals,distance_units,tracker_total_calories,tracker_total_steps,tracker_total_distance_mm,tracker_total_altitude_mm,tracker_avg_heart_rate,tracker_peak_heart_rate,manually_logged_total_calories,manually_logged_total_steps,manually_logged_total_distance_mm,',
      '900,2024-03-03T07:00:00Z,2024-03-03T07:30:00Z,+01:00,,,Outdoor Run,TRACKER,,,,KILOMETERS,320,4100,5000000,,148,171,,,,',
    ),
    path: `${FITNESS}/UserExercises_2024-03-01.csv`,
  },
]

/** In the order they are sent: a Fit steps part before the Health steps that take its day over, one after. */
const ITEM_FILES = [
  {
    content: csv(
      'timestamp,beats per minute,data source',
      '2024-03-03T07:00:00Z,120,Charge 2',
      '2024-03-03T07:05:00Z,130,Charge 2',
      '2024-03-03T07:10:00Z,140,Charge 2',
    ),
    path: `${ACTIVITY}/Heart Rate/heart_rate_2024-03-03.csv`,
  },
  {
    content: JSON.stringify(fitSteps(['2024-03-02T09:00:00Z', 900])),
    path: `${FIT_STEPS}#1`,
  },
  {
    content: csv(
      'timestamp,steps,data source',
      '2024-03-01T10:00:00Z,100,Charge 2',
      '2024-03-02T10:00:00Z,200,Charge 2',
      '2024-03-03T10:00:00Z,300,Charge 2',
    ),
    path: `${ACTIVITY}/Steps/steps_2024-03-01.csv`,
  },
  {
    content: JSON.stringify(fitSteps(['2024-03-03T09:00:00Z', 333], ['2024-03-04T09:00:00Z', 444])),
    path: `${FIT_STEPS}#2`,
  },
  {
    content: csv(
      'timestamp,latitude,longitude,altitude,data source',
      '2024-03-03T07:00:05Z,59.3300,18.0600,20,Google Health App',
      '2024-03-03T07:10:00Z,59.3350,18.0650,22,Google Health App',
      '2024-03-03T07:25:00Z,59.3400,18.0700,21,Google Health App',
    ),
    path: `${ACTIVITY}/Gps Location/gps_location_2024-03-03.csv`,
  },
  {
    content: JSON.stringify({
      application: { packageName: 'com.ouraring.oura' },
      endTime: '2024-03-05T07:30:20Z',
      fitnessActivity: 'yoga',
      startTime: '2024-03-05T07:00:10Z',
    }),
    path: 'Takeout/Fit/All Sessions/2024-03-05T08_00_10+01_00_YOGA.json',
  },
  {
    content: JSON.stringify({
      aggregate: [{ floatValue: 2500, metricName: 'com.google.distance.delta' }],
      application: { packageName: 'fi.polar.polarflow' },
      endTime: '2024-03-06T18:45:00Z',
      fitnessActivity: 'biking',
      name: 'Evening Ride',
      startTime: '2024-03-06T18:00:00Z',
    }),
    path: 'Takeout/Fit/All Sessions/2024-03-06T19_00_00+01_00_BIKING.json',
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
  ).rows.map((row) => `${row.source} ${new Date(row.time).toISOString().slice(0, 16)} ${Number(row.value)}`)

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

const trackSources = async (activityId: string) =>
  (
    await getTestDbClient().query<{ source: string; point_count: number }>(
      `SELECT source, point_count FROM activity_tracks WHERE activity_id = $1`,
      [activityId],
    )
  ).rows

describe('Google Takeout import through the database', () => {
  const user = getTestUser()
  const deps = defaultArchiveImportDeps({})

  const runImport = async () => {
    const run = await startArchiveImport(user, 'google', deps)
    const send = async ({ content, path }: { content: string; path: string }) =>
      unwrap(
        await importArchiveFile(
          user,
          run.id,
          { content_base64: Buffer.from(content).toString('base64'), path },
          deps,
        ),
      )
    for (const file of INDEX_FILES) await send(file)
    const { needed } = unwrap(
      await checkArchiveImportPaths(
        user,
        run.id,
        ITEM_FILES.map((file) => file.path),
        deps,
      ),
    )
    const sent = []
    for (const file of ITEM_FILES.filter((f) => needed.includes(f.path))) sent.push(await send(file))
    const completed = unwrap(await completeArchiveImport(user, run.id, deps))
    return { completed, needed, sent: sent.map(({ message, outcome }) => ({ message, outcome })) }
  }

  beforeAll(async () => {
    await startTestDb()
    await cleanTestDb()
    await insertTimeSeries(user, [
      { metric: 'heart_rate', source: 'oura', time: new Date('2024-03-03T07:00:00Z'), value: 120 },
      { metric: 'heart_rate', source: 'oura', time: new Date('2024-03-03T07:10:00Z'), value: 140.5 },
      {
        metric: 'steps',
        source: 'health_connect_aggregate',
        time: new Date('2024-03-01T00:00:00Z'),
        value: 8000,
      },
    ])
    await insertActivity(user, {
      activity_type: 'yoga',
      end_time: new Date('2024-03-05T07:30:00Z'),
      external_id: 'oura-session-1',
      source: 'oura',
      start_time: new Date('2024-03-05T07:00:00Z'),
    })
  }, CONTAINER_TIMEOUT)

  afterAll(async () => {
    await stopTestDb()
  })

  test('imports what is new, leaves what Aurboda has, and a second run adds nothing', async () => {
    const first = await runImport()

    expect(first.needed).toEqual(ITEM_FILES.map((file) => file.path))
    expect(first.sent).toEqual([
      { message: '1 heart rate samples imported, 2 already in Aurboda', outcome: 'imported' },
      { message: '1 step samples imported, 0 already in Aurboda', outcome: 'imported' },
      { message: '2 step samples imported, 1 already in Aurboda', outcome: 'imported' },
      { message: '1 step samples imported, 1 already in Aurboda', outcome: 'imported' },
      { message: '3 locations imported, 0 already in Aurboda', outcome: 'imported' },
      { message: 'Already in Aurboda from oura', outcome: 'duplicate' },
      { message: undefined, outcome: 'imported' },
    ])
    expect(first.completed).toMatchObject({
      counts: { duplicate: 1, failed: 0, imported: 8, indexed: 0, skipped: 0, updated: 0 },
      status: 'completed',
    })

    expect(await series('heart_rate')).toEqual([
      'oura 2024-03-03T07:00 120',
      'google_health 2024-03-03T07:05 130',
      'oura 2024-03-03T07:10 140.5',
    ])
    expect(await series('steps')).toEqual([
      'health_connect_aggregate 2024-03-01T00:00 8000',
      'google_health 2024-03-02T10:00 200',
      'google_health 2024-03-03T10:00 300',
      'google_fit 2024-03-04T09:00 444',
    ])
    expect(await series('sleep_score')).toEqual(['google_health 2024-03-02T06:00 84'])

    const stored = await activities()
    expect(
      stored.map(({ activity_type, external_id, source, title }) => ({
        activity_type,
        external_id,
        source,
        title,
      })),
    ).toEqual([
      {
        activity_type: 'sleep',
        external_id: 'google-health-sleep-500',
        source: 'google_health',
        title: 'Sleep',
      },
      {
        activity_type: 'running',
        external_id: 'google-health-exercise-900',
        source: 'google_health',
        title: 'Outdoor Run',
      },
      { activity_type: 'yoga', external_id: 'oura-session-1', source: 'oura', title: null },
      {
        activity_type: 'biking',
        external_id: `google-fit-session-${Date.parse('2024-03-06T18:00:00Z')}-biking`,
        source: 'google_fit',
        title: 'Evening Ride',
      },
    ])
    expect(stored[0].data).toMatchObject({
      minutes_asleep: 420,
      stages: [
        { endTime: '2024-03-01T23:30:00.000Z', stage: 4, startTime: '2024-03-01T22:30:00.000Z' },
        { endTime: '2024-03-02T01:00:00.000Z', stage: 5, startTime: '2024-03-01T23:30:00.000Z' },
        { endTime: '2024-03-02T06:00:00.000Z', stage: 6, startTime: '2024-03-02T01:00:00.000Z' },
      ],
    })
    expect(stored[1].data).toMatchObject({
      average_hr: 148,
      calories: 320,
      distance: 5000,
      max_hr: 171,
      steps: 4100,
    })
    expect(await trackSources(stored[1].id)).toEqual([{ point_count: 3, source: 'google_health' }])
    expect(stored[3].data).toMatchObject({ distance: 2500, origin_app: 'fi.polar.polarflow' })

    const second = await runImport()

    expect(second.sent).toEqual([
      { message: '0 heart rate samples imported, 3 already in Aurboda', outcome: 'duplicate' },
      { message: '0 step samples imported, 1 already in Aurboda', outcome: 'duplicate' },
      { message: '0 step samples imported, 3 already in Aurboda', outcome: 'duplicate' },
      { message: '0 step samples imported, 2 already in Aurboda', outcome: 'duplicate' },
      { message: '0 locations imported, 3 already in Aurboda', outcome: 'duplicate' },
      { message: 'Already in Aurboda from oura', outcome: 'duplicate' },
      { message: 'Already in Aurboda', outcome: 'duplicate' },
    ])
    expect(second.completed).toMatchObject({
      counts: { duplicate: 9, failed: 0, imported: 0, indexed: 0, skipped: 0, updated: 0 },
      status: 'completed',
    })
    expect(await activities()).toEqual(stored)
    expect(await series('steps')).toEqual([
      'health_connect_aggregate 2024-03-01T00:00 8000',
      'google_health 2024-03-02T10:00 200',
      'google_health 2024-03-03T10:00 300',
      'google_fit 2024-03-04T09:00 444',
    ])
  })

  test('a Fit session gets its track from the Fit locations, whichever comes first', async () => {
    const at = (time: string) => `2024-04-01T${time}Z`
    const locations = (...times: string[]) =>
      JSON.stringify({
        'Data Points': times.map((time, i) => ({
          dataTypeName: 'com.google.location.sample',
          fitValue: [
            { value: { fpVal: 59.3 + i / 1000 } },
            { value: { fpVal: 18.06 } },
            { value: { fpVal: 5 } },
            { value: { fpVal: 20 } },
          ],
          startTimeNanos: nanos(at(time)),
        })),
        'Data Source': 'raw:com.google.location.sample:com.strava:',
      })
    const session = (fitnessActivity: string, start: string, end: string) =>
      JSON.stringify({ endTime: at(end), fitnessActivity, startTime: at(start) })
    const files = [
      {
        content: session('running', '08:00:00', '09:00:00'),
        path: 'Takeout/Fit/All Sessions/a_RUNNING.json',
      },
      {
        content: locations('08:05:00', '08:20:00', '08:40:00', '11:05:00', '11:10:00'),
        path: `${FIT_DATA}/raw_com.google.location.sample_com.strava_.json#1`,
      },
      {
        content: locations('08:50:00', '08:55:00', '11:20:00'),
        path: `${FIT_DATA}/derived_com.google.location.sample_com.google.android.apps.fitness_app_location.json`,
      },
      {
        content: session('walking', '11:00:00', '11:30:00'),
        path: 'Takeout/Fit/All Sessions/b_WALKING.json',
      },
    ]
    const importAll = async () => {
      const run = await startArchiveImport(user, 'google', deps)
      const results = []
      for (const { content, path } of files) {
        const result = unwrap(
          await importArchiveFile(
            user,
            run.id,
            { content_base64: Buffer.from(content).toString('base64'), path },
            deps,
          ),
        )
        results.push({ message: result.message, outcome: result.outcome })
      }
      return results
    }

    expect(await importAll()).toEqual([
      { message: undefined, outcome: 'imported' },
      {
        message: '5 locations imported, 0 already in Aurboda; 1 activity tracks written',
        outcome: 'imported',
      },
      {
        message: '3 locations imported, 0 already in Aurboda; 1 activity tracks written',
        outcome: 'imported',
      },
      { message: undefined, outcome: 'imported' },
    ])
    const ids = [
      `google-fit-session-${Date.parse(at('08:00:00'))}-running`,
      `google-fit-session-${Date.parse(at('11:00:00'))}-walking`,
    ]
    const sessions = (await activities()).filter((a) => ids.includes(a.external_id))
    expect(sessions.map((a) => a.activity_type)).toEqual(['running', 'walking'])
    expect(await trackSources(sessions[0].id)).toEqual([{ point_count: 5, source: 'google_fit' }])
    expect(await trackSources(sessions[1].id)).toEqual([{ point_count: 3, source: 'google_fit' }])

    expect(await importAll()).toEqual([
      { message: 'Already in Aurboda', outcome: 'duplicate' },
      { message: '0 locations imported, 5 already in Aurboda', outcome: 'duplicate' },
      { message: '0 locations imported, 3 already in Aurboda', outcome: 'duplicate' },
      { message: 'Already in Aurboda', outcome: 'duplicate' },
    ])
    expect(await trackSources(sessions[0].id)).toEqual([{ point_count: 5, source: 'google_fit' }])
  })
})
