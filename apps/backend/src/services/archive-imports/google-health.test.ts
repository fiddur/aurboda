import { describe, expect, test } from 'vitest'

import {
  healthExerciseData,
  healthExerciseType,
  healthFileKind,
  healthIndexKind,
  healthSleepStages,
  parseHealthGpsCsv,
  parseHealthIndexCsv,
  parseHealthMetricCsv,
  readHealthCsv,
} from './google-health.ts'

const ACTIVITY = 'Takeout/Google Health/Physical Activity_GoogleData'
const FITNESS = 'Takeout/Google Health/Health Fitness Data_GoogleData'

const csv = (...lines: string[]) => readHealthCsv(`﻿${lines.join('\r\n')}\r\n`)

describe('Google Health file kinds', () => {
  test('tell the activity files by folder and name', () => {
    expect(healthFileKind(`${ACTIVITY}/Heart Rate/heart_rate_2024-01-01.csv`)).toBe('heart_rate')
    expect(healthFileKind(`${ACTIVITY}/Heart Rate Variability/heart_rate_variability_2024-01-01.csv`)).toBe(
      'hrv',
    )
    expect(healthFileKind(`${ACTIVITY}/Steps/steps_2024-01-01.csv`)).toBe('steps')
    expect(healthFileKind(`${ACTIVITY}/Distance/distance_2024-01-01.csv`)).toBe('distance')
    expect(healthFileKind(`${ACTIVITY}/Floors/floors_2024-01-01.csv`)).toBe('floors')
    expect(healthFileKind(`${ACTIVITY}/Gps Location/gps_location_2024-01-01.csv`)).toBe('gps')
    expect(healthFileKind(`${ACTIVITY}/Daily Resting Heart Rate/daily_resting_heart_rate.csv`)).toBe(
      'resting_heart_rate',
    )
    expect(healthFileKind(`${ACTIVITY}/Daily Respiratory Rate/daily_respiratory_rate.csv`)).toBe(
      'respiratory_rate',
    )
    expect(healthFileKind(`${ACTIVITY}/Weight/weight.csv`)).toBe('weight')
    expect(healthFileKind(`${ACTIVITY}/Calories/calories_2024-01-01.csv`)).toBeNull()
    expect(healthFileKind(`${ACTIVITY}/Heart Rate/README.txt`)).toBeNull()
  })

  test('tell the index files by name', () => {
    expect(healthIndexKind(`${FITNESS}/UserSleeps_2024-01-01.csv`)).toBe('sleeps')
    expect(healthIndexKind(`${FITNESS}/UserSleepStages_2024-01-01.csv`)).toBe('stages')
    expect(healthIndexKind(`${FITNESS}/UserSleepScores_2024-01-01.csv`)).toBe('scores')
    expect(healthIndexKind(`${FITNESS}/UserExercises_2024-01-01.csv`)).toBe('exercises')
    expect(healthIndexKind(`${FITNESS}/README.txt`)).toBeNull()
  })
})

