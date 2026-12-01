import { describe, expect, test } from 'vitest'

import { fakeArchiveImport } from '../../test/fake-archive-import-deps.ts'
import {
  checkArchiveImportPaths,
  completeArchiveImport,
  importArchiveFile,
  startArchiveImport,
} from './index.ts'

const USER = 'alice'
const UUID = '0f8fad5b-d9cb-469f-a165-70867728950e'
const sessionPath = (id: string) => `training-session_2021-06-01T07-00-00_${id}-${UUID}.json`
const SESSION = sessionPath('1001')
const DAY = `activity-2021-06-01-${UUID}.json`
const CALENDAR = `calendar-items-77-${UUID}.json`
const FITNESS = `fitness-test-results-77-2021-06-01-07-00-00-000-${UUID}.json`
const SLEEP = `sleep_result_77-${UUID}.json`

const SESSION_JSON = {
  durationMillis: 600_000,
  exercises: [
    {
      routes: {
        route: {
          startTime: '2021-06-01T07:00:00.000',
          wayPoints: [0, 30, 60, 90, 120].map((seconds, i) => ({
            altitude: 20 + i,
            elapsedMillis: seconds * 1000,
            latitude: 10 + i / 1000,
            longitude: 20,
          })),
        },
      },
      samples: {
        samples: [
          { intervalMillis: 1000, type: 'HEART_RATE', values: ['NaN', 120, 121, 0] },
          { intervalMillis: 1000, type: 'ALTITUDE', values: [0, 21, 22, 23] },
        ],
      },
      startTime: '2021-06-01T07:00:00',
      timezoneOffsetMinutes: 120,
    },
  ],
  hrAvg: 120,
  identifier: { id: '1001' },
  sport: { id: '1' },
  startTime: '2021-06-01T07:00:00',
  timezoneOffsetMinutes: 120,
}

const SLEEP_JSON = [
  {
    evaluation: { asleepDuration: 'PT7H', sleepType: 'SLEEP_PLUS' },
    night: '2021-06-02',
    sleepResult: {
      hypnogram: {
        sleepEnd: '2021-06-02T07:00:00+02:00',
        sleepStart: '2021-06-01T23:30:00+02:00',
        sleepStateChanges: [
          { offsetFromStart: 'PT0S', state: 'WAKE' },
          { offsetFromStart: 'PT30M', state: 'NONREM3' },
        ],
      },
    },
  },
  {
    evaluation: { sleepType: 'SLEEP_PLUS' },
    night: '2021-06-03',
    sleepResult: {
      hypnogram: { sleepEnd: '2021-06-03T06:00:00+02:00', sleepStart: '2021-06-02T23:00:00+02:00' },
    },
  },
  { night: '2021-06-04' },
]

const base64 = (text: string) => Buffer.from(text).toString('base64')

const unwrap = <T>(result: { ok: true; value: T } | { ok: false; error: string }): T => {
  if (!result.ok) throw new Error(result.error)
  return result.value
}

const start = async (fake = fakeArchiveImport()) => {
  const run = await startArchiveImport(USER, 'polar', fake.deps)
  const send = async (path: string, content: string | object) =>
    unwrap(
      await importArchiveFile(
        USER,
        run.id,
        { content_base64: base64(typeof content === 'string' ? content : JSON.stringify(content)), path },
        fake.deps,
      ),
    )
  const check = async (paths: string[]) =>
    unwrap(await checkArchiveImportPaths(USER, run.id, paths, fake.deps))
  const complete = async () => unwrap(await completeArchiveImport(USER, run.id, fake.deps))
  const item = (key: string) => fake.items(run.id).find((i) => i.key === key)
  return { check, complete, fake, item, run, send }
}

describe('Polar import: check', () => {
  test('settles the training sessions Aurboda has, or had, without their files, and asks for the rest', async () => {
    const fake = fakeArchiveImport()
    fake.states.set('polar-training-session-1', 'live')
    fake.states.set('polar-training-session-2', 'deleted')
    const { check, item } = await start(fake)
    const paths = [sessionPath('1'), sessionPath('2'), sessionPath('3'), DAY, CALENDAR, FITNESS, SLEEP]

    expect(await check(paths)).toEqual({
      needed: [sessionPath('3'), DAY, CALENDAR, FITNESS, SLEEP],
    })
    expect(item(sessionPath('1'))).toMatchObject({ message: 'Already in Aurboda', outcome: 'duplicate' })
    expect(item(sessionPath('2'))).toMatchObject({ message: 'Deleted in Aurboda', outcome: 'skipped' })
  })
})

