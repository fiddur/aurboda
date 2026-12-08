import { describe, expect, test } from 'vitest'

import { fakeArchiveImport } from '../../test/fake-archive-import-deps.ts'
import {
  checkArchiveImportPaths,
  completeArchiveImport,
  importArchiveFile,
  startArchiveImport,
} from './index.ts'

const USER = 'alice'

const DAILY_SLEEP_CSV = [
  'id;contributors;day;score;timestamp',
  'ds-1;{"deep_sleep": 57, "rem_sleep": 20};2025-01-15;63;2025-01-15T00:00:00+00:00',
  'ds-2;{"deep_sleep": 60};2025-01-16;70;2025-01-16T00:00:00+00:00',
].join('\n')

const SLEEP_PERIOD = {
  average_heart_rate: 55,
  average_hrv: 45,
  bedtime_end: '2025-01-16T07:00:00',
  bedtime_start: '2025-01-15T23:00:00',
  day: '2025-01-16',
  heart_rate: { interval: 300, items: [null, 52, 50] },
  id: 'sl-1',
  lowest_heart_rate: 48,
  sleep_phase_5_min: '4122334',
  type: 'long_sleep',
}

const READINESS = { contributors: { hrv_balance: 75 }, day: '2025-01-16', id: 'rd-1', score: 66 }

const SESSION = {
  day: '2025-01-16',
  end_datetime: '2025-01-16T18:30:00+01:00',
  heart_rate: { interval: 5, items: [60, 58] },
  heart_rate_variability: null,
  id: 'se-1',
  mood: 'good',
  motion_count: null,
  start_datetime: '2025-01-16T18:00:00+01:00',
  type: 'meditation',
}

const TAG = {
  comment: 'two pints',
  custom_name: null,
  end_time: null,
  id: 'tg-1',
  start_time: '2025-01-16T20:00:00+01:00',
  tag_type_code: 'tag_generic_beer',
}

const base64 = (text: string) => Buffer.from(text).toString('base64')

const setup = async () => {
  const fake = fakeArchiveImport()
  const run = await startArchiveImport(USER, 'oura', fake.deps)
  const send = async (path: string, content: string, runId = run.id) => {
    const result = await importArchiveFile(USER, runId, { content_base64: base64(content), path }, fake.deps)
    if (!result.ok) throw new Error(result.error)
    return { message: result.value.message, outcome: result.value.outcome }
  }
  return { fake, run, send }
}