describe('parseHealthMetricCsv', () => {
  test('reads heart rate by column name, leaving out empty, unreadable and zero rows', () => {
    const file = csv(
      'timestamp,beats per minute,data source',
      '2015-09-09T00:00:03Z,72,Surge',
      '2015-09-09T00:00:08Z,,Surge',
      'not a time,70,Surge',
      '2015-09-09T00:00:13Z,abc,Surge',
      '2015-09-09T00:00:18Z,0,Surge',
      '',
      '2015-09-09T00:00:23Z,74.5,Charge 2',
    )
    expect(parseHealthMetricCsv('heart_rate', file)).toEqual([
      { metric: 'heart_rate', source: 'google_health', time: new Date('2015-09-09T00:00:03Z'), value: 72 },
      { metric: 'heart_rate', source: 'google_health', time: new Date('2015-09-09T00:00:23Z'), value: 74.5 },
    ])
  })

  test('reads steps, distance and floors as their metrics', () => {
    expect(
      parseHealthMetricCsv(
        'steps',
        csv('timestamp,steps,data source', '2020-01-01T10:00:00Z,85,MobileTrack'),
      ),
    ).toEqual([
      { metric: 'steps', source: 'google_health', time: new Date('2020-01-01T10:00:00Z'), value: 85 },
    ])
    expect(
      parseHealthMetricCsv(
        'distance',
        csv('timestamp,distance,data source', '2020-01-01T10:00:00Z,61.2,Charge 2'),
      ),
    ).toMatchObject([{ metric: 'distance', value: 61.2 }])
    expect(
      parseHealthMetricCsv('floors', csv('timestamp,floors,data source', '2020-01-01T10:00:00Z,1,Charge 2')),
    ).toMatchObject([{ metric: 'floors_climbed', value: 1 }])
  })

  test('stores the daily resting heart rate and respiratory rate at noon UTC, leaving out zeros', () => {
    expect(
      parseHealthMetricCsv(
        'resting_heart_rate',
        csv('timestamp,beats per minute,data source', '2020-01-01T00:00:00Z,52,Charge 2'),
      ),
    ).toEqual([
      {
        metric: 'resting_heart_rate',
        source: 'google_health',
        time: new Date('2020-01-01T12:00:00Z'),
        value: 52,
      },
    ])
    expect(
      parseHealthMetricCsv(
        'respiratory_rate',
        csv(
          'timestamp,breaths per minute,data source',
          '2020-01-01T00:00:00Z,14.6,Charge 2',
          '2020-01-02T00:00:00Z,0,Charge 2',
        ),
      ),
    ).toEqual([
      {
        metric: 'respiratory_rate',
        source: 'google_health',
        time: new Date('2020-01-01T12:00:00Z'),
        value: 14.6,
      },
    ])
  })

  test('reads HRV from the RMSSD column, leaving out zeros, and weight in kilograms', () => {
    expect(
      parseHealthMetricCsv(
        'hrv',
        csv(
          'timestamp,root mean square of successive differences milliseconds,standard deviation milliseconds,data source',
          '2020-01-01T03:00:00Z,41.2,50.1,Charge 2',
          '2020-01-01T03:05:00Z,0,0,Charge 2',
        ),
      ),
    ).toEqual([
      { metric: 'hrv_rmssd', source: 'google_health', time: new Date('2020-01-01T03:00:00Z'), value: 41.2 },
    ])
    expect(
      parseHealthMetricCsv(
        'weight',
        csv('timestamp,weight grams,data source', '2020-01-01T07:00:00Z,81500,Aria'),
      ),
    ).toEqual([
      { metric: 'weight', source: 'google_health', time: new Date('2020-01-01T07:00:00Z'), value: 81.5 },
    ])
  })

  test('finds nothing when the column is not there', () => {
    expect(parseHealthMetricCsv('steps', csv('time,count', '2020-01-01T10:00:00Z,85'))).toEqual([])
  })
})

describe('parseHealthGpsCsv', () => {
  test('reads latitude, longitude and altitude, leaving out rows without a position', () => {
    expect(
      parseHealthGpsCsv(
        csv(
          'timestamp,latitude,longitude,altitude,data source',
          '2020-06-01T06:00:00Z,59.33,18.06,21.5,Google Health App',
          '2020-06-01T06:00:01Z,59.331,18.061,,Google Health App',
          '2020-06-01T06:00:02Z,,18.061,10,Google Health App',
          '2020-06-01T06:00:03Z,0,0,0,Google Health App',
        ),
      ),
    ).toEqual([
      {
        altitude: 21.5,
        lat: 59.33,
        lon: 18.06,
        source: 'google_health',
        time: new Date('2020-06-01T06:00:00Z'),
      },
      {
        altitude: undefined,
        lat: 59.331,
        lon: 18.061,
        source: 'google_health',
        time: new Date('2020-06-01T06:00:01Z'),
      },
    ])
  })
})

