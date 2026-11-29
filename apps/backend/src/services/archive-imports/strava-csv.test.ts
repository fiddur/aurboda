import { readFileSync } from 'node:fs'
import { join } from 'node:path'
import { describe, expect, test } from 'vitest'

import { mapStravaSportType } from '../../integrations/strava/sport-type-map.ts'
import {
  parseStravaActivitiesCsv,
  parseStravaDate,
  stravaItemKey,
  stravaRowKey,
  stravaSportType,
} from './strava-csv.ts'

const fixtureCsv = () =>
  readFileSync(join(import.meta.dirname, '__fixtures__', 'strava-activities.csv'), 'utf8')

describe('parseStravaActivitiesCsv', () => {
  test('reads the rows of a recent archive and leaves out a row without a valid Activity ID', () => {
    const { rows, warnings } = parseStravaActivitiesCsv(fixtureCsv())

    expect(rows.map((row) => row.activity_id)).toEqual([
      '12345678901',
      '12345678902',
      '12345678903',
      '12345678904',
      '12345678905',
      '12345678906',
    ])
    expect(warnings).toEqual(['1 row(s) of activities.csv have no valid Activity ID and were left out'])
  })

  test('reads the SI block of a GPX-backed run', () => {
    const [run] = parseStravaActivitiesCsv(fixtureCsv()).rows

    expect(run).toEqual({
      activity_date: 'May 12, 2025, 8:54:00 AM',
      activity_id: '12345678901',
      average_cadence: 84,
      average_heart_rate: 148,
      average_speed: 3,
      calories: 310,
      commute: false,
      distance: 4210.5,
      elapsed_time: 1430,
      elevation_gain: 35.2,
      file: 'activities/14000000001.gpx',
      max_heart_rate: 171,
      max_speed: 4.8,
      moving_time: 1400,
      name: 'Lunch Run',
      relative_effort: 35,
      start_time: '2025-05-12T08:54:00.000Z',
      type: 'Run',
    })
  })

  test('reads Commute from its numeric last occurrence, else its first; empty numbers stay out', () => {
    const [, ride, gym] = parseStravaActivitiesCsv(fixtureCsv()).rows

    expect(ride).toMatchObject({
      average_watts: 180.5,
      commute: true,
      file: 'activities/14000000002.fit.gz',
      start_time: '2024-04-02T16:00:00.000Z',
    })
    expect(ride).not.toHaveProperty('calories')
    expect(gym).toMatchObject({ commute: false, elapsed_time: 3867, type: 'Weight Training' })
    expect(gym).not.toHaveProperty('file')
  })

  test('keeps quoted fields with commas, quotes and line breaks in one row', () => {
    const rows = parseStravaActivitiesCsv(fixtureCsv()).rows

    expect(rows[3]).toMatchObject({
      activity_id: '12345678904',
      file: 'activities/14000000004.bin.gz',
      name: 'Testing, "quoted"',
      type: 'Virtual Run',
    })
    expect(rows[4]).toMatchObject({ activity_id: '12345678905', name: 'Yoga' })
  })

  test('keeps an unreadable date as written, without a start time', () => {
    const yoga = parseStravaActivitiesCsv(fixtureCsv()).rows[4]

    expect(yoga.activity_date).toBe('16 okt. 2023 09:57:56')
    expect(yoga.start_time).toBeUndefined()
  })

  test('reads the last of a repeated column, and the first (kilometres for Distance) when the last is empty', () => {
    const csv = [
      'Activity ID,Elapsed Time,Distance,Max Heart Rate,Elapsed Time,Distance,Max Heart Rate',
      '1,100,2.5,150,101.0,2500.4,151.0',
      '2,200,1.26,160,,,',
    ].join('\n')

    const { rows, warnings } = parseStravaActivitiesCsv(csv)

    expect(rows[0]).toMatchObject({ distance: 2500.4, elapsed_time: 101, max_heart_rate: 151 })
    expect(rows[1]).toMatchObject({ distance: 1260, elapsed_time: 200, max_heart_rate: 160 })
    expect(warnings).toContain(
      'activities.csv has no Filename column; every activity is imported from the list alone',
    )
  })

  test('reads a single Distance column as kilometres, with a warning', () => {
    const { rows, warnings } = parseStravaActivitiesCsv(
      'Activity ID,Distance,Filename\n1,"5,25",activities/1.gpx\n',
    )

    expect(rows[0]).toMatchObject({ distance: 5250, file: 'activities/1.gpx' })
    expect(warnings).toEqual(['activities.csv has one Distance column; read as kilometres'])
  })

  test('ignores a byte order mark and blank lines', () => {
    const { rows, warnings } = parseStravaActivitiesCsv(
      '\uFEFFActivity ID,Filename\n1,\n\n2,activities/2.tcx.gz\n',
    )

    expect(rows).toEqual([{ activity_id: '1' }, { activity_id: '2', file: 'activities/2.tcx.gz' }])
    expect(warnings).toEqual([])
  })

  test('refuses a file without an Activity ID column', () => {
    expect(() => parseStravaActivitiesCsv('Name,Filename\nRun,activities/1.gpx\n')).toThrow(
      'activities.csv has no Activity ID column',
    )
  })
})

