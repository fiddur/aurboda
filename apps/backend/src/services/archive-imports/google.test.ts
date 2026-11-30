import { describe, expect, test } from 'vitest'

import { fakeArchiveImport } from '../../test/fake-archive-import-deps.ts'
import {
  checkArchiveImportPaths,
  completeArchiveImport,
  importArchiveFile,
  startArchiveImport,
} from './index.ts'

const USER = 'alice'
const FITNESS = 'Takeout/Google Health/Health Fitness Data_GoogleData'
const ACTIVITY = 'Takeout/Google Health/Physical Activity_GoogleData'
const SLEEPS = `${FITNESS}/UserSleeps_2024-01-01.csv`
const STAGES = `${FITNESS}/UserSleepStages_2024-01-01.csv`
const SCORES = `${FITNESS}/UserSleepScores_2024-01-01.csv`
const EXERCISES = `${FITNESS}/UserExercises_2024-01-01.csv`
const HEART_RATE = `${ACTIVITY}/Heart Rate/heart_rate_2024-01-05.csv`
const STEPS = `${ACTIVITY}/Steps/steps_2024-01-01.csv`
const GPS = `${ACTIVITY}/Gps Location/gps_location_2024-01-05.csv`
const SESSIONS = 'Takeout/Fit/All Sessions'
const FIT_HR = 'Takeout/Fit/All Data/raw_com.google.heart_rate.bpm_fi.polar.polarflow_.json'

const SLEEPS_CSV = [
  'sleep_id,sleep_type,minutes_in_sleep_period,minutes_after_wake_up,minutes_to_fall_asleep,minutes_asleep,minutes_awake,minutes_longest_awakening,minutes_to_persistent_sleep,start_utc_offset,sleep_start,end_utc_offset,sleep_end,data_source,algorithm_version,sleep_created,sleep_last_updated',
  '123,STAGES,480,0,0,430,50,12,5,+01:00,2024-01-01T22:30:00Z,+01:00,2024-01-02T06:30:00Z,DERIVED,2,,',
  '124,CLASSIC,420,0,0,400,20,5,5,+01:00,2024-01-02T22:00:00Z,+01:00,2024-01-03T05:00:00Z,DERIVED,2,,',
].join('\n')

const STAGES_CSV = [
  'sleep_id,sleep_stage_id,sleep_stage_type,start_utc_offset,sleep_stage_start,end_utc_offset,sleep_stage_end,data_source,algorithm_version,sleep_stage_created,sleep_stage_last_updated',
  '123,2,DEEP,+01:00,2024-01-01T23:00:00Z,+01:00,2024-01-02T00:00:00Z,DERIVED,2,,',
  '123,1,LIGHT,+01:00,2024-01-01T22:30:00Z,+01:00,2024-01-01T23:00:00Z,DERIVED,2,,',
  '999,1,LIGHT,+01:00,2024-02-01T22:30:00Z,+01:00,2024-02-01T23:00:00Z,DERIVED,2,,',
].join('\n')

const SCORES_CSV = [
  'sleep_id,sleep_score_id,data_source,score_utc_offset,score_time,overall_score,duration_score',
  '123,9,DERIVED,+01:00,2024-01-02T06:30:00Z,81,40',
  '124,10,DERIVED,+01:00,2024-01-03T05:00:00Z,-1,-1',
].join('\n')

const EXERCISES_CSV = [
  'exercise_id,exercise_start,exercise_end,utc_offset,exercise_created,exercise_last_updated,activity_name,log_type,pool_length,pool_length_unit,intervals,distance_units,tracker_total_calories,tracker_total_steps,tracker_total_distance_mm,tracker_total_altitude_mm,tracker_avg_heart_rate,tracker_peak_heart_rate,manually_logged_total_calories,manually_logged_total_steps,manually_logged_total_distance_mm,',
  '77,2024-01-05T07:00:00Z,2024-01-05T07:40:00Z,+01:00,,,Outdoor Run,TRACKER,,,,KILOMETERS,410,5100,6200000,30000,151,178,,,,',
  '78,2024-01-06T18:00:00Z,2024-01-06T19:00:00Z,+01:00,,,,MANUAL,,,,,,,,,,,300,,,',
].join('\n')

