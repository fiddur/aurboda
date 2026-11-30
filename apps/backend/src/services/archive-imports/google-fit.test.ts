import { describe, expect, test } from 'vitest'

import { fitActivityType, fitSleepStages, parseFitDataFile, parseFitSession } from './google-fit.ts'

describe('parseFitSession', () => {
  test('reads the activity, its times, name, app and aggregates', () => {
    expect(
      parseFitSession({
        aggregate: [
          { floatValue: 350.8, metricName: 'com.google.calories.expended' },
          { floatValue: 2871.5, metricName: 'com.google.distance.delta' },
          { intValue: 3012, metricName: 'com.google.step_count.delta' },
          { intValue: 20, metricName: 'com.google.active_minutes' },
        ],
        application: { packageName: 'com.strava' },
        description: 'Easy',
        duration: '1247s',
        endTime: '2018-01-17T08:09:20Z',
        fitnessActivity: 'running',
        modifiedTime: '2018-01-17T09:00:00Z',
        name: 'Morning Run',
        segment: [
          { endTime: '2018-01-17T08:09:20Z', fitnessActivity: 'running', startTime: '2018-01-17T07:48:33Z' },
        ],
        startTime: '2018-01-17T07:48:33Z',
      }),
    ).toEqual({
      activity: 'running',
      calories: 350.8,
      description: 'Easy',
      distance: 2871.5,
      end: new Date('2018-01-17T08:09:20Z'),
      name: 'Morning Run',
      origin_app: 'com.strava',
      segments: [
        {
          activity: 'running',
          end: new Date('2018-01-17T08:09:20Z'),
          start: new Date('2018-01-17T07:48:33Z'),
        },
      ],
      start: new Date('2018-01-17T07:48:33Z'),
      steps: 3012,
    })
  })

  test('is null without an activity or readable times', () => {
    expect(parseFitSession({ endTime: '2018-01-17T08:09:20Z', startTime: '2018-01-17T07:48:33Z' })).toBeNull()
    expect(
      parseFitSession({ endTime: 'x', fitnessActivity: 'running', startTime: '2018-01-17T07:48:33Z' }),
    ).toBeNull()
    expect(parseFitSession([])).toBeNull()
  })

  test('maps activities to types, anything else to other_workout', () => {
    expect(
      [
        'walking',
        'running.treadmill',
        'walking.treadmill',
        'swimming.pool',
        'swimming',
        'meditation',
        'guided_breathing',
        'sleep',
        'weightlifting',
        'other',
        'curling',
      ].map(fitActivityType),
    ).toEqual([
      'walking',
      'running_treadmill',
      'walking',
      'swimming_pool',
      'swimming_pool',
      'meditation',
      'meditation',
      'sleep',
      'weightlifting',
      'other_workout',
      'other_workout',
    ])
  })

  test('turns sleep segments into Health Connect stages, by start', () => {
    const at = (iso: string) => new Date(`2020-01-01T${iso}Z`)
    expect(
      fitSleepStages([
        { activity: 'sleep.awake', end: at('23:10:00'), start: at('23:00:00') },
        { activity: 'sleep', end: at('23:00:00'), start: at('22:00:00') },
        { activity: 'sleep.deep', end: at('23:20:00'), start: at('23:10:00') },
        { activity: 'running', end: at('23:30:00'), start: at('23:20:00') },
      ]),
    ).toEqual([
      { endTime: '2020-01-01T23:00:00.000Z', stage: 2, startTime: '2020-01-01T22:00:00.000Z' },
      { endTime: '2020-01-01T23:10:00.000Z', stage: 1, startTime: '2020-01-01T23:00:00.000Z' },
      { endTime: '2020-01-01T23:20:00.000Z', stage: 5, startTime: '2020-01-01T23:10:00.000Z' },
    ])
  })
})

describe('parseFitDataFile', () => {
  test('reads each point: its type, its start in nanoseconds as a time, and its values', () => {
    const file = JSON.parse(`{
      "Data Source": "raw:com.google.heart_rate.bpm:fi.polar.polarflow:",
      "Data Points": [
        { "fitValue": [{ "value": { "fpVal": 135 } }], "originDataSourceId": "", "startTimeNanos": 1712328581000000000,
          "endTimeNanos": 1712328581000000000, "dataTypeName": "com.google.heart_rate.bpm", "modifiedTimeMillis": 1712328600000,
          "rawTimestampNanos": 0 },
        { "fitValue": [{ "value": { "intVal": 120 } }], "startTimeNanos": "1712328582123456789" },
        { "fitValue": [{ "value": {} }], "startTimeNanos": 1712328583000000000, "dataTypeName": "com.google.heart_rate.bpm" },
        { "fitValue": [{ "value": { "fpVal": 1 } }] }
      ]
    }`)
    expect(parseFitDataFile(file)).toEqual({
      data_source: 'raw:com.google.heart_rate.bpm:fi.polar.polarflow:',
      points: [
        { time: new Date(1712328581000), type: 'com.google.heart_rate.bpm', values: [135] },
        { time: new Date(1712328582123), type: 'com.google.heart_rate.bpm', values: [120] },
        { time: new Date(1712328583000), type: 'com.google.heart_rate.bpm', values: [Number.NaN] },
      ],
    })
  })

  test('reads a location as latitude, longitude, accuracy and altitude', () => {
    expect(
      parseFitDataFile({
        'Data Points': [
          {
            dataTypeName: 'com.google.location.sample',
            fitValue: [
              { value: { fpVal: 59.33 } },
              { value: { fpVal: 18.06 } },
              { value: { fpVal: 5 } },
              { value: { fpVal: 21.5 } },
            ],
            startTimeNanos: 1712328581000000000,
          },
        ],
        'Data Source': 'raw:com.google.location.sample:com.strava:',
      })?.points,
    ).toEqual([
      { time: new Date(1712328581000), type: 'com.google.location.sample', values: [59.33, 18.06, 5, 21.5] },
    ])
  })

  test('is null for anything but a data file', () => {
    expect(parseFitDataFile({ fitnessActivity: 'running' })).toBeNull()
    expect(parseFitDataFile([])).toBeNull()
  })
})