describe('parseHealthIndexCsv', () => {
  test('keys a sleep by its id, with its times, minutes, type and data source', () => {
    const file = csv(
      'sleep_id,sleep_type,minutes_in_sleep_period,minutes_after_wake_up,minutes_to_fall_asleep,minutes_asleep,minutes_awake,minutes_longest_awakening,minutes_to_persistent_sleep,start_utc_offset,sleep_start,end_utc_offset,sleep_end,data_source,algorithm_version,sleep_created,sleep_last_updated',
      '123,STAGES,480,0,0,430,50,12,5,+01:00,2024-01-01T22:30:00Z,+01:00,2024-01-02T06:30:00Z,DERIVED,2,2024-01-02T06:40:00Z,2024-01-02T06:40:00Z',
      '124,CLASSIC,,,,,,,,+01:00,,+01:00,2024-01-03T06:30:00Z,MANUAL,,,',
    )
    expect(parseHealthIndexCsv('sleeps', file)).toEqual([
      {
        data: {
          sleep: {
            data_source: 'DERIVED',
            end: '2024-01-02T06:30:00.000Z',
            minutes_asleep: 430,
            minutes_awake: 50,
            sleep_id: '123',
            sleep_type: 'STAGES',
            start: '2024-01-01T22:30:00.000Z',
          },
        },
        key: 'sleep:123',
      },
    ])
  })

  test('collects the stages of each sleep from its rows', () => {
    const file = csv(
      'sleep_id,sleep_stage_id,sleep_stage_type,start_utc_offset,sleep_stage_start,end_utc_offset,sleep_stage_end,data_source,algorithm_version,sleep_stage_created,sleep_stage_last_updated',
      '123,1,LIGHT,+01:00,2024-01-01T22:30:00Z,+01:00,2024-01-01T23:00:00Z,DERIVED,2,,',
      '124,1,ASLEEP,+01:00,2024-01-02T22:30:00Z,+01:00,2024-01-02T23:00:00Z,DERIVED,2,,',
      '123,2,DEEP,+01:00,2024-01-01T23:00:00Z,+01:00,2024-01-01T23:30:00Z,DERIVED,2,,',
    )
    expect(parseHealthIndexCsv('stages', file)).toEqual([
      {
        data: {
          stages: [
            { end: '2024-01-01T23:00:00.000Z', start: '2024-01-01T22:30:00.000Z', type: 'LIGHT' },
            { end: '2024-01-01T23:30:00.000Z', start: '2024-01-01T23:00:00.000Z', type: 'DEEP' },
          ],
        },
        key: 'sleep:123',
      },
      {
        data: {
          stages: [{ end: '2024-01-02T23:00:00.000Z', start: '2024-01-02T22:30:00.000Z', type: 'ASLEEP' }],
        },
        key: 'sleep:124',
      },
    ])
  })

  test('reads the overall score of a sleep, -1 included', () => {
    const file = csv(
      'sleep_id,sleep_score_id,data_source,score_utc_offset,score_time,overall_score,duration_score,composition_score,revitalization_score,sleep_time_minutes,deep_sleep_minutes,rem_sleep_percent,resting_heart_rate',
      '123,9,DERIVED,+01:00,2024-01-02T06:30:00Z,81,40,20,21,430,70,21,52',
      '124,10,DERIVED,+01:00,2024-01-03T06:30:00Z,-1,-1,-1,-1,0,-1,-1,-1',
    )
    expect(parseHealthIndexCsv('scores', file)).toEqual([
      { data: { score: { overall_score: 81, time: '2024-01-02T06:30:00.000Z' } }, key: 'sleep:123' },
      { data: { score: { overall_score: -1, time: '2024-01-03T06:30:00.000Z' } }, key: 'sleep:124' },
    ])
  })

  test('reads an exercise with the trailing comma of the header, its totals and empty cells', () => {
    const file = csv(
      'exercise_id,exercise_start,exercise_end,utc_offset,exercise_created,exercise_last_updated,activity_name,log_type,pool_length,pool_length_unit,intervals,distance_units,tracker_total_calories,tracker_total_steps,tracker_total_distance_mm,tracker_total_altitude_mm,tracker_avg_heart_rate,tracker_peak_heart_rate,manually_logged_total_calories,manually_logged_total_steps,manually_logged_total_distance_mm,',
      '77,2024-01-05T07:00:00Z,2024-01-05T07:40:00Z,+01:00,,,Outdoor Run,TRACKER,,,,KILOMETERS,410,5100,6200000,30000,151,178,,,,',
      '78,2024-01-06T18:00:00Z,2024-01-06T19:00:00Z,+01:00,,,,MANUAL,,,,,,,,,,,300,,0,',
    )
    expect(parseHealthIndexCsv('exercises', file)).toEqual([
      {
        data: {
          exercise: {
            activity_name: 'Outdoor Run',
            average_hr: 151,
            calories: 410,
            distance_mm: 6200000,
            end: '2024-01-05T07:40:00.000Z',
            exercise_id: '77',
            log_type: 'TRACKER',
            max_hr: 178,
            start: '2024-01-05T07:00:00.000Z',
            steps: 5100,
          },
        },
        key: 'exercise:77',
      },
      {
        data: {
          exercise: {
            activity_name: '',
            average_hr: undefined,
            calories: 300,
            distance_mm: undefined,
            end: '2024-01-06T19:00:00.000Z',
            exercise_id: '78',
            log_type: 'MANUAL',
            max_hr: undefined,
            start: '2024-01-06T18:00:00.000Z',
            steps: undefined,
          },
        },
        key: 'exercise:78',
      },
    ])
  })
})