describe('parseStravaDate', () => {
  test.each([
    ['Mar 4, 2019, 7:12:34 AM', '2019-03-04T07:12:34.000Z'],
    ['Mar 4, 2019 7:12:34 AM', '2019-03-04T07:12:34.000Z'],
    ['Nov 29, 2026, 1:37:25 PM', '2026-11-29T13:37:25.000Z'],
    ['Nov 29, 2026, 1:37:25\u202fPM', '2026-11-29T13:37:25.000Z'],
    ['Jan 1, 2020, 12:05:00 AM', '2020-01-01T00:05:00.000Z'],
    ['Jan 1, 2020, 12:05:00 PM', '2020-01-01T12:05:00.000Z'],
    ['2019-03-04 07:12:34', '2019-03-04T07:12:34.000Z'],
    ['2019-03-04T07:12:34+01:00', '2019-03-04T06:12:34.000Z'],
  ])('%s is %s (UTC)', (raw, iso) => {
    expect(parseStravaDate(raw)?.toISOString()).toBe(iso)
  })

  test.each(['16 okt. 2023 09:57:56', 'Feb 30, 2019, 1:00:00 AM', 'Mar 4, 2019, 13:12:34 PM', ''])(
    '%s is not read',
    (raw) => {
      expect(parseStravaDate(raw)).toBeUndefined()
    },
  )
})

describe('stravaSportType', () => {
  test.each([
    ['Run', 'Run'],
    ['Virtual Ride', 'VirtualRide'],
    ['E-Bike Ride', 'EBikeRide'],
    ['Stand Up Paddling', 'StandUpPaddling'],
    ['Weight Training', 'WeightTraining'],
    ['HIIT', 'HighIntensityIntervalTraining'],
    ['Canoe', 'Canoeing'],
    ['Kayak', 'Kayaking'],
    ['', 'Workout'],
  ])('%s is %s', (display, sportType) => {
    expect(stravaSportType(display)).toBe(sportType)
  })

  test('maps to the activity types the API sync uses', () => {
    expect(mapStravaSportType(stravaSportType('Weight Training'))).toBe('strength_training')
    expect(mapStravaSportType(stravaSportType('Virtual Run'))).toBe('running_treadmill')
    expect(mapStravaSportType(stravaSportType('Nordic Ski'))).toBe('skiing_cross_country')
  })
})

describe('stravaItemKey', () => {
  test.each([
    ['activities/3517781504.fit.gz', 'activities/3517781504.fit.gz'],
    ['export_1/activities/9.GPX', 'activities/9.gpx'],
    ['export_1/Activities/9.gpx', 'activities/9.gpx'],
    ['routes/1.gpx', 'routes/1.gpx'],
  ])('%s is %s', (path, key) => {
    expect(stravaItemKey(path)).toBe(key)
  })

  test('a row without a file is keyed by its activity id', () => {
    expect(stravaRowKey({ activity_id: '7' })).toBe('row:7')
    expect(stravaRowKey({ activity_id: '7', file: 'activities/1.gpx' })).toBe('activities/1.gpx')
  })
})