describe('Oura export import', () => {
  test('needs every JSON and CSV file, and has no index', async () => {
    const { fake, run } = await setup()
    const paths = ['export.zip/dailysleep.csv', 'export.zip/sleep.json', 'export.zip/readme.txt']
    expect(await checkArchiveImportPaths(USER, run.id, paths, fake.deps)).toEqual({
      ok: true,
      value: { needed: ['export.zip/dailysleep.csv', 'export.zip/sleep.json'] },
    })
    expect(await completeArchiveImport(USER, run.id, fake.deps)).toMatchObject({
      ok: true,
      value: { status: 'completed' },
    })
  })

  test("hands the records to the Oura sync's processing as API documents", async () => {
    const { fake, send } = await setup()
    fake.timezone = 'Europe/Stockholm'

    expect(await send('export.zip/dailysleep.csv', DAILY_SLEEP_CSV)).toEqual({
      message: '2 daily sleep scores imported, 0 already in Aurboda',
      outcome: 'imported',
    })
    expect(await send('export.zip/sleepmodel.json', JSON.stringify({ data: [SLEEP_PERIOD] }))).toEqual({
      message: '1 sleep periods imported, 0 already in Aurboda',
      outcome: 'imported',
    })
    expect(await send('export.zip/dailyreadiness.json', JSON.stringify([READINESS]))).toMatchObject({
      outcome: 'imported',
    })

    expect(fake.ouraProcessed).toEqual([
      {
        data: [
          {
            contributors: { deep_sleep: 57, rem_sleep: 20 },
            day: '2025-01-15',
            id: 'ds-1',
            score: 63,
            timestamp: '2025-01-15T00:00:00+00:00',
          },
          {
            contributors: { deep_sleep: 60 },
            day: '2025-01-16',
            id: 'ds-2',
            score: 70,
            timestamp: '2025-01-16T00:00:00+00:00',
          },
        ],
        type: 'dailySleep',
      },
      {
        data: [
          {
            ...SLEEP_PERIOD,
            bedtime_end: '2025-01-16T07:00:00+01:00',
            bedtime_start: '2025-01-15T23:00:00+01:00',
          },
        ],
        type: 'sleep',
      },
      { data: [READINESS], type: 'dailyReadiness' },
    ])
    expect(fake.mutated).toEqual([
      {
        end: new Date('2025-01-16T06:00:00Z'),
        start: new Date('2025-01-15T22:00:00Z'),
        type: '*',
        user: USER,
      },
    ])
  })

  test('maps sessions and tags as the sync does, tags by the user’s mappings', async () => {
    const { fake, send } = await setup()
    fake.tagMappings = { tag_generic_beer: 'Beer' }

    await send(
      'session.csv',
      `id,start_datetime,end_datetime,type,mood,heart_rate\n${[
        SESSION.id,
        SESSION.start_datetime,
        SESSION.end_datetime,
        SESSION.type,
        SESSION.mood,
        `"${JSON.stringify(SESSION.heart_rate).replaceAll('"', '""')}"`,
      ].join(',')}\n`,
    )
    await send('enhancedtag.json', JSON.stringify([TAG]))

    expect(fake.ouraProcessed).toEqual([
      {
        data: [
          {
            endTime: new Date('2025-01-16T17:30:00Z'),
            heartRate: { interval: 5, items: [60, 58] },
            hrv: undefined,
            id: 'se-1',
            mood: 'good',
            motion: undefined,
            startTime: new Date('2025-01-16T17:00:00Z'),
            type: 'meditation',
          },
        ],
        type: 'sessions',
      },
      {
        data: [
          {
            comment: 'two pints',
            end_time: undefined,
            external_id: 'tg-1',
            source: 'oura',
            start_time: new Date('2025-01-16T19:00:00Z'),
            tag: 'Beer',
            tag_key: 'tag_generic_beer',
          },
        ],
        type: 'tags',
      },
    ])
  })

  test('leaves records Aurboda has a raw record of, from the sync or an earlier import, as they are', async () => {
    const { fake, send } = await setup()
    fake.rawRecords.push({
      data: {},
      external_id: 'ds-1',
      record_type: 'daily_sleep',
      recorded_at: new Date('2025-01-15T00:00:00Z'),
      source: 'oura',
    })

    expect(await send('dailysleep.csv', DAILY_SLEEP_CSV)).toEqual({
      message: '1 daily sleep scores imported, 1 already in Aurboda',
      outcome: 'imported',
    })
    expect(fake.ouraProcessed.map(({ data }) => (data as { id: string }[]).map(({ id }) => id))).toEqual([
      ['ds-2'],
    ])

    const again = await startArchiveImport(USER, 'oura', fake.deps)
    expect(await send('dailysleep.csv', DAILY_SLEEP_CSV, again.id)).toEqual({
      message: '0 daily sleep scores imported, 2 already in Aurboda',
      outcome: 'duplicate',
    })
    expect(fake.ouraProcessed).toHaveLength(1)
  })

  test('a file sent again in the run answers its first outcome; another at the same path is read', async () => {
    const { fake, run, send } = await setup()
    await send('sleep.json', JSON.stringify([SLEEP_PERIOD]))
    expect(await send('sleep.json', JSON.stringify([SLEEP_PERIOD]))).toEqual({
      message: '1 sleep periods imported, 0 already in Aurboda',
      outcome: 'imported',
    })
    expect(await send('sleep.json', JSON.stringify([{ ...SLEEP_PERIOD, id: 'sl-2' }]))).toMatchObject({
      outcome: 'imported',
    })
    expect(fake.ouraProcessed).toHaveLength(2)
    expect(fake.items(run.id).map((item) => item.key)).toEqual([
      expect.stringMatching(/^sleep\.json@sha256:[0-9a-f]{16}$/),
      expect.stringMatching(/^sleep\.json@sha256:[0-9a-f]{16}$/),
    ])
  })

  test('hands daily activity, SpO2, stress and workouts to the processing, and says what else a file held', async () => {
    const { fake, send } = await setup()
    fake.timezone = 'Europe/Stockholm'

    expect(
      await send(
        'oura.json',
        JSON.stringify({
          daily_activity: [{ day: '2025-01-15', id: 'da-1', score: 80, steps: 9000 }],
          dailyspo2: [{ day: '2025-01-15', id: 'sp-1', spo2_percentage: { average: 96.5 } }],
          dailystress: [{ day: '2025-01-15', id: 'st-1', recovery_high: 3600, stress_high: 1800 }],
          x: [{}],
        }),
      ),
    ).toEqual({
      message:
        '1 daily activity imported, 0 already in Aurboda; 1 daily SpO2 imported, 0 already in Aurboda; 1 daily stress imported, 0 already in Aurboda; 1 records of no known category left out',
      outcome: 'imported',
    })
    expect(
      await send(
        'workout.csv',
        'id,activity,calories,distance,intensity,label,source,start_datetime,end_datetime\nwo-1,cycling,300,12000,moderate,,confirmed,2025-01-15T17:00:00,2025-01-15T18:00:00\n',
      ),
    ).toEqual({ message: '1 workouts imported, 0 already in Aurboda', outcome: 'imported' })

    expect(fake.ouraProcessed).toEqual([
      { data: [{ day: '2025-01-15', id: 'da-1', score: 80, steps: 9000 }], type: 'dailyActivity' },
      { data: [{ day: '2025-01-15', id: 'sp-1', spo2_percentage: { average: 96.5 } }], type: 'dailySpo2' },
      {
        data: [{ day: '2025-01-15', id: 'st-1', recovery_high: 3600, stress_high: 1800 }],
        type: 'dailyStress',
      },
      {
        data: [
          {
            activity: 'cycling',
            calories: 300,
            distance: 12000,
            end_datetime: '2025-01-15T18:00:00+01:00',
            id: 'wo-1',
            intensity: 'moderate',
            source: 'confirmed',
            start_datetime: '2025-01-15T17:00:00+01:00',
          },
        ],
        type: 'workouts',
      },
    ])
    expect(fake.mutated).toEqual([
      {
        end: new Date('2025-01-15T17:00:00Z'),
        start: new Date('2025-01-15T16:00:00Z'),
        type: '*',
        user: USER,
      },
    ])
  })

  test('hands every heart rate row to the processing, each time, since its points are upserted', async () => {
    const { fake, send } = await setup()
    const csv =
      'bpm,source,timestamp\n60,awake,2025-01-15T10:00:00+00:00\n55,sleep,2025-01-15T02:00:00\n,live,\n'

    expect(await send('heartrate.csv', csv)).toEqual({
      message: '2 heart rate imported, 0 already in Aurboda; 1 without a time left out',
      outcome: 'imported',
    })
    const again = await startArchiveImport(USER, 'oura', fake.deps)
    expect(await send('heartrate.csv', csv, again.id)).toMatchObject({ outcome: 'imported' })

    expect(fake.ouraProcessed).toHaveLength(2)
    expect(fake.ouraProcessed[0]).toEqual({
      data: [
        {
          bpm: 60,
          id: 'heartrate-2025-01-15T10:00:00+00:00',
          source: 'awake',
          timestamp: '2025-01-15T10:00:00+00:00',
        },
        {
          bpm: 55,
          id: 'heartrate-2025-01-15T02:00:00+00:00',
          source: 'sleep',
          timestamp: '2025-01-15T02:00:00+00:00',
        },
      ],
      type: 'heartRate',
    })
  })

  test('counts records without a time, and skips a file with no records', async () => {
    const { send } = await setup()
    expect(await send('dailysleep.csv', 'id;day;score\nds-1;;63\n')).toEqual({
      message: '0 daily sleep scores imported, 0 already in Aurboda; 1 without a time left out',
      outcome: 'skipped',
    })
    expect(await send('dailyreadiness.csv', 'id;day;score\n')).toEqual({
      message: 'No records',
      outcome: 'skipped',
    })
  })

  test('skips a file of something else, naming it, and fails JSON that cannot be read', async () => {
    const { send } = await setup()
    expect(await send('export.zip/ringconfiguration.csv', 'id,color\nr,silver\n')).toEqual({
      message: 'ringconfiguration.csv is not an Oura export file this import reads (columns id, color)',
      outcome: 'skipped',
    })
    expect(await send('sleep.json', '{"data": [')).toMatchObject({ outcome: 'failed' })
  })
})