describe('Polar import: training sessions', () => {
  test('stores the activity, its samples, locations and track', async () => {
    const { fake, item, send } = await start()

    const result = await send(SESSION, SESSION_JSON)

    expect(result).toMatchObject({
      message: 'Running imported; 2 heart rate samples, 3 elevation samples, 3 locations',
      outcome: 'imported',
    })
    const activity = fake.activities.find((a) => a.external_id === 'polar-training-session-1001')
    expect(activity).toMatchObject({
      activity_type: 'running',
      data: { average_hr: 120, polar_session_id: '1001', sport_id: '1' },
      end_time: new Date('2021-06-01T05:10:00Z'),
      source: 'polar',
      start_time: new Date('2021-06-01T05:00:00Z'),
      title: 'Running',
    })
    expect(item(SESSION)).toMatchObject({ activity_id: activity?.id, outcome: 'imported' })
    expect(
      fake.timeSeries.map((p) => `${p.source} ${p.metric} ${p.time.toISOString().slice(11, 19)} ${p.value}`),
    ).toEqual([
      'polar heart_rate 05:00:01 120',
      'polar heart_rate 05:00:02 121',
      'polar elevation 05:00:01 21',
      'polar elevation 05:00:02 22',
      'polar elevation 05:00:03 23',
    ])
    expect(fake.locations.map((l) => [l.source, l.time.toISOString().slice(11, 19), l.altitude])).toEqual([
      ['polar', '05:00:00', 20],
      ['polar', '05:01:00', 22],
      ['polar', '05:02:00', 24],
    ])
    expect(fake.tracks).toEqual([
      expect.objectContaining({ activity_id: activity?.id, full_resolution: true, source: 'polar' }),
    ])
    expect(fake.tracks[0].ewkt.match(/,/g)).toHaveLength(4)
    expect(fake.mutated).toEqual([
      {
        end: new Date('2021-06-01T05:10:00Z'),
        start: new Date('2021-06-01T05:00:00Z'),
        type: '*',
        user: USER,
      },
    ])
  })

  test('one Aurboda has from another source is a duplicate, and nothing of it is written', async () => {
    const fake = fakeArchiveImport()
    fake.activities.push({
      activity_type: 'running',
      end_time: new Date('2021-06-01T05:10:30Z'),
      external_id: 'strava-activity-5',
      id: 'strava-row',
      source: 'strava',
      start_time: new Date('2021-06-01T04:59:40Z'),
    })
    const { send } = await start(fake)

    expect(await send(SESSION, SESSION_JSON)).toMatchObject({
      activity_id: 'strava-row',
      message: 'Already in Aurboda from strava',
      outcome: 'duplicate',
    })
    expect(fake.activities).toHaveLength(1)
    expect(fake.timeSeries).toEqual([])
    expect(fake.locations).toEqual([])
    expect(fake.tracks).toEqual([])
  })

  test('sent again in the same run it answers its first outcome; a new run finds it in Aurboda', async () => {
    const { fake, send } = await start()
    const first = await send(SESSION, SESSION_JSON)
    const again = await send(SESSION, SESSION_JSON)

    expect(again).toMatchObject({
      activity_id: first.activity_id,
      message: first.message,
      outcome: 'imported',
    })
    expect(fake.activities).toHaveLength(1)

    const next = await start(fake)
    expect(await next.check([SESSION])).toEqual({ needed: [] })
    expect(await next.send(SESSION, SESSION_JSON)).toMatchObject({
      message: 'Already in Aurboda',
      outcome: 'duplicate',
    })
    expect(fake.activities).toHaveLength(1)
  })

  test('writes the samples and locations before the activity row, and the track after it', async () => {
    const fake = fakeArchiveImport()
    const calls: string[] = []
    const { polar } = fake.deps
    fake.deps.polar = {
      ...polar,
      insertActivity: async (...args) => {
        calls.push('activity')
        return polar.insertActivity(...args)
      },
      insertLocations: async (...args) => {
        calls.push('locations')
        return polar.insertLocations(...args)
      },
      insertTimeSeriesSkippingEqual: async (...args) => {
        calls.push('series')
        return polar.insertTimeSeriesSkippingEqual(...args)
      },
      upsertActivityTrack: async (...args) => {
        calls.push('track')
        return polar.upsertActivityTrack(...args)
      },
    }
    const { send } = await start(fake)

    expect(await send(SESSION, SESSION_JSON)).toMatchObject({ outcome: 'imported' })
    expect(calls).toEqual(['series', 'series', 'locations', 'activity', 'track'])
  })

  test('a failed sample write leaves no activity, and sending the file again imports it whole', async () => {
    const fake = fakeArchiveImport()
    const { polar } = fake.deps
    fake.deps.polar = {
      ...polar,
      insertTimeSeriesSkippingEqual: async () => {
        throw new Error('connection lost')
      },
    }
    const { item, send } = await start(fake)

    expect(await send(SESSION, SESSION_JSON)).toMatchObject({ message: 'connection lost', outcome: 'failed' })
    expect(item(SESSION)).toMatchObject({ outcome: 'failed' })
    expect(fake.activities).toEqual([])
    expect(fake.tracks).toEqual([])
    expect(fake.mutated).toEqual([])

    fake.deps.polar = polar
    expect(await send(SESSION, SESSION_JSON)).toMatchObject({
      message: 'Running imported; 2 heart rate samples, 3 elevation samples, 3 locations',
      outcome: 'imported',
    })
    expect(fake.activities).toHaveLength(1)
    expect(fake.tracks).toHaveLength(1)
  })

  test('a file that cannot be read fails alone; one without a start is skipped', async () => {
    const { item, send } = await start()

    expect(await send(SESSION, '{ not json')).toMatchObject({ outcome: 'failed' })
    expect(item(SESSION)).toMatchObject({ outcome: 'failed' })
    expect(await send(sessionPath('2'), { ...SESSION_JSON, startTime: undefined })).toMatchObject({
      message: 'No start time',
      outcome: 'skipped',
    })
    expect(await send(SESSION, SESSION_JSON)).toMatchObject({ outcome: 'imported' })
  })
})