const base64 = (text: string) => Buffer.from(text).toString('base64')

const unwrap = <T>(result: { ok: true; value: T } | { ok: false; error: string }): T => {
  if (!result.ok) throw new Error(result.error)
  return result.value
}

const start = async (fake = fakeArchiveImport()) => {
  const run = await startArchiveImport(USER, 'google', fake.deps)
  const send = async (path: string, content: string | object) =>
    unwrap(
      await importArchiveFile(
        USER,
        run.id,
        { content_base64: base64(typeof content === 'string' ? content : JSON.stringify(content)), path },
        fake.deps,
      ),
    )
  const complete = async () => unwrap(await completeArchiveImport(USER, run.id, fake.deps))
  const item = (key: string) => fake.items(run.id).find((i) => i.key === key)
  return { complete, fake, item, run, send }
}

describe('Google import: the sleep and exercise index', () => {
  test('merges a sleep, its stages and its score whatever order their files come in', async () => {
    const { complete, fake, item, send } = await start()

    expect(await send(STAGES, STAGES_CSV)).toMatchObject({
      message: '2 sleeps with stages listed',
      outcome: 'indexed',
    })
    expect(await send(SCORES, SCORES_CSV)).toMatchObject({
      message: '2 sleep scores listed',
      outcome: 'indexed',
    })
    expect(await send(SLEEPS, SLEEPS_CSV)).toMatchObject({ message: '2 sleeps listed', outcome: 'indexed' })
    const run = await complete()

    expect(run.status).toBe('completed')
    expect(item('sleep:999')).toMatchObject({
      message: 'No sleep record for these stages',
      outcome: 'skipped',
    })
    const sleep = fake.activities.find((a) => a.external_id === 'google-health-sleep-123')
    expect(sleep).toMatchObject({
      activity_type: 'sleep',
      data: {
        data_source: 'DERIVED',
        minutes_asleep: 430,
        minutes_awake: 50,
        sleep_type: 'STAGES',
        stages: [
          { endTime: '2024-01-01T23:00:00.000Z', stage: 4, startTime: '2024-01-01T22:30:00.000Z' },
          { endTime: '2024-01-02T00:00:00.000Z', stage: 5, startTime: '2024-01-01T23:00:00.000Z' },
        ],
      },
      end_time: new Date('2024-01-02T06:30:00Z'),
      source: 'google_health',
      start_time: new Date('2024-01-01T22:30:00Z'),
      title: 'Sleep',
    })
    expect(item('sleep:123')).toMatchObject({ activity_id: sleep?.id, outcome: 'imported' })
    expect(fake.activities.find((a) => a.external_id === 'google-health-sleep-124')?.data).not.toHaveProperty(
      'stages',
    )
    expect(fake.timeSeries).toEqual([
      { metric: 'sleep_score', source: 'google_health', time: new Date('2024-01-02T06:30:00Z'), value: 81 },
    ])
    expect(fake.mutated).toHaveLength(2)
  })

  test('a sleep Aurboda has from another source, or under its id, is a duplicate; one deleted here is skipped', async () => {
    const fake = fakeArchiveImport()
    fake.activities.push({
      activity_type: 'sleep',
      end_time: new Date('2024-01-02T06:30:40Z'),
      external_id: 'oura-sleep-1',
      id: 'oura-row',
      source: 'oura',
      start_time: new Date('2024-01-01T22:29:30Z'),
    })
    fake.states.set('oura-sleep-1', 'live')
    fake.states.set('google-health-sleep-124', 'deleted')
    const { complete, item, send } = await start(fake)
    await send(SLEEPS, SLEEPS_CSV)
    await send(SCORES, SCORES_CSV)
    await complete()

    expect(item('sleep:123')).toMatchObject({
      activity_id: 'oura-row',
      message: 'Already in Aurboda from oura',
      outcome: 'duplicate',
    })
    expect(item('sleep:124')).toMatchObject({ message: 'Deleted in Aurboda', outcome: 'skipped' })
    expect(fake.timeSeries).toEqual([])

    const again = await start(fake)
    await again.send(SLEEPS, SLEEPS_CSV)
    await again.complete()
    expect(again.item('sleep:123')).toMatchObject({ outcome: 'duplicate' })
  })

  test('an exercise gets its type, totals and the track of the Google Health locations it spans', async () => {
    const { complete, fake, item, send } = await start()
    await send(
      GPS,
      [
        'timestamp,latitude,longitude,altitude,data source',
        '2024-01-05T07:00:10Z,59.33,18.06,20,Google Health App',
        '2024-01-05T07:10:00Z,59.34,18.07,22,Google Health App',
        '2024-01-05T07:39:00Z,59.35,18.08,,Google Health App',
        '2024-01-05T09:00:00Z,59.40,18.10,,Google Health App',
      ].join('\n'),
    )
    await send(EXERCISES, EXERCISES_CSV)
    await complete()

    const run = fake.activities.find((a) => a.external_id === 'google-health-exercise-77')
    expect(run).toMatchObject({
      activity_type: 'running',
      data: { average_hr: 151, calories: 410, distance: 6200, log_type: 'TRACKER', max_hr: 178, steps: 5100 },
      end_time: new Date('2024-01-05T07:40:00Z'),
      source: 'google_health',
      start_time: new Date('2024-01-05T07:00:00Z'),
      title: 'Outdoor Run',
    })
    expect(fake.tracks).toEqual([
      expect.objectContaining({ activity_id: run?.id, full_resolution: true, source: 'google_health' }),
    ])
    expect(fake.tracks[0].ewkt).toContain('18.06 59.33 20 10')
    expect(fake.tracks[0].ewkt.match(/,/g)).toHaveLength(2)

    const workout = fake.activities.find((a) => a.external_id === 'google-health-exercise-78')
    expect(workout).toMatchObject({
      activity_type: 'other_workout',
      data: { calories: 300, log_type: 'MANUAL' },
    })
    expect(workout?.title).toBe('other_workout')
    expect(item('exercise:78')).toMatchObject({ outcome: 'imported' })
    expect(fake.tracks).toHaveLength(1)
  })
})

