import { afterAll, beforeAll, describe, expect, test } from 'vitest'

import { insertTimeSeries } from '../../db/index.ts'
import {
  cleanTestDb,
  getTestDbClient,
  getTestUser,
  startTestDb,
  stopTestDb,
} from '../../test/db-test-helper.ts'
import {
  completeArchiveImport,
  defaultArchiveImportDeps,
  importArchiveFile,
  startArchiveImport,
} from './index.ts'

const CONTAINER_TIMEOUT = 120_000
const TIMEZONE = 'Europe/Stockholm'
const DIR = 'data_ALI_1700000000'

const FILES: Record<string, string> = {
  [`${DIR}/aggregates_steps.csv`]: 'date,value\n2023-01-05,8412\n2023-01-06,7300\n',
  [`${DIR}/bp.csv`]: 'Date,Heart rate,Systolic,Diastolic,Comments\n"2023-01-05 08:00:00",64,121,79,\n',
  [`${DIR}/sleep.csv`]: [
    'from,to,light (s),deep (s),rem (s),awake (s),wake up,Average heart rate,Heart rate (min),Heart rate (max)',
    '2023-01-04T23:10:00+01:00,2023-01-05T07:00:00+01:00,14400,5400,4800,3600,2,56,48,72',
  ].join('\n'),
  [`${DIR}/weight.csv`]: [
    'Date,"Weight (kg)","Fat mass (kg)","Bone mass (kg)","Muscle mass (kg)","Hydration (kg)",Comments',
    '"2023-01-05 07:45:12",80.5,16.1,3.2,60.1,45.3,',
  ].join('\n'),
}

const unwrap = <T>(result: { ok: true; value: T } | { ok: false; error: string }): T => {
  if (!result.ok) throw new Error(result.error)
  return result.value
}

const series = async (metrics: string[]) =>
  (
    await getTestDbClient().query<{ metric: string; source: string; time: Date; value: number }>(
      `SELECT metric, source, time, value FROM time_series
        WHERE metric = ANY($1) AND deleted_at IS NULL ORDER BY metric, time, source`,
      [metrics],
    )
  ).rows.map(
    (row) =>
      `${row.source} ${row.metric} ${new Date(row.time).toISOString().slice(0, 19)} ${Number(row.value)}`,
  )

const sleeps = async () =>
  (
    await getTestDbClient().query<{
      source: string
      external_id: string
      start_time: Date
      end_time: Date
      data: Record<string, unknown>
    }>(
      `SELECT source, external_id, start_time, end_time, data FROM activities
        WHERE activity_type = 'sleep' AND deleted_at IS NULL ORDER BY start_time`,
    )
  ).rows

describe('Withings import through the database', () => {
  const user = getTestUser()
  const base = defaultArchiveImportDeps({})
  const deps = { ...base, withings: { ...base.withings, getUserTimezone: async () => TIMEZONE } }

  const runImport = async () => {
    const run = await startArchiveImport(user, 'withings', deps)
    const outcomes: Record<string, { message?: string; outcome: string }> = {}
    for (const [path, content] of Object.entries(FILES)) {
      const result = unwrap(
        await importArchiveFile(
          user,
          run.id,
          { content_base64: Buffer.from(content).toString('base64'), path },
          deps,
        ),
      )
      outcomes[path.replace(`${DIR}/`, '')] = { message: result.message, outcome: result.outcome }
    }
    return { completed: unwrap(await completeArchiveImport(user, run.id, deps)), outcomes }
  }

  beforeAll(async () => {
    await startTestDb()
    await cleanTestDb()
    await insertTimeSeries(user, [
      {
        metric: 'steps',
        source: 'health_connect_aggregate',
        time: new Date('2023-01-05T23:00:00Z'),
        value: 7000,
      },
    ])
  }, CONTAINER_TIMEOUT)

  afterAll(async () => {
    await stopTestDb()
  })

  test('stores a weight, a blood pressure reading, a night and a day of steps, and a second run finds them', async () => {
    const first = await runImport()

    expect(first.outcomes).toEqual({
      'aggregates_steps.csv': {
        message: '1 daily step totals imported, 1 already in Aurboda',
        outcome: 'imported',
      },
      'bp.csv': {
        message:
          '1 systolic pressures imported, 0 already in Aurboda; 1 diastolic pressures imported, 0 already in Aurboda; 1 heart rates imported, 0 already in Aurboda',
        outcome: 'imported',
      },
      'sleep.csv': { message: '1 nights imported, 0 already in Aurboda', outcome: 'imported' },
      'weight.csv': {
        message:
          '1 weights imported, 0 already in Aurboda; 1 body fat percentages imported, 0 already in Aurboda; 1 bone masses imported, 0 already in Aurboda; 1 body water masses imported, 0 already in Aurboda',
        outcome: 'imported',
      },
    })
    expect(first.completed).toMatchObject({
      counts: { duplicate: 0, failed: 0, imported: 4, indexed: 0, skipped: 0 },
      status: 'completed',
    })

    expect(
      await series([
        'weight',
        'body_fat',
        'bone_mass',
        'body_water_mass',
        'blood_pressure_systolic',
        'blood_pressure_diastolic',
        'heart_rate',
        'steps',
      ]),
    ).toEqual([
      'withings blood_pressure_diastolic 2023-01-05T07:00:00 79',
      'withings blood_pressure_systolic 2023-01-05T07:00:00 121',
      'withings body_fat 2023-01-05T06:45:12 20',
      'withings body_water_mass 2023-01-05T06:45:12 45.3',
      'withings bone_mass 2023-01-05T06:45:12 3.2',
      'withings heart_rate 2023-01-05T07:00:00 64',
      'withings steps 2023-01-04T23:00:00 8412',
      'health_connect_aggregate steps 2023-01-05T23:00:00 7000',
      'withings weight 2023-01-05T06:45:12 80.5',
    ])
    expect(await sleeps()).toEqual([
      {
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
      },
    ])

    const second = await runImport()
    expect(second.outcomes).toEqual({
      'aggregates_steps.csv': {
        message: '0 daily step totals imported, 2 already in Aurboda',
        outcome: 'duplicate',
      },
      'bp.csv': {
        message:
          '0 systolic pressures imported, 1 already in Aurboda; 0 diastolic pressures imported, 1 already in Aurboda; 0 heart rates imported, 1 already in Aurboda',
        outcome: 'duplicate',
      },
      'sleep.csv': { message: '0 nights imported, 1 already in Aurboda', outcome: 'duplicate' },
      'weight.csv': {
        message:
          '0 weights imported, 1 already in Aurboda; 0 body fat percentages imported, 1 already in Aurboda; 0 bone masses imported, 1 already in Aurboda; 0 body water masses imported, 1 already in Aurboda',
        outcome: 'duplicate',
      },
    })
    expect(second.completed).toMatchObject({
      counts: { duplicate: 4, imported: 0, indexed: 0 },
      status: 'completed',
    })
    expect(await series(['weight', 'steps', 'heart_rate'])).toHaveLength(4)
    expect(await sleeps()).toHaveLength(1)
  })
})