describe('Polar import: daily activity, weights and fitness tests', () => {
  test('a day writes its steps through the cumulative rule in the user timezone, replacing its own day', async () => {
    const fake = fakeArchiveImport()
    fake.timezone = 'Europe/Stockholm'
    const { send } = await start(fake)

    expect(
      await send(DAY, {
        date: '2021-06-01',
        samples: {
          steps: [
            { localTime: '08:00:00.000', value: 30 },
            { localTime: '08:01:00.000', value: 0 },
            { localTime: '08:02:00.000', value: 12 },
          ],
        },
      }),
    ).toMatchObject({ message: '2 step samples imported, 0 already in Aurboda', outcome: 'imported' })
    expect(fake.cumulativeWrites).toEqual([
      {
        points: [
          { metric: 'steps', source: 'polar', time: new Date('2021-06-01T06:00:00Z'), value: 30 },
          { metric: 'steps', source: 'polar', time: new Date('2021-06-01T06:02:00Z'), value: 12 },
        ],
        options: { replace_own_days: ['2021-06-01'] },
        source: 'polar',
        timezone: 'Europe/Stockholm',
      },
    ])
  })

  test('a day without step samples, or without their times, is skipped', async () => {
    const { fake, send } = await start()
    const other = `activity-2021-06-02-${UUID}.json`
    const third = `activity-2021-06-03-${UUID}.json`

    expect(
      await send(DAY, { date: '2021-06-01', samples: { mets: [{ localTime: '00:00:00.000' }] } }),
    ).toEqual(expect.objectContaining({ message: 'No step samples', outcome: 'skipped' }))
    expect(await send(other, { date: '2021-06-02', samples: { steps: [{ value: 4 }] } })).toMatchObject({
      message: 'No step samples with a time',
      outcome: 'skipped',
    })
    expect(
      await send(third, {
        date: '2021-06-03',
        samples: { steps: [{ localTime: '00:00:00.000', value: 0 }] },
      }),
    ).toMatchObject({ message: 'No steps recorded', outcome: 'skipped' })
    expect(fake.cumulativeWrites).toEqual([])
  })

  test('weights at 12:00 UTC whatever the timezone, and a fitness test as VO2max', async () => {
    const fake = fakeArchiveImport()
    fake.timezone = 'Pacific/Auckland'
    const { send } = await start(fake)

    expect(
      await send(CALENDAR, {
        feelings: [{ date: '2021-06-01', value: 'GOOD' }],
        weights: [
          { date: '2021-06-01', weight: 72.4 },
          { date: '2021-06-08', weight: 72.1 },
        ],
      }),
    ).toMatchObject({ message: '2 weights imported, 0 already in Aurboda', outcome: 'imported' })
    expect(
      await send(FITNESS, {
        fitnessTestResult: { ownIndex: 48, timezoneOffsetMinutes: 120 },
        startTime: '2021-06-01T07:00:00.000',
      }),
    ).toMatchObject({ message: '1 VO2max results imported, 0 already in Aurboda', outcome: 'imported' })
    expect(fake.timeSeries.map((p) => [p.metric, p.time.toISOString(), p.value])).toEqual([
      ['weight', '2021-06-01T12:00:00.000Z', 72.4],
      ['weight', '2021-06-08T12:00:00.000Z', 72.1],
      ['vo2_max', '2021-06-01T05:00:00.000Z', 48],
    ])
    expect(await send(`calendar-items-78-${UUID}.json`, { notes: [] })).toMatchObject({ outcome: 'skipped' })
    expect(await send(`fitness-test-results-78-${UUID}.json`, { fitnessTestResult: {} })).toMatchObject({
      message: 'No fitness test result',
      outcome: 'skipped',
    })
  })
})

