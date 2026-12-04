import { describe, expect, test } from 'vitest'

import type { TimeSeriesPoint } from '../../db/index.ts'

import {
  parseWithingsDailyTotals,
  parseWithingsMeasurements,
  parseWithingsSleep,
  readWithingsCsv,
  withingsDate,
  withingsFileKind,
  withingsNumber,
  withingsTime,
} from './withings-export.ts'

const STOCKHOLM = 'Europe/Stockholm'

const csv = (...lines: string[]) => readWithingsCsv(`${lines.join('\n')}\n`)

const show = (points: TimeSeriesPoint[] | undefined) =>
  (points ?? []).map((p) => `${p.source} ${p.metric} ${p.time.toISOString().slice(0, 19)} ${p.value}`)

describe('withingsFileKind', () => {
  test('tells the files by name, wherever they are in the archive', () => {
    expect(withingsFileKind('weight.csv')).toBe('weight')
    expect(withingsFileKind('data_FRE_123/Weight.CSV')).toBe('weight')
    expect(withingsFileKind('bp.csv')).toBe('blood_pressure')
    expect(withingsFileKind('body_temperature.csv')).toBe('temperature')
    expect(withingsFileKind('temperature.csv')).toBe('temperature')
    expect(withingsFileKind('spo2.csv')).toBe('spo2')
    expect(withingsFileKind('raw_tracker_spo2-auto.csv')).toBe('spo2')
    expect(withingsFileKind('sleep.csv')).toBe('sleep')
    expect(withingsFileKind('aggregates_steps.csv')).toBe('steps')
    expect(withingsFileKind('aggregates_distance.csv')).toBe('distance')
    expect(withingsFileKind('raw_hr_hr.csv')).toBe('heart_rate')
    expect(withingsFileKind('raw_bed_hr.csv')).toBe('heart_rate')
    expect(withingsFileKind('activities.csv')).toBeNull()
    expect(withingsFileKind('raw_tracker_steps.csv')).toBeNull()
    expect(withingsFileKind('aggregates_calories_earned.csv')).toBeNull()
  })
})

describe('readWithingsCsv', () => {
  test('reads commas, semicolons and tabs, quoted fields, a byte order mark and blank lines', () => {
    expect(
      readWithingsCsv('﻿Date,"Weight (kg)",Comments\r\n"2023-01-05 07:45:12",80.5,"a, b"\r\n\r\n'),
    ).toEqual({
      header: ['Date', 'Weight (kg)', 'Comments'],
      rows: [['2023-01-05 07:45:12', '80.5', 'a, b']],
    })
    expect(readWithingsCsv('Date;Weight (kg)\n2023-01-05 07:45:12;80,5\n')).toEqual({
      header: ['Date', 'Weight (kg)'],
      rows: [['2023-01-05 07:45:12', '80,5']],
    })
    expect(readWithingsCsv('Date\tWeight (kg)\n2023-01-05 07:45:12\t80.5\n').rows).toEqual([
      ['2023-01-05 07:45:12', '80.5'],
    ])
    expect(readWithingsCsv('')).toEqual({ header: [], rows: [] })
  })
})

describe('withingsNumber, withingsTime and withingsDate', () => {
  test('read numbers with a decimal point or comma', () => {
    expect(withingsNumber('80.5')).toBe(80.5)
    expect(withingsNumber('80,5')).toBe(80.5)
    expect(withingsNumber(' 72 ')).toBe(72)
    expect(withingsNumber('')).toBeUndefined()
    expect(withingsNumber('n/a')).toBeUndefined()
  })

  test('read a time without an offset as the wall time in the timezone, and keep an offset', () => {
    expect(withingsTime('2023-01-05 07:45:12', STOCKHOLM)?.toISOString()).toBe('2023-01-05T06:45:12.000Z')
    expect(withingsTime('2023-07-05 07:45', STOCKHOLM)?.toISOString()).toBe('2023-07-05T05:45:00.000Z')
    expect(withingsTime('2023-01-05T07:45:12', 'UTC')?.toISOString()).toBe('2023-01-05T07:45:12.000Z')
    expect(withingsTime('2023-01-05T07:45:12+02:00', STOCKHOLM)?.toISOString()).toBe(
      '2023-01-05T05:45:12.000Z',
    )
    expect(withingsTime('2023-01-05T07:45:12Z', STOCKHOLM)?.toISOString()).toBe('2023-01-05T07:45:12.000Z')
    expect(withingsTime('1672904712', STOCKHOLM)?.toISOString()).toBe('2023-01-05T07:45:12.000Z')
    expect(withingsTime('2023-02-30 07:45:12', STOCKHOLM)).toBeUndefined()
    expect(withingsTime('05/01/2023 07:45', STOCKHOLM)).toBeUndefined()
    expect(withingsTime('', STOCKHOLM)).toBeUndefined()
  })

  test('read the calendar date a cell starts with', () => {
    expect(withingsDate('2023-01-05')).toBe('2023-01-05')
    expect(withingsDate('2023-01-05 00:00:00')).toBe('2023-01-05')
    expect(withingsDate('2023-02-30')).toBeUndefined()
    expect(withingsDate('Jan 5')).toBeUndefined()
  })
})

