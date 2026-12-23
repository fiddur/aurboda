import { afterAll, beforeAll, describe, expect, test } from 'vitest'

import { getSleepSessions, insertActivity, insertLocations } from '../../db/index.ts'
import {
  cleanTestDb,
  getTestDbClient,
  getTestUser,
  startTestDb,
  stopTestDb,
} from '../../test/db-test-helper.ts'
import { toCountedSleeps } from '../sleep-debt.ts'
import {
  checkArchiveImportPaths,
  completeArchiveImport,
  defaultArchiveImportDeps,
  importArchiveFile,
  listArchiveImportItems,
  startArchiveImport,
} from './index.ts'

const CONTAINER_TIMEOUT = 120_000

const XML = 'apple_health_export/export.xml'
const PART = `${XML}#00001`
const ROUTE = 'apple_health_export/workout-routes/route_2025-06-01_9.00am.gpx'
const Q = 'HKQuantityTypeIdentifier'
const SLEEP = 'HKCategoryTypeIdentifierSleepAnalysis'
const V = 'HKCategoryValueSleepAnalysis'

const time = (iso: string) => iso.replace('T', ' ').replace('Z', ' +0000')

const rec = (type: string, start: string, end: string, value: string, unit = '') =>
  `<Record type="${type}" sourceName="Watch" unit="${unit}" startDate="${time(start)}" endDate="${time(end)}" value="${value}"/>`

const EXPORT = `<HealthData>
${rec(`${Q}HeartRate`, '2025-06-01T07:01:00Z', '2025-06-01T07:01:00Z', '140', 'count/min')}
${rec(`${Q}HeartRate`, '2025-06-01T07:05:00Z', '2025-06-01T07:05:00Z', '152', 'count/min')}
${rec(`${Q}StepCount`, '2025-06-01T07:00:00Z', '2025-06-01T07:02:00Z', '300', 'count')}
${rec(SLEEP, '2025-05-31T21:00:00Z', '2025-05-31T23:00:00Z', `${V}AsleepCore`)}
${rec(SLEEP, '2025-05-31T23:00:00Z', '2025-05-31T23:30:00Z', `${V}Awake`)}
${rec(SLEEP, '2025-05-31T23:30:00Z', '2025-06-01T05:00:00Z', `${V}AsleepDeep`)}
<Workout workoutActivityType="HKWorkoutActivityTypeRunning" totalDistance="2.5" totalDistanceUnit="km" sourceName="Watch" startDate="${time('2025-06-01T07:00:00Z')}" endDate="${time('2025-06-01T07:20:00Z')}">
 <WorkoutStatistics type="${Q}HeartRate" startDate="${time('2025-06-01T07:00:00Z')}" endDate="${time('2025-06-01T07:20:00Z')}" average="146" maximum="160" unit="count/min"/>
 <WorkoutRoute sourceName="Watch"><FileReference path="/workout-routes/route_2025-06-01_9.00am.gpx"/></WorkoutRoute>
</Workout>
</HealthData>
`

const GPX = `<?xml version="1.0" encoding="UTF-8"?>
<gpx version="1.1" creator="Apple Health Export" xmlns="http://www.topografix.com/GPX/1/1"><trk><name>Route</name><trkseg>
${[0, 1, 2, 3]
  .map(
    (minute) =>
      `<trkpt lon="11.9" lat="${57.7 + minute / 1000}"><ele>${12 + minute}</ele><time>2025-06-01T07:0${minute}:10Z</time></trkpt>`,
  )
  .join('\n')}
</trkseg></trk></gpx>`

const RIDE_START = '2016-06-27T04:32:58Z'
const RIDE_END = '2016-06-27T05:32:10Z'
const stravaRide = (duration = ' duration="59.2" durationUnit="min"') =>
  `<Workout workoutActivityType="HKWorkoutActivityTypeCycling"${duration} totalDistance="18.7" totalDistanceUnit="km" sourceName="Strava" startDate="${time(RIDE_START)}" endDate="${time(RIDE_START)}"/>`

const OLD_EXPORT = `<HealthData>
${stravaRide()}
${stravaRide()}
<Record type="${SLEEP}" sourceName="iPhone" startDate="${time('2017-03-01T22:00:00Z')}" endDate="${time('2017-03-02T06:00:00Z')}" value="${V}InBed"/>
</HealthData>
`