describe('Google import: Google Health activity files', () => {
  test('heart rate is written leaving out what another source has, with counts', async () => {
    const fake = fakeArchiveImport()
    fake.timeSeries.push({
      metric: 'heart_rate',
      source: 'oura',
      time: new Date('2024-01-05T07:00:00Z'),
      value: 72,
    })
    const { send } = await start(fake)
    const csv = [
      'timestamp,beats per minute,data source',
      '2024-01-05T07:00:00Z,72,Charge 2',
      '2024-01-05T07:00:05Z,75,Charge 2',
    ].join('\n')

    expect(await send(HEART_RATE, csv)).toMatchObject({
      message: '1 heart rate samples imported, 1 already in Aurboda',
      outcome: 'imported',
    })
    expect(await send(`${HEART_RATE.replace('2024-01-05', '2024-01-06')}`, csv)).toMatchObject({
      message: '0 heart rate samples imported, 2 already in Aurboda',
      outcome: 'duplicate',
    })
  })

  test('a file sent again in the same run answers its first outcome', async () => {
    const { fake, send } = await start()
    const csv = ['timestamp,beats per minute,data source', '2024-01-05T07:00:05Z,75,Charge 2'].join('\n')

    const first = await send(HEART_RATE, csv)
    expect(await send(HEART_RATE, csv)).toMatchObject({ message: first.message, outcome: 'imported' })
    expect(fake.timeSeries).toHaveLength(1)
  })

  test('steps go through the cumulative rule, in the user timezone', async () => {
    const fake = fakeArchiveImport()
    fake.timezone = 'Europe/Stockholm'
    const { send } = await start(fake)

    expect(
      await send(
        STEPS,
        [
          'timestamp,steps,data source',
          '2024-01-01T10:00:00Z,85,MobileTrack',
          '2024-01-01T10:01:00Z,0,MobileTrack',
        ].join('\n'),
      ),
    ).toMatchObject({ message: '1 step samples imported, 0 already in Aurboda', outcome: 'imported' })
    expect(fake.cumulativeWrites).toEqual([
      {
        points: [
          { metric: 'steps', source: 'google_health', time: new Date('2024-01-01T10:00:00Z'), value: 85 },
        ],
        source: 'google_health',
        timezone: 'Europe/Stockholm',
      },
    ])
  })

  test('a file without usable rows is skipped with the header it has', async () => {
    const { send } = await start()
    expect(await send(STEPS, 'time,count\n2024-01-01T10:00:00Z,85\n')).toMatchObject({
      message: 'No usable rows; the header is time,count',
      outcome: 'skipped',
    })
  })

  test('GPS points are stored as locations, a second time as already there', async () => {
    const { fake, send } = await start()
    const csv = [
      'timestamp,latitude,longitude,altitude,data source',
      '2024-01-05T07:00:10Z,59.33,18.06,20,App',
    ].join('\n')
    expect(await send(GPS, csv)).toMatchObject({ message: '1 locations imported, 0 already in Aurboda' })
    expect(await send(GPS.replace('01-05', '01-06'), csv)).toMatchObject({
      message: '0 locations imported, 1 already in Aurboda',
      outcome: 'duplicate',
    })
    expect(fake.locations).toEqual([
      {
        altitude: 20,
        lat: 59.33,
        lon: 18.06,
        source: 'google_health',
        time: new Date('2024-01-05T07:00:10Z'),
      },
    ])
  })
})