describe('sleep stages and exercise types', () => {
  test('map the stages to Health Connect codes, by start', () => {
    expect(
      healthSleepStages([
        { end: '2024-01-01T23:30:00.000Z', start: '2024-01-01T23:00:00.000Z', type: 'DEEP' },
        { end: '2024-01-01T23:00:00.000Z', start: '2024-01-01T22:30:00.000Z', type: 'LIGHT' },
        { end: '2024-01-02T00:00:00.000Z', start: '2024-01-01T23:30:00.000Z', type: 'REM' },
        { end: '2024-01-02T00:10:00.000Z', start: '2024-01-02T00:00:00.000Z', type: 'AWAKE' },
        { end: '2024-01-02T00:20:00.000Z', start: '2024-01-02T00:10:00.000Z', type: 'RESTLESS' },
        { end: '2024-01-02T00:30:00.000Z', start: '2024-01-02T00:20:00.000Z', type: 'ASLEEP' },
        { end: '2024-01-02T00:40:00.000Z', start: '2024-01-02T00:30:00.000Z', type: 'UNKNOWN' },
      ]).map((stage) => stage.stage),
    ).toEqual([4, 5, 6, 1, 1, 2])
  })

  test('map exercise names to activity types, anything else to other_workout', () => {
    expect(
      [
        'Yoga',
        'Outdoor Walk',
        'Treadmill Walk',
        'Run',
        'Treadmill Run',
        'Outdoor Bike',
        'Spinning',
        'Weights',
      ].map(healthExerciseType),
    ).toEqual([
      'yoga',
      'walking',
      'walking',
      'running',
      'running_treadmill',
      'biking',
      'biking_stationary',
      'strength_training',
    ])
    expect(
      ['Swim', 'Hike', 'Elliptical', 'Sport', 'Aerobic Workout', 'Workout', ''].map(healthExerciseType),
    ).toEqual([
      'swimming_pool',
      'hiking',
      'elliptical',
      'other_workout',
      'other_workout',
      'other_workout',
      'other_workout',
    ])
  })

  test('give the totals an exercise has as activity data, distance in metres', () => {
    expect(
      healthExerciseData({
        activity_name: 'Outdoor Run',
        average_hr: 151,
        calories: 410,
        distance_mm: 6200000,
        end: '',
        exercise_id: '77',
        log_type: 'TRACKER',
        start: '',
      }),
    ).toEqual({ average_hr: 151, calories: 410, distance: 6200, log_type: 'TRACKER' })
  })
})
