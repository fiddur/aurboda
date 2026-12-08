import { afterAll, beforeAll, describe, expect, test } from 'vitest'

import { processOuraData } from '../../integrations/oura/process.ts'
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

const unwrap = <T>(result: { ok: true; value: T } | { ok: false; error: string }): T => {
  if (!result.ok) throw new Error(result.error)
  return result.value
}

const SLEEP_PERIODS = {
  data: [
    {
      average_heart_rate: 55,
      average_hrv: 45,
      bedtime_end: '2025-01-16T07:00:00+01:00',
      bedtime_start: '2025-01-15T23:00:00+01:00',
      day: '2025-01-16',
      heart_rate: { interval: 300, items: [null, 52, 50] },
      id: 'sl-1',
      lowest_heart_rate: 48,
      sleep_phase_5_min: '4122334',
      type: 'long_sleep',
    },
  ],
}

const READINESS_CSV = [
  'id;contributors;day;score;temperature_deviation;timestamp',
  'rd-1;{"hrv_balance": 75, "previous_day_activity": null};2025-01-16;66;-0,2;2025-01-16T00:00:00+00:00',
  'rd-2;{"hrv_balance": 80};2025-01-17;71;0,1;2025-01-17T00:00:00+00:00',
].join('\n')

const HEART_RATE_CSV = 'bpm;source;timestamp\n60;awake;2025-01-16T10:00:00+00:00\n'

const DAILY_ACTIVITY_CSV =
  'id,day,score,steps,active_calories,timestamp\nda-1,2025-01-16,77,8500,420,2025-01-16T00:00:00+00:00\n'

const series = async (metric: string) =>
  (
    await getTestDbClient().query<{ time: Date; value: number; source: string }>(
      `SELECT time, value, source FROM time_series WHERE metric = $1 AND deleted_at IS NULL ORDER BY time`,
      [metric],
    )
  ).rows.map((row) => `${row.source} ${new Date(row.time).toISOString()} ${Number(row.value)}`)

const activities = async () =>
  (
    await getTestDbClient().query<{
      source: string
      activity_type: string
      start_time: Date
      end_time: Date
    }>(
      `SELECT source, activity_type, start_time, end_time FROM activities WHERE deleted_at IS NULL ORDER BY start_time`,
    )
  ).rows.map(
    (row) =>
      `${row.source} ${row.activity_type} ${new Date(row.start_time).toISOString()}–${new Date(row.end_time).toISOString()}`,
  )

const rawRecords = async () =>
  (
    await getTestDbClient().query<{ record_type: string; external_id: string }>(
      `SELECT record_type, external_id FROM raw_records WHERE source = 'oura' ORDER BY record_type, external_id`,
    )
  ).rows.map((row) => `${row.record_type} ${row.external_id}`)

describe('Oura export import through the database', () => {
  const user = getTestUser()
  const deps = defaultArchiveImportDeps({})

  const startRun = async () => {
    const run = await startArchiveImport(user, 'oura', deps)
    const send = async (path: string, content: string) => {
      const result = unwrap(
        await importArchiveFile(
          user,
          run.id,
          { content_base64: Buffer.from(content).toString('base64'), path },
          deps,
        ),
      )
      return { message: result.message, outcome: result.outcome }
    }
    const complete = async () => unwrap(await completeArchiveImport(user, run.id, deps))
    return { complete, send }
  }

  beforeAll(async () => {
    await startTestDb()
    await cleanTestDb()
    await processOuraData(user, 'dailyReadiness', [
      { day: '2025-01-17', id: 'rd-2', score: 71, timestamp: '2025-01-17T00:00:00+00:00' },
    ])
  }, CONTAINER_TIMEOUT)

  afterAll(async () => {
    await stopTestDb()
  })

  test('a night, its heart rate and the readiness days are stored as the sync stores them, once', async () => {
    const first = await startRun()
    expect(await first.send('oura.zip/sleepmodel.json', JSON.stringify(SLEEP_PERIODS))).toEqual({
      message: '1 sleep periods imported, 0 already in Aurboda',
      outcome: 'imported',
    })
    expect(await first.send('oura.zip/dailyreadiness.csv', READINESS_CSV)).toEqual({
      message: '1 daily readiness scores imported, 1 already in Aurboda',
      outcome: 'imported',
    })
    expect(await first.send('oura.zip/heartrate.csv', HEART_RATE_CSV)).toEqual({
      message: '1 heart rate imported, 0 already in Aurboda',
      outcome: 'imported',
    })
    expect(await first.send('oura.zip/dailyactivity.csv', DAILY_ACTIVITY_CSV)).toEqual({
      message: '1 daily activity imported, 0 already in Aurboda',
      outcome: 'imported',
    })
    expect(await first.complete()).toMatchObject({
      counts: { duplicate: 0, imported: 4 },
      status: 'completed',
    })

    expect(await activities()).toEqual(['oura sleep 2025-01-15T22:00:00.000Z–2025-01-16T06:00:00.000Z'])
    expect(await series('heart_rate')).toEqual([
      'oura 2025-01-15T22:05:00.000Z 52',
      'oura 2025-01-15T22:10:00.000Z 50',
      'oura 2025-01-16T10:00:00.000Z 60',
    ])
    expect(await series('steps')).toEqual(['oura 2025-01-16T00:00:00.000Z 8500'])
    expect(await series('activity_score')).toEqual(['oura 2025-01-16T00:00:00.000Z 77'])
    expect(await series('readiness_score')).toEqual([
      'oura 2025-01-16T00:00:00.000Z 66',
      'oura 2025-01-17T00:00:00.000Z 71',
    ])
    expect(await rawRecords()).toEqual([
      'daily_activity da-1',
      'daily_readiness rd-1',
      'daily_readiness rd-2',
      'sleep sl-1',
    ])

    const second = await startRun()
    expect(await second.send('oura.zip/sleepmodel.json', JSON.stringify(SLEEP_PERIODS))).toEqual({
      message: '0 sleep periods imported, 1 already in Aurboda',
      outcome: 'duplicate',
    })
    expect(await second.send('oura.zip/dailyreadiness.csv', READINESS_CSV)).toEqual({
      message: '0 daily readiness scores imported, 2 already in Aurboda',
      outcome: 'duplicate',
    })
    expect(await second.complete()).toMatchObject({
      counts: { duplicate: 2, imported: 0 },
      status: 'completed',
    })
    expect(await activities()).toHaveLength(1)
    expect(await series('heart_rate')).toHaveLength(3)
  })
})