const runSession = {
  aggregate: [
    { floatValue: 350.8, metricName: 'com.google.calories.expended' },
    { floatValue: 2871.5, metricName: 'com.google.distance.delta' },
    { intValue: 3012, metricName: 'com.google.step_count.delta' },
  ],
  application: { packageName: 'com.strava' },
  endTime: '2018-01-17T08:09:20Z',
  fitnessActivity: 'running',
  name: 'Morning Run',
  startTime: '2018-01-17T07:48:33Z',
}

describe('Google import: Google Fit sessions', () => {
  test('a session becomes a google_fit activity with its aggregates and the app that wrote it', async () => {
    const { fake, send } = await start()
    const result = await send(`${SESSIONS}/2018-01-17T08_48_33+01_00_RUNNING.json`, runSession)

    expect(result).toMatchObject({ outcome: 'imported' })
    expect(fake.activities).toEqual([
      {
        activity_type: 'running',
        data: { calories: 350.8, distance: 2871.5, origin_app: 'com.strava', steps: 3012 },
        end_time: new Date('2018-01-17T08:09:20Z'),
        external_id: `google-fit-session-${Date.parse('2018-01-17T07:48:33Z')}-running`,
        id: result.activity_id,
        source: 'google_fit',
        start_time: new Date('2018-01-17T07:48:33Z'),
        title: 'Morning Run',
      },
    ])
  })

  test('a session equivalent to one Aurboda has is a duplicate; an awake period is skipped', async () => {
    const fake = fakeArchiveImport()
    fake.activities.push({
      activity_type: 'running',
      end_time: new Date('2018-01-17T08:09:00Z'),
      external_id: 'strava-activity-1',
      id: 'strava-row',
      source: 'strava',
      start_time: new Date('2018-01-17T07:48:33Z'),
    })
    const { send } = await start(fake)

    expect(await send(`${SESSIONS}/a_RUNNING.json`, runSession)).toMatchObject({
      activity_id: 'strava-row',
      message: 'Already in Aurboda from strava',
      outcome: 'duplicate',
    })
    expect(
      await send(`${SESSIONS}/b_SLEEP.AWAKE.json`, {
        endTime: '2018-01-18T03:10:00Z',
        fitnessActivity: 'sleep.awake',
        startTime: '2018-01-18T03:00:00Z',
      }),
    ).toMatchObject({ message: 'An awake period, not an activity', outcome: 'skipped' })
    expect(fake.activities).toHaveLength(1)
  })

  test('a sleep session takes its stages from its segments', async () => {
    const { fake, send } = await start()
    await send(`${SESSIONS}/c_SLEEP.json`, {
      application: { packageName: 'com.ouraring.oura' },
      endTime: '2018-01-18T06:00:00Z',
      fitnessActivity: 'sleep',
      segment: [
        { endTime: '2018-01-18T03:00:00Z', fitnessActivity: 'sleep', startTime: '2018-01-17T23:00:00Z' },
        {
          endTime: '2018-01-18T03:10:00Z',
          fitnessActivity: 'sleep.awake',
          startTime: '2018-01-18T03:00:00Z',
        },
        { endTime: '2018-01-18T06:00:00Z', fitnessActivity: 'sleep', startTime: '2018-01-18T03:10:00Z' },
      ],
      startTime: '2018-01-17T23:00:00Z',
    })

    expect(fake.activities[0]).toMatchObject({
      activity_type: 'sleep',
      data: { origin_app: 'com.ouraring.oura', stages: [{ stage: 2 }, { stage: 1 }, { stage: 2 }] },
      title: 'sleep',
    })
  })
})

