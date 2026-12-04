import { describe, expect, test } from 'vitest'

import { fakeArchiveImport } from '../../test/fake-archive-import-deps.ts'
import {
  checkArchiveImportPaths,
  completeArchiveImport,
  importArchiveFile,
  startArchiveImport,
} from './index.ts'

const USER = 'alice'
const DIR = 'data_ALI_1700000000'

const WEIGHT = [
  'Date,"Weight (kg)","Fat mass (kg)","Bone mass (kg)","Muscle mass (kg)","Hydration (kg)",Comments',
  '"2023-01-05 07:45:12",80.5,16.1,3.2,60.1,45.3,',
  '"2023-01-06 07:40:00",80.1,,,,,',
  'garbage,1,,,,,',
].join('\n')

const SLEEP = [
  'from,to,light (s),deep (s),rem (s),awake (s),wake up,Average heart rate,Heart rate (min),Heart rate (max)',
  '2023-01-04T23:10:00+01:00,2023-01-05T07:00:00+01:00,14400,5400,4800,3600,2,56,48,72',
  '2023-01-05T23:30:00+01:00,2023-01-06T06:30:00+01:00,15000,4000,4000,2200,1,55,47,70',
].join('\n')

const base64 = (text: string) => Buffer.from(text).toString('base64')

const unwrap = <T>(result: { ok: true; value: T } | { ok: false; error: string }): T => {
  if (!result.ok) throw new Error(result.error)
  return result.value
}

const start = async (fake = fakeArchiveImport()) => {
  const run = await startArchiveImport(USER, 'withings', fake.deps)
  const send = async (path: string, content: string) =>
    unwrap(await importArchiveFile(USER, run.id, { content_base64: base64(content), path }, fake.deps))
  const check = async (paths: string[]) =>
    unwrap(await checkArchiveImportPaths(USER, run.id, paths, fake.deps))
  const complete = async () => unwrap(await completeArchiveImport(USER, run.id, fake.deps))
  const item = (key: string) => fake.items(run.id).find((i) => i.key === key)
  return { check, complete, fake, item, run, send }
}

const series = (fake: ReturnType<typeof fakeArchiveImport>) =>
  fake.timeSeries.map((p) => `${p.source} ${p.metric} ${p.time.toISOString().slice(0, 19)} ${p.value}`)

describe('Withings import: check and complete', () => {
  test('asks for every file it reads, and completes without an index', async () => {
    const { check, complete } = await start()
    const paths = [
      `${DIR}/weight.csv`,
      `${DIR}/sleep.csv`,
      `${DIR}/aggregates_steps.csv`,
      `${DIR}/height.csv`,
    ]

    expect(await check(paths)).toEqual({ needed: paths.slice(0, 3) })
    expect(await complete()).toMatchObject({ counts: { indexed: 0 }, status: 'completed' })
  })
})

describe('Withings import: measurements', () => {
  test('stores each metric of weight.csv in the user timezone, once per run and once across runs', async () => {
    const fake = fakeArchiveImport()
    fake.timezone = 'Europe/Stockholm'
    const first = await start(fake)

    expect(await first.send(`${DIR}/weight.csv`, WEIGHT)).toMatchObject({
      message:
        '2 weights imported, 0 already in Aurboda; 1 body fat percentages imported, 0 already in Aurboda; 1 bone masses imported, 0 already in Aurboda; 1 body water masses imported, 0 already in Aurboda; 1 rows that could not be read left out',
      outcome: 'imported',
    })
    expect(series(fake)).toEqual([
      'withings weight 2023-01-05T06:45:12 80.5',
      'withings weight 2023-01-06T06:40:00 80.1',
      'withings body_fat 2023-01-05T06:45:12 20',
      'withings bone_mass 2023-01-05T06:45:12 3.2',
      'withings body_water_mass 2023-01-05T06:45:12 45.3',
    ])
    expect(first.item(`${DIR}/weight.csv`)).toMatchObject({ outcome: 'imported' })

    expect(await first.send(`${DIR}/weight.csv`, WEIGHT)).toMatchObject({ outcome: 'imported' })
    expect(fake.timeSeries).toHaveLength(5)

    const second = await start(fake)
    expect(await second.send(`${DIR}/weight.csv`, WEIGHT)).toMatchObject({
      message:
        '0 weights imported, 2 already in Aurboda; 0 body fat percentages imported, 1 already in Aurboda; 0 bone masses imported, 1 already in Aurboda; 0 body water masses imported, 1 already in Aurboda; 1 rows that could not be read left out',
      outcome: 'duplicate',
    })
    expect(fake.timeSeries).toHaveLength(5)
  })

  test('leaves out a reading another source has at the same time and value', async () => {
    const fake = fakeArchiveImport()
    fake.timeSeries.push({
      metric: 'blood_pressure_systolic',
      source: 'health_connect',
      time: new Date('2023-01-05T08:00:00Z'),
      value: 121,
    })
    const { send } = await start(fake)

    expect(
      await send('bp.csv', 'Date,Heart rate,Systolic,Diastolic,Comments\n2023-01-05 08:00:00,64,121,79,\n'),
    ).toMatchObject({
      message:
        '0 systolic pressures imported, 1 already in Aurboda; 1 diastolic pressures imported, 0 already in Aurboda; 1 heart rates imported, 0 already in Aurboda',
      outcome: 'imported',
    })
  })

  test('skips a file whose columns it does not read, naming the header', async () => {
    const { send } = await start()

    expect(await send('weight.csv', 'When,What\n2023-01-05,80\n')).toMatchObject({
      message: 'No columns this import reads; the header is When,What',
      outcome: 'skipped',
    })
    expect(await send('spo2.csv', 'Date,SpO2 (ppm)\n2023-01-05 03:00:00,96\n')).toMatchObject({
      message: 'No measurements; not read, of a unit this import does not know: SpO2 (ppm)',
      outcome: 'skipped',
    })
  })
})