describe('Polar import: sleep', () => {
  test('the nights are listed, then each becomes a sleep at complete; a second run finds them', async () => {
    const { complete, fake, item, send } = await start()

    expect(await send(SLEEP, SLEEP_JSON)).toMatchObject({
      message: '2 nights listed; 1 without a start and end left out',
      outcome: 'indexed',
    })
    const run = await complete()

    expect(run).toMatchObject({ counts: { imported: 2, indexed: 0 }, status: 'completed' })
    const sleep = fake.activities.find((a) => a.external_id === 'polar-sleep-2021-06-02')
    expect(sleep).toMatchObject({
      activity_type: 'sleep',
      data: {
        asleep_seconds: 25_200,
        sleep_type: 'SLEEP_PLUS',
        stages: [
          { endTime: '2021-06-01T22:00:00.000Z', stage: 1, startTime: '2021-06-01T21:30:00.000Z' },
          { endTime: '2021-06-02T05:00:00.000Z', stage: 2, startTime: '2021-06-01T22:00:00.000Z' },
        ],
      },
      end_time: new Date('2021-06-02T05:00:00Z'),
      source: 'polar',
      start_time: new Date('2021-06-01T21:30:00Z'),
      title: 'Sleep',
    })
    expect(item('sleep:2021-06-02')).toMatchObject({ activity_id: sleep?.id, outcome: 'imported' })
    expect(fake.activities.find((a) => a.external_id === 'polar-sleep-2021-06-03')?.data).not.toHaveProperty(
      'stages',
    )

    const again = await start(fake)
    await again.send(SLEEP, SLEEP_JSON)
    expect(await again.complete()).toMatchObject({
      counts: { duplicate: 2, imported: 0 },
      status: 'completed',
    })
    expect(again.item('sleep:2021-06-02')).toMatchObject({
      message: 'Already in Aurboda',
      outcome: 'duplicate',
    })
  })

  test('a night Aurboda has from another source is a duplicate', async () => {
    const fake = fakeArchiveImport()
    fake.activities.push({
      activity_type: 'sleep',
      end_time: new Date('2021-06-02T05:00:30Z'),
      external_id: 'oura-sleep-9',
      id: 'oura-row',
      source: 'oura',
      start_time: new Date('2021-06-01T21:30:10Z'),
    })
    const { complete, item, send } = await start(fake)
    await send(SLEEP, SLEEP_JSON)
    await complete()

    expect(item('sleep:2021-06-02')).toMatchObject({
      activity_id: 'oura-row',
      message: 'Already in Aurboda from oura',
      outcome: 'duplicate',
    })
    expect(item('sleep:2021-06-03')).toMatchObject({ outcome: 'imported' })
  })

  test('a sleep file that is not a list fails', async () => {
    const { send } = await start()
    expect(await send(SLEEP, { nights: [] })).toMatchObject({
      message: 'Not a list of nights',
      outcome: 'failed',
    })
    expect(await send(SLEEP, 'not json')).toMatchObject({ outcome: 'failed' })
  })
})