describe('Google import: tracks of Google Fit sessions', () => {
  const FIT_LOCATIONS = 'Takeout/Fit/All Data/raw_com.google.location.sample_com.strava_.json'
  const at = (time: string) => `2024-05-01T${time}Z`
  const locationPart = (...times: string[]) => ({
    'Data Points': times.map((time, i) => ({
      dataTypeName: 'com.google.location.sample',
      fitValue: [
        { value: { fpVal: 59.3 + i / 1000 } },
        { value: { fpVal: 18.06 } },
        { value: { fpVal: 5 } },
        { value: { fpVal: 20 } },
      ],
      startTimeNanos: Date.parse(at(time)) * 1_000_000,
    })),
    'Data Source': 'raw:com.google.location.sample:com.strava:',
  })
  const session = (fitnessActivity: string, from: string, to: string) => ({
    endTime: at(to),
    fitnessActivity,
    startTime: at(from),
  })
  const pointsOf = (ewkt: string) => ewkt.split(',').length

  test('a session imported before its locations gets its track when they come', async () => {
    const { fake, send } = await start()
    const ride = await send(`${SESSIONS}/a_BIKING.json`, session('biking', '08:00:00', '09:00:00'))
    expect(fake.tracks).toEqual([])

    expect(
      await send(`${FIT_LOCATIONS}#1`, locationPart('08:05:00', '08:20:00', '08:40:00', '10:00:00')),
    ).toMatchObject({
      message: '4 locations imported, 0 already in Aurboda; 1 activity tracks written',
      outcome: 'imported',
    })
    expect(fake.tracks).toEqual([
      expect.objectContaining({ activity_id: ride.activity_id, full_resolution: true, source: 'google_fit' }),
    ])
    expect(pointsOf(fake.tracks[0].ewkt)).toBe(3)
  })

  test('a session imported after its locations gets its track at once', async () => {
    const { fake, send } = await start()
    expect(await send(`${FIT_LOCATIONS}#1`, locationPart('08:05:00', '08:20:00', '08:40:00'))).toMatchObject({
      message: '3 locations imported, 0 already in Aurboda',
    })

    const ride = await send(`${SESSIONS}/a_BIKING.json`, session('biking', '08:00:00', '09:00:00'))

    expect(fake.tracks).toEqual([
      expect.objectContaining({ activity_id: ride.activity_id, source: 'google_fit' }),
    ])
    expect(pointsOf(fake.tracks[0].ewkt)).toBe(3)
  })

  test('locations in several parts, before and after the session, all end up in one track', async () => {
    const { fake, send } = await start()
    await send(`${FIT_LOCATIONS}#1`, locationPart('08:05:00', '08:10:00'))
    await send(`${SESSIONS}/a_RUNNING.json`, session('running', '08:00:00', '09:00:00'))
    expect(pointsOf(fake.tracks[0].ewkt)).toBe(2)

    expect(await send(`${FIT_LOCATIONS}#2`, locationPart('08:30:00', '08:50:00', '08:55:00'))).toMatchObject({
      message: '3 locations imported, 0 already in Aurboda; 1 activity tracks written',
    })
    expect(fake.tracks).toHaveLength(1)
    expect(pointsOf(fake.tracks[0].ewkt)).toBe(5)

    expect(
      await send(
        'Takeout/Fit/All Data/derived_com.google.location.sample_com.google.android.apps.fitness_app_location.json',
        locationPart('08:30:00'),
      ),
    ).toMatchObject({
      message: '0 locations imported, 1 already in Aurboda',
    })
  })

  test('a sleep or a meditation gets no track, either way round', async () => {
    const { fake, send } = await start()
    await send(`${FIT_LOCATIONS}#1`, locationPart('01:00:00', '01:10:00'))
    await send(`${SESSIONS}/a_SLEEP.json`, session('sleep', '00:30:00', '06:00:00'))
    await send(`${SESSIONS}/b_MEDITATION.json`, session('meditation', '07:00:00', '07:20:00'))
    await send(`${FIT_LOCATIONS}#2`, locationPart('07:05:00', '07:10:00'))

    expect(fake.activities.map((a) => a.activity_type)).toEqual(['sleep', 'meditation'])
    expect(fake.tracks).toEqual([])
  })

  test('one location file writes at most 200 tracks, and says so', async () => {
    const fake = fakeArchiveImport()
    const times: string[] = []
    for (let i = 0; i < 201; i++) {
      const startMs = Date.parse(at('00:00:00')) + i * 60_000
      fake.activities.push({
        activity_type: 'walking',
        end_time: new Date(startMs + 50_000),
        external_id: `google-fit-session-${startMs}-walking`,
        id: `activity-${i}`,
        source: 'google_fit',
        start_time: new Date(startMs),
      })
      times.push(
        new Date(startMs + 10_000).toISOString().slice(11, 19),
        new Date(startMs + 20_000).toISOString().slice(11, 19),
      )
    }
    const { send } = await start(fake)

    expect(await send(`${FIT_LOCATIONS}#1`, locationPart(...times))).toMatchObject({
      message:
        '402 locations imported, 0 already in Aurboda; 200 activity tracks written (at most 200 per file: more activities in its time range were left without theirs)',
    })
    expect(fake.tracks).toHaveLength(200)
  })
})