describe('weight.csv', () => {
  test('reads weight, body fat from the fat mass, bone mass and water in kg; muscle mass is not stored', () => {
    const parsed = parseWithingsMeasurements(
      'weight',
      csv(
        'Date,"Weight (kg)","Fat mass (kg)","Bone mass (kg)","Muscle mass (kg)","Hydration (kg)",Comments',
        '"2023-01-05 07:45:12",80.5,16.1,3.2,60.1,45.3,',
        '"2023-01-06 07:40:00",80.1,,,,,"after a run, tired"',
        'not a date,79,,,,,',
        '"2023-01-07 07:40:00",0,,,,,',
      ),
      STOCKHOLM,
    )

    expect(show(parsed?.points)).toEqual([
      'withings weight 2023-01-05T06:45:12 80.5',
      'withings body_fat 2023-01-05T06:45:12 20',
      'withings bone_mass 2023-01-05T06:45:12 3.2',
      'withings body_water_mass 2023-01-05T06:45:12 45.3',
      'withings weight 2023-01-06T06:40:00 80.1',
    ])
    expect(parsed).toMatchObject({ unread: [], unreadable: 1 })
  })

  test('converts pounds to kilograms', () => {
    const parsed = parseWithingsMeasurements(
      'weight',
      csv('Date,Weight (lb),Fat mass (lb),Bone mass (lbs)', '2023-01-05 07:45:12,165.3,33,7'),
      'UTC',
    )

    expect(show(parsed?.points)).toEqual([
      'withings weight 2023-01-05T07:45:12 74.979',
      'withings body_fat 2023-01-05T07:45:12 19.96',
      'withings bone_mass 2023-01-05T07:45:12 3.175',
    ])
  })

  test('reads a semicolon-separated file with decimal commas and a byte order mark, and a fat ratio', () => {
    const parsed = parseWithingsMeasurements(
      'weight',
      readWithingsCsv('﻿Date;Weight (kg);Fat ratio (%)\r\n2023-01-05 07:45:12;80,5;19,8\r\n'),
      'UTC',
    )

    expect(show(parsed?.points)).toEqual([
      'withings weight 2023-01-05T07:45:12 80.5',
      'withings body_fat 2023-01-05T07:45:12 19.8',
    ])
  })

  test('notes a column of an unknown unit, and is null without a date or anything it reads', () => {
    expect(
      parseWithingsMeasurements('weight', csv('Date,Weight (st)', '2023-01-05 07:45:12,12.5'), 'UTC'),
    ).toEqual({ points: [], unread: ['Weight (st)'], unreadable: 0 })
    expect(parseWithingsMeasurements('weight', csv('Weight (kg)', '80'), 'UTC')).toBeNull()
    expect(parseWithingsMeasurements('weight', csv('Date,Height (m)', '2023-01-05,1.8'), 'UTC')).toBeNull()
  })
})

describe('bp.csv, temperature and SpO2', () => {
  test('reads systolic and diastolic pressure and the heart rate of each reading', () => {
    const parsed = parseWithingsMeasurements(
      'blood_pressure',
      csv(
        'Date,Heart rate,Systolic,Diastolic,Comments',
        '"2023-01-05 08:00:00",64,121,79,',
        '2023-01-06 08:00:00,,118,,',
      ),
      'UTC',
    )

    expect(show(parsed?.points)).toEqual([
      'withings blood_pressure_systolic 2023-01-05T08:00:00 121',
      'withings blood_pressure_diastolic 2023-01-05T08:00:00 79',
      'withings heart_rate 2023-01-05T08:00:00 64',
      'withings blood_pressure_systolic 2023-01-06T08:00:00 118',
    ])
  })

  test('reads a temperature in Celsius, or in Fahrenheit converted', () => {
    expect(
      show(
        parseWithingsMeasurements(
          'temperature',
          csv('Date,Temperature (°C)', '2023-01-05 08:00:00,36.9'),
          'UTC',
        )?.points,
      ),
    ).toEqual(['withings body_temperature 2023-01-05T08:00:00 36.9'])
    expect(
      show(
        parseWithingsMeasurements(
          'temperature',
          csv('Date,Temperature (°F)', '2023-01-05 08:00:00,98.6'),
          'UTC',
        )?.points,
      ),
    ).toEqual(['withings body_temperature 2023-01-05T08:00:00 37'])
  })

  test('reads a date and one value column whatever it is called', () => {
    const parsed = parseWithingsMeasurements(
      'spo2',
      csv('date,SpO2 level (%),comments', '2023-01-05 03:00:00,96,', '2023-01-05 03:10:00,101,'),
      'UTC',
    )

    expect(show(parsed?.points)).toEqual(['withings spo2 2023-01-05T03:00:00 96'])
  })

  test('reads a raw series: lists of durations and values from each start', () => {
    const parsed = parseWithingsMeasurements(
      'heart_rate',
      csv(
        'start,duration,value',
        '2023-01-05T03:00:00+01:00,"[60,60,60]","[52,0,54]"',
        '2023-01-05T04:00:00+01:00,[600],"[50,51]"',
        '2023-01-05T05:00:00+01:00,,[49]',
        '2023-01-05T06:00:00+01:00,,"[48,47]"',
        'never,[60],[40]',
      ),
      STOCKHOLM,
    )

    expect(show(parsed?.points)).toEqual([
      'withings heart_rate 2023-01-05T02:00:00 52',
      'withings heart_rate 2023-01-05T02:02:00 54',
      'withings heart_rate 2023-01-05T03:00:00 50',
      'withings heart_rate 2023-01-05T03:10:00 51',
      'withings heart_rate 2023-01-05T04:00:00 49',
    ])
    expect(parsed?.unreadable).toBe(2)
  })

  test('reads a raw SpO2 series, leaving out values over 100', () => {
    const parsed = parseWithingsMeasurements(
      'spo2',
      csv('start,duration,value', '2023-01-05T03:00:00Z,[60],"[95,120]"'),
      'UTC',
    )

    expect(show(parsed?.points)).toEqual(['withings spo2 2023-01-05T03:00:00 95'])
  })
})