const unwrap = <T>(result: { ok: true; value: T } | { ok: false; error: string }): T => {
  if (!result.ok) throw new Error(result.error)
  return result.value
}

const activities = async () =>
  (
    await getTestDbClient().query<{
      id: string
      source: string
      external_id: string
      activity_type: string
      start_time: Date
      end_time: Date
      data: Record<string, unknown>
    }>(
      `SELECT id, source, external_id, activity_type, start_time, end_time, data FROM activities
        WHERE deleted_at IS NULL ORDER BY start_time`,
    )
  ).rows

const series = async () =>
  (
    await getTestDbClient().query<{ metric: string; source: string; time: Date; value: number }>(
      `SELECT metric, source, time, value FROM time_series WHERE deleted_at IS NULL ORDER BY metric, time`,
    )
  ).rows.map(
    (row) =>
      `${row.source} ${row.metric} ${new Date(row.time).toISOString().slice(11, 16)} ${Number(row.value)}`,
  )

const tracks = async (activityId: string) =>
  (
    await getTestDbClient().query<{ source: string; point_count: number; full_resolution: boolean }>(
      `SELECT source, point_count, full_resolution FROM activity_tracks WHERE activity_id = $1`,
      [activityId],
    )
  ).rows

const liveLocations = async () =>
  (
    await getTestDbClient().query<{ source: string; time: Date }>(
      `SELECT source, time FROM locations WHERE deleted_at IS NULL ORDER BY time, source`,
    )
  ).rows.map((row) => `${row.source} ${new Date(row.time).toISOString().slice(11, 16)}`)