describe('Google import: Google Fit data streams', () => {
  const nanos = (iso: string) => Date.parse(iso) * 1_000_000

  test('each part of a stream is imported on its own: heart rate, locations, steps and weight', async () => {
    const { fake, item, send } = await start()
    const hr = await send(`${FIT_HR}#2`, {
      'Data Points': [
        {
          dataTypeName: 'com.google.heart_rate.bpm',
          fitValue: [{ value: { fpVal: 135 } }],
          startTimeNanos: nanos('2024-04-05T10:00:00Z'),
        },
        {
          dataTypeName: 'com.google.heart_rate.bpm',
          fitValue: [{ value: { fpVal: 0 } }],
          startTimeNanos: nanos('2024-04-05T10:00:01Z'),
        },
      ],
      'Data Source': 'raw:com.google.heart_rate.bpm:fi.polar.polarflow:',
    })
    const location = await send('Takeout/Fit/All Data/raw_com.google.location.sample_com.strava_.json#1', {
      'Data Points': [
        {
          dataTypeName: 'com.google.location.sample',
          fitValue: [
            { value: { fpVal: 59.33 } },
            { value: { fpVal: 18.06 } },
            { value: { fpVal: 5 } },
            { value: { fpVal: 21 } },
          ],
          startTimeNanos: nanos('2024-04-05T10:00:00Z'),
        },
      ],
      'Data Source': 'raw:com.google.location.sample:com.strava:',
    })
    const steps = await send(
      'Takeout/Fit/All Data/derived_com.google.step_count.delta_com.google.android.gms_merge_step_deltas.json#1',
      {
        'Data Points': [
          {
            dataTypeName: 'com.google.step_count.delta',
            fitValue: [{ value: { intVal: 42 } }],
            startTimeNanos: nanos('2024-04-05T10:00:00Z'),
          },
        ],
        'Data Source': 'derived:com.google.step_count.delta:com.google.android.gms:merge_step_deltas',
      },
    )
    const weight = await send(
      'Takeout/Fit/All Data/raw_com.google.weight_com.google.android.apps.fitness_user_input.json',
      {
        'Data Points': [
          {
            dataTypeName: 'com.google.weight',
            fitValue: [{ value: { fpVal: 81.5 } }],
            startTimeNanos: nanos('2024-04-05T07:00:00Z'),
          },
        ],
        'Data Source': 'raw:com.google.weight:com.google.android.apps.fitness:user_input',
      },
    )

    expect([hr, location, steps, weight].map(({ message, outcome }) => ({ message, outcome }))).toEqual([
      { message: '1 heart rate samples imported, 0 already in Aurboda', outcome: 'imported' },
      { message: '1 locations imported, 0 already in Aurboda', outcome: 'imported' },
      { message: '1 step samples imported, 0 already in Aurboda', outcome: 'imported' },
      { message: '1 weights imported, 0 already in Aurboda', outcome: 'imported' },
    ])
    expect(item(`${FIT_HR}#2`)).toMatchObject({ outcome: 'imported' })
    expect(fake.timeSeries).toEqual([
      { metric: 'heart_rate', source: 'google_fit', time: new Date('2024-04-05T10:00:00Z'), value: 135 },
      { metric: 'steps', source: 'google_fit', time: new Date('2024-04-05T10:00:00Z'), value: 42 },
      { metric: 'weight', source: 'google_fit', time: new Date('2024-04-05T07:00:00Z'), value: 81.5 },
    ])
    expect(fake.cumulativeWrites.map((write) => write.source)).toEqual(['google_fit'])
    expect(fake.locations).toEqual([
      {
        accuracy: 5,
        altitude: 21,
        lat: 59.33,
        lon: 18.06,
        source: 'google_fit',
        time: new Date('2024-04-05T10:00:00Z'),
      },
    ])
  })

  test('of two streams with a value for the same second, the first one stays', async () => {
    const { fake, send } = await start()
    const part = (bpm: number) => ({
      'Data Points': [
        {
          dataTypeName: 'com.google.heart_rate.bpm',
          fitValue: [{ value: { fpVal: bpm } }],
          startTimeNanos: nanos('2024-04-05T10:00:00Z'),
        },
      ],
      'Data Source': 'raw:com.google.heart_rate.bpm:x:',
    })
    await send(`${FIT_HR}#1`, part(135))

    expect(
      await send('Takeout/Fit/All Data/raw_com.google.heart_rate.bpm_com.healthsync_.json', part(150)),
    ).toMatchObject({ message: '0 heart rate samples imported, 1 already in Aurboda', outcome: 'duplicate' })
    expect(fake.timeSeries.map((point) => point.value)).toEqual([135])
  })

  test('a stream of a type not read, or not a data file, is skipped with what it has', async () => {
    const { send } = await start()
    expect(
      await send(`${FIT_HR}#1`, {
        'Data Points': [
          { dataTypeName: 'com.google.speed', fitValue: [{ value: { fpVal: 3 } }], startTimeNanos: 1 },
        ],
        'Data Source': 'raw:com.google.speed:x:',
      }),
    ).toMatchObject({
      message: 'No data points this import reads in raw:com.google.speed:x: (types: com.google.speed)',
      outcome: 'skipped',
    })
    expect(await send(`${FIT_HR}#3`, { other: [] })).toMatchObject({
      message: 'Not a Google Fit data file: keys other',
      outcome: 'skipped',
    })
  })

  test('check asks for every file', async () => {
    const { fake, run } = await start()
    const paths = [
      HEART_RATE,
      `${SESSIONS}/a_RUNNING.json`,
      `${FIT_HR}#1`,
      SLEEPS,
      'Takeout/Fit/Activities/a.tcx',
    ]
    expect(unwrap(await checkArchiveImportPaths(USER, run.id, paths, fake.deps)).needed).toEqual(
      paths.slice(0, 4),
    )
  })
})