describe('sleep.csv', () => {
  const HEADER =
    'from,to,light (s),deep (s),rem (s),awake (s),wake up,Duration to sleep (s),Duration to wake up (s),Snoring (s),Snoring episodes,Average heart rate,Heart rate (min),Heart rate (max)'

  test('reads each night with its stage durations and heart rates', () => {
    const parsed = parseWithingsSleep(
      csv(
        HEADER,
        '2023-01-04T23:10:00+01:00,2023-01-05T07:00:00+01:00,14400,5400,4800,3600,2,600,300,120,3,56,48,72',
        '2023-01-06 23:00:00,2023-01-07 06:00:00,,,,,,,,,,,,',
        '2023-01-08 23:00:00,2023-01-08 22:00:00,1,1,1,1,1,1,1,1,1,1,1,1',
        ',,1,1,1,1,1,1,1,1,1,1,1,1',
      ),
      STOCKHOLM,
    )

    expect(parsed).toEqual({
      left_out: 2,
      nights: [
        {
          data: {
            average_hr: 56,
            awake_seconds: 3600,
            deep_sleep_seconds: 5400,
            light_sleep_seconds: 14400,
            max_hr: 72,
            min_hr: 48,
            rem_sleep_seconds: 4800,
            sleep_latency_seconds: 600,
            snoring_episodes: 3,
            snoring_seconds: 120,
            total_sleep_duration: 24_600,
            wake_up_count: 2,
            wake_up_latency_seconds: 300,
          },
          end: new Date('2023-01-05T06:00:00Z'),
          start: new Date('2023-01-04T22:10:00Z'),
        },
        { data: {}, end: new Date('2023-01-07T05:00:00Z'), start: new Date('2023-01-06T22:00:00Z') },
      ],
      unread: [],
    })
  })

  test('reads stage durations in minutes, and is null without a from and to', () => {
    const parsed = parseWithingsSleep(
      csv('from,to,deep (min),light (min)', '2023-01-04T23:00:00Z,2023-01-05T07:00:00Z,90,240'),
      'UTC',
    )
    expect(parsed?.nights[0].data).toEqual({
      deep_sleep_seconds: 5400,
      light_sleep_seconds: 14_400,
      total_sleep_duration: 19_800,
    })
    expect(parseWithingsSleep(csv('date,deep (s)', '2023-01-05,10'), 'UTC')).toBeNull()
  })
})

describe('aggregates_steps.csv and aggregates_distance.csv', () => {
  test('put each day total at local midnight of its date, leaving out days of 0', () => {
    const parsed = parseWithingsDailyTotals(
      csv('date,value', '2023-01-05,8412', '2023-01-06,0', 'yesterday,10', '2023-01-07,9001'),
      'steps',
      STOCKHOLM,
    )

    expect(parsed).toMatchObject({ days: ['2023-01-05', '2023-01-07'], undated: 1, unread: [] })
    expect(show(parsed?.points)).toEqual([
      'withings steps 2023-01-04T23:00:00 8412',
      'withings steps 2023-01-06T23:00:00 9001',
    ])
  })

  test('read distance in metres, or kilometres converted', () => {
    expect(
      show(parseWithingsDailyTotals(csv('date,value', '2023-01-05,6012.5'), 'distance', 'UTC')?.points),
    ).toEqual(['withings distance 2023-01-05T00:00:00 6012.5'])
    expect(
      show(
        parseWithingsDailyTotals(csv('date,distance (km)', '2023-01-05,6.0125'), 'distance', 'UTC')?.points,
      ),
    ).toEqual(['withings distance 2023-01-05T00:00:00 6012.5'])
    expect(parseWithingsDailyTotals(csv('day,calories', '2023-01-05,6'), 'steps', 'UTC')).toBeNull()
  })
})