describe('Apple Health import through the database', () => {
  const user = getTestUser()
  const deps = defaultArchiveImportDeps({})

  const startRun = async () => {
    const run = await startArchiveImport(user, 'apple_health', deps)
    const send = async (path: string, text: string) => {
      const result = unwrap(
        await importArchiveFile(
          user,
          run.id,
          { content_base64: Buffer.from(text).toString('base64'), path },
          deps,
        ),
      )
      return { activity_id: result.activity_id, message: result.message, outcome: result.outcome }
    }
    const check = async (paths: string[]) => unwrap(await checkArchiveImportPaths(user, run.id, paths, deps))
    const complete = async () => unwrap(await completeArchiveImport(user, run.id, deps))
    const items = async () => unwrap(await listArchiveImportItems(user, run.id, { limit: 100 }, deps))
    return { check, complete, items, send }
  }

  beforeAll(async () => {
    await startTestDb()
    await cleanTestDb()
    await insertLocations(user, [
      { lat: 57.7, lon: 11.9, source: 'owntracks', time: new Date('2025-06-01T07:01:30Z') },
      { lat: 57.7, lon: 11.9, source: 'owntracks', time: new Date('2025-06-01T09:00:00Z') },
    ])
  }, CONTAINER_TIMEOUT)

  afterAll(async () => {
    await stopTestDb()
  })

  test('stores the samples, the workout with its route and the night, and a second run finds them all', async () => {
    const first = await startRun()
    expect(await first.check([XML, ROUTE])).toEqual({ needed: [XML, ROUTE] })

    expect(await first.send(PART, EXPORT)).toEqual({
      activity_id: undefined,
      message: [
        '2 heart rate samples imported, 0 already in Aurboda',
        '2 minutes of steps imported, 0 already in Aurboda',
        '1 workouts imported, 0 already in Aurboda',
        '1 sleep periods listed, stored at the end',
      ].join('; '),
      outcome: 'imported',
    })
    const route = await first.send(ROUTE, GPX)
    expect(route).toMatchObject({ message: 'Route of Running imported; 4 locations', outcome: 'imported' })
    expect(await first.complete()).toMatchObject({ counts: { imported: 4, indexed: 0 }, status: 'completed' })

    const stored = await activities()
    expect(stored.map((a) => [a.source, a.activity_type])).toEqual([
      ['apple_health', 'sleep'],
      ['apple_health', 'running'],
    ])
    const [sleep, run] = stored
    expect(sleep).toMatchObject({
      data: { minutes_asleep: 450, minutes_awake: 30, source_name: 'Watch' },
      end_time: new Date('2025-06-01T05:00:00Z'),
      start_time: new Date('2025-05-31T21:00:00Z'),
    })
    expect((sleep.data.stages as unknown[]).length).toBe(3)
    expect(run).toMatchObject({
      data: { average_hr: 146, distance: 2500, max_hr: 160, source_name: 'Watch' },
      id: route.activity_id,
    })
    expect(await tracks(run.id)).toEqual([{ full_resolution: true, point_count: 4, source: 'apple_health' }])
    expect(await series()).toEqual([
      'apple_health heart_rate 07:01 140',
      'apple_health heart_rate 07:05 152',
      'apple_health steps 07:00 150',
      'apple_health steps 07:01 150',
    ])
    expect(await liveLocations()).toEqual([
      'apple_health 07:00',
      'apple_health 07:01',
      'apple_health 07:02',
      'apple_health 07:03',
      'owntracks 09:00',
    ])

    const second = await startRun()
    expect(await second.send(PART, EXPORT)).toMatchObject({
      message: [
        '0 heart rate samples imported, 2 already in Aurboda',
        '0 minutes of steps imported, 2 already in Aurboda',
        '0 workouts imported, 1 already in Aurboda',
        '1 sleep periods listed, stored at the end',
      ].join('; '),
      outcome: 'duplicate',
    })
    expect(await second.send(ROUTE, GPX)).toMatchObject({
      message: 'Route already in Aurboda',
      outcome: 'duplicate',
    })
    expect(await second.complete()).toMatchObject({
      counts: { duplicate: 4, imported: 0, indexed: 0 },
      status: 'completed',
    })
    expect((await second.items()).find((item) => item.key.startsWith('sleep:'))).toMatchObject({
      message: 'Already in Aurboda',
      outcome: 'duplicate',
    })
    expect(await activities()).toHaveLength(2)
  })

  test('stores an export of 2016–2017 once: a Strava ride listed twice, with its duration, and a night of time in bed', async () => {
    const countRows = async () =>
      (
        await getTestDbClient().query<{ activities: number; series: number }>(
          `SELECT (SELECT count(*)::int FROM activities) AS activities,
                  (SELECT count(*)::int FROM time_series) AS series`,
        )
      ).rows[0]
    const old = (rows: Awaited<ReturnType<typeof activities>>) =>
      rows.filter((a) => a.start_time < new Date('2018-01-01T00:00:00Z'))

    const first = await startRun()
    expect(await first.send(PART, OLD_EXPORT)).toMatchObject({
      message: '1 workouts imported, 1 already in Aurboda; 1 in-bed periods listed, stored at the end',
      outcome: 'imported',
    })
    await first.complete()
    expect(
      old(await activities()).map((a) => [
        a.activity_type,
        a.start_time.toISOString(),
        a.end_time.toISOString(),
      ]),
    ).toEqual([
      ['biking', '2016-06-27T04:32:58.000Z', '2016-06-27T05:32:10.000Z'],
      ['sleep', '2017-03-01T22:00:00.000Z', '2017-03-02T06:00:00.000Z'],
    ])
    expect(old(await activities())[1].data).toEqual({ source_name: 'iPhone' })
    expect(
      (await first.items())
        .map((item) => `${item.key.startsWith(XML) ? 'part' : item.key.split(':')[0]} ${item.outcome}`)
        .toSorted(),
    ).toEqual(['in-bed imported', 'part imported', 'workout imported'])
    const rows = await countRows()

    const second = await startRun()
    expect(await second.send(PART, OLD_EXPORT)).toMatchObject({
      message: '0 workouts imported, 2 already in Aurboda; 1 in-bed periods listed, stored at the end',
      outcome: 'duplicate',
    })
    await second.complete()
    expect(await countRows()).toEqual(rows)
    const items = await second.items()
    expect(items.find((item) => item.key.startsWith('workout:'))).toMatchObject({ outcome: 'duplicate' })
    expect(items.find((item) => item.key.startsWith('in-bed:'))).toMatchObject({ outcome: 'duplicate' })
  })

  test('a ride stored with no length gets its end from a new import, and a further one finds it whole', async () => {
    await getTestDbClient().query(`DELETE FROM activities WHERE start_time < '2018-01-01'`)
    const withoutDuration = `<HealthData>\n${stravaRide('')}\n</HealthData>\n`
    await (await startRun()).send(PART, withoutDuration)
    const [stored] = (await activities()).filter((a) => a.activity_type === 'biking')
    expect(stored.end_time).toEqual(new Date(RIDE_START))

    const repair = await startRun()
    expect(await repair.send(PART, OLD_EXPORT)).toMatchObject({
      message:
        '0 workouts imported, 1 updated, 1 already in Aurboda; 1 in-bed periods listed, stored at the end',
      outcome: 'updated',
    })
    expect((await repair.items()).find((item) => item.key.startsWith('workout:'))).toMatchObject({
      activity_id: stored.id,
      message: 'Cycling: duration added from the export',
      outcome: 'updated',
    })
    const rides = (await activities()).filter((a) => a.activity_type === 'biking')
    expect(rides.map((a) => [a.id, a.external_id, a.end_time])).toEqual([
      [stored.id, stored.external_id, new Date(RIDE_END)],
    ])

    const again = await startRun()
    expect(await again.send(PART, OLD_EXPORT)).toMatchObject({
      message: '0 workouts imported, 2 already in Aurboda; 1 in-bed periods listed, stored at the end',
    })
  })

  test('a ride given its length is merged with the same ride of another source', async () => {
    await getTestDbClient().query(`DELETE FROM activities WHERE start_time < '2018-01-01'`)
    await (await startRun()).send(PART, `<HealthData>\n${stravaRide('')}\n</HealthData>\n`)
    await insertActivity(user, {
      activity_type: 'biking',
      end_time: new Date(RIDE_END),
      external_id: 'strava-1',
      source: 'strava',
      start_time: new Date(new Date(RIDE_START).getTime() + 20_000),
      title: 'Morning Ride',
    })
    const superseded = async () =>
      (
        await getTestDbClient().query<{ source: string; superseded: boolean }>(
          `SELECT source, superseded_by IS NOT NULL AS superseded FROM activities
            WHERE activity_type = 'biking' AND deleted_at IS NULL ORDER BY source`,
        )
      ).rows
    expect(await superseded()).toEqual([
      { source: 'apple_health', superseded: false },
      { source: 'strava', superseded: false },
    ])

    expect(
      await (await startRun()).send(PART, `<HealthData>\n${stravaRide()}\n</HealthData>\n`),
    ).toMatchObject({ outcome: 'updated' })
    expect((await superseded()).filter((row) => row.superseded)).toHaveLength(1)
  })

  test('a night stored as time in bed is replaced by its stages from a later import, a split night counted in full', async () => {
    const record = (source: string, from: string, to: string, value: string) =>
      `<Record type="${SLEEP}" sourceName="${source}" startDate="${time(from)}" endDate="${time(to)}" value="${V}${value}"/>`
    const importSleep = async (...records: string[]) => {
      const run = await startRun()
      await run.send(PART, `<HealthData>\n${records.join('\n')}\n</HealthData>\n`)
      await run.complete()
      return (await run.items())
        .filter((item) => !item.key.startsWith(XML))
        .map((item) => `${item.key.split(':')[0]} ${item.outcome}: ${item.message}`)
        .toSorted()
    }
    const rowsOf = async (day: string) =>
      (
        await getTestDbClient().query<{ title: string; deleted: boolean; superseded: boolean }>(
          `SELECT title, deleted_at IS NOT NULL AS deleted, superseded_by IS NOT NULL AS superseded
             FROM activities
            WHERE start_time BETWEEN $1::timestamptz AND $1::timestamptz + interval '1 day' ORDER BY start_time`,
          [`${day}T12:00:00Z`],
        )
      ).rows
    const sessionsOf = (day: string) => {
      const from = new Date(`${day}T12:00:00Z`)
      return getSleepSessions(user, from, new Date(from.getTime() + 86_400_000))
    }
    const countedOn = async (day: string) =>
      toCountedSleeps(await sessionsOf(day), new Set(), 'UTC').map((s) => s.minutes)

    const inBed = record('iPhone', '2018-03-01T22:00:00Z', '2018-03-02T06:00:00Z', 'InBed')
    const asleep = record('Watch', '2018-03-01T22:30:00Z', '2018-03-02T05:30:00Z', 'AsleepCore')
    await importSleep(inBed)
    expect(await countedOn('2018-03-01')).toEqual([480])
    expect(await importSleep(inBed, asleep)).toEqual([
      'in-bed duplicate: Sleep stages of this night imported from Watch',
      'sleep imported: Sleep imported; time in bed of iPhone replaced',
    ])
    const replaced = [
      { deleted: true, superseded: false, title: 'Sleep (time in bed)' },
      { deleted: false, superseded: false, title: 'Sleep' },
    ]
    expect(await rowsOf('2018-03-01')).toEqual(replaced)
    expect(await countedOn('2018-03-01')).toEqual([420])
    expect(await importSleep(inBed)).toEqual([
      'in-bed duplicate: Sleep stages of this night imported from Watch',
    ])
    expect(await rowsOf('2018-03-01')).toEqual(replaced)

    await importSleep(record('iPhone', '2018-03-05T22:00:00Z', '2018-03-06T06:00:00Z', 'InBed'))
    await importSleep(
      record('Watch', '2018-03-05T22:30:00Z', '2018-03-06T02:00:00Z', 'AsleepCore'),
      record('Watch', '2018-03-06T03:30:00Z', '2018-03-06T05:30:00Z', 'AsleepCore'),
    )
    expect((await rowsOf('2018-03-05')).map((row) => row.deleted)).toEqual([true, false, false])
    expect(await countedOn('2018-03-05')).toEqual([210, 120])
  })

  test('time in bed of a night stored with stages by an earlier import is not stored', async () => {
    const record = (source: string, from: string, to: string, value: string) =>
      `<HealthData>\n<Record type="${SLEEP}" sourceName="${source}" startDate="${time(from)}" endDate="${time(to)}" value="${V}${value}"/>\n</HealthData>\n`
    for (const text of [
      record('Watch', '2018-04-01T22:30:00Z', '2018-04-02T05:30:00Z', 'AsleepCore'),
      record('iPhone', '2018-04-01T22:00:00Z', '2018-04-02T06:00:00Z', 'InBed'),
    ]) {
      const run = await startRun()
      await run.send(PART, text)
      await run.complete()
    }
    const { rows } = await getTestDbClient().query<{ title: string; superseded: boolean }>(
      `SELECT title, superseded_by IS NOT NULL AS superseded FROM activities
        WHERE start_time BETWEEN $1 AND $2 AND deleted_at IS NULL`,
      [new Date('2018-04-01T12:00:00Z'), new Date('2018-04-02T12:00:00Z')],
    )
    expect(rows).toEqual([{ superseded: false, title: 'Sleep' }])
  })

  test.each([
    ['iPhone first', '2025-07-01', ['iPhone', 'Watch']],
    ['Watch first', '2025-07-02', ['Watch', 'iPhone']],
  ])(
    'a minute two devices count in different parts keeps the larger count, %s',
    async (_order, day, devices) => {
      const counts: Record<string, string> = { iPhone: '30', Watch: '50' }
      const stepsOf = (device: string) =>
        `<HealthData>\n<Record type="${Q}StepCount" sourceName="${device}" unit="count" startDate="${time(`${day}T10:00:00Z`)}" endDate="${time(`${day}T10:01:00Z`)}" value="${counts[device]}"/>\n</HealthData>\n`
      const run = await startRun()
      for (const [k, device] of devices.entries()) await run.send(`${XML}#0000${k + 1}`, stepsOf(device))

      const stored = await getTestDbClient().query<{ value: number }>(
        `SELECT value FROM time_series WHERE metric = 'steps' AND deleted_at IS NULL AND time = $1`,
        [new Date(`${day}T10:00:00Z`)],
      )
      expect(stored.rows.map((row) => Number(row.value))).toEqual([50])

      const again = await startRun()
      for (const [k, device] of devices.entries()) {
        expect(await again.send(`${XML}#0000${k + 1}`, stepsOf(device))).toMatchObject({
          message: '0 minutes of steps imported, 1 already in Aurboda',
          outcome: 'duplicate',
        })
      }
    },
  )
})