describe('Withings import: steps and distance', () => {
  test('writes each day total by the cumulative rule, replacing its own points of those days', async () => {
    const fake = fakeArchiveImport()
    fake.timezone = 'Europe/Stockholm'
    const { send } = await start(fake)

    expect(await send('aggregates_steps.csv', 'date,value\n2023-01-05,8412\n2023-01-06,0\n')).toMatchObject({
      message: '1 daily step totals imported, 0 already in Aurboda',
      outcome: 'imported',
    })
    expect(await send('aggregates_distance.csv', 'date,value\n2023-01-05,6012.5\n')).toMatchObject({
      message: '1 daily distances imported, 0 already in Aurboda',
      outcome: 'imported',
    })
    expect(fake.cumulativeWrites).toEqual([
      {
        options: { replace_own_days: ['2023-01-05'] },
        points: [
          { metric: 'steps', source: 'withings', time: new Date('2023-01-04T23:00:00Z'), value: 8412 },
        ],
        source: 'withings',
        timezone: 'Europe/Stockholm',
      },
      {
        options: { replace_own_days: ['2023-01-05'] },
        points: [
          { metric: 'distance', source: 'withings', time: new Date('2023-01-04T23:00:00Z'), value: 6012.5 },
        ],
        source: 'withings',
        timezone: 'Europe/Stockholm',
      },
    ])
  })
})

describe('Withings import: sleep', () => {
  test('stores each night as a sleep with its stage durations and heart rates, once', async () => {
    const fake = fakeArchiveImport()
    const first = await start(fake)

    expect(await first.send(`${DIR}/sleep.csv`, SLEEP)).toMatchObject({
      message: '2 nights imported, 0 already in Aurboda',
      outcome: 'imported',
    })
    expect(fake.activities).toEqual([
      expect.objectContaining({
        activity_type: 'sleep',
        data: {
          average_hr: 56,
          awake_seconds: 3600,
          deep_sleep_seconds: 5400,
          light_sleep_seconds: 14_400,
          max_hr: 72,
          min_hr: 48,
          rem_sleep_seconds: 4800,
          total_sleep_duration: 24_600,
          wake_up_count: 2,
        },
        end_time: new Date('2023-01-05T06:00:00Z'),
        external_id: 'withings-sleep-2023-01-04T22:10:00.000Z',
        source: 'withings',
        start_time: new Date('2023-01-04T22:10:00Z'),
        title: 'Sleep',
      }),
      expect.objectContaining({ external_id: 'withings-sleep-2023-01-05T22:30:00.000Z' }),
    ])
    expect(fake.mutated).toEqual([
      {
        end: new Date('2023-01-06T05:30:00Z'),
        start: new Date('2023-01-04T22:10:00Z'),
        type: '*',
        user: USER,
      },
    ])

    const second = await start(fake)
    expect(await second.send(`${DIR}/sleep.csv`, SLEEP)).toMatchObject({
      message: '0 nights imported, 2 already in Aurboda',
      outcome: 'duplicate',
    })
    expect(fake.activities).toHaveLength(2)
  })

  test('leaves a night Aurboda has from another source, or deleted here', async () => {
    const fake = fakeArchiveImport()
    fake.activities.push({
      activity_type: 'sleep',
      end_time: new Date('2023-01-05T06:00:30Z'),
      external_id: 'hc-sleep-1',
      id: 'hc-1',
      source: 'health_connect',
      start_time: new Date('2023-01-04T22:09:40Z'),
    })
    fake.states.set('withings-sleep-2023-01-05T22:30:00.000Z', 'deleted')
    const { send } = await start(fake)

    expect(await send('sleep.csv', SLEEP)).toMatchObject({
      message: '0 nights imported, 1 already in Aurboda; 1 deleted in Aurboda',
      outcome: 'duplicate',
    })
    expect(fake.activities.map((a) => a.source)).toEqual(['health_connect'])
  })
})
