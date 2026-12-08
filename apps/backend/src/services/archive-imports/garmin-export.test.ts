import { describe, expect, test } from 'vitest'

import {
  describeJson,
  exportRecords,
  fitSportTypeKey,
  garminExportDailySummary,
  garminExportSleep,
  garminIdInFileName,
  garminIndexEntry,
  hasDailyValues,
  parseCalendarDate,
  parseExportJson,
  parseExportTimestamp,
  parseSummarizedActivities,
} from './garmin-export.ts'

const activity = {
  activityId: 12345678901,
  activityType: 'running',
  name: 'Morning Run',
  startTimeGmt: 1.7e12,
}

describe('parseSummarizedActivities', () => {
  test('reads the list wrapped in an array of objects, bare, or wrapped in one object', () => {
    const expected = {
      entries: [{ activity_id: 12345678901, name: 'Morning Run', start_ms: 1.7e12, type_key: 'running' }],
      left_out: 0,
    }

    expect(parseSummarizedActivities([{ summarizedActivitiesExport: [activity] }])).toEqual(expected)
    expect(parseSummarizedActivities([activity])).toEqual(expected)
    expect(parseSummarizedActivities({ summarizedActivitiesExport: [activity] })).toEqual(expected)
  })

  test('counts records without a usable activityId; no list is null', () => {
    expect(
      parseSummarizedActivities([
        { summarizedActivitiesExport: [activity, { name: 'x' }, { activityId: -1 }, 'junk'] },
      ]),
    ).toMatchObject({ entries: [{ activity_id: 12345678901 }], left_out: 3 })
    expect(parseSummarizedActivities({ activityId: 1 })).toBeNull()
    expect(parseSummarizedActivities('text')).toBeNull()
    expect(parseSummarizedActivities([])).toEqual({ entries: [], left_out: 0 })
  })
})

describe('garminIndexEntry', () => {
  test('takes the typeKey of an activityType object, a numeric string id, and beginTimestamp as a fallback', () => {
    expect(
      garminIndexEntry({
        activityId: '987654',
        activityType: { typeKey: 'strength_training' },
        beginTimestamp: 1700000000123.4,
        duration: 3600000,
        name: '  ',
      }),
    ).toEqual({
      activity_id: 987654,
      duration_ms: 3600000,
      start_ms: 1700000000123,
      type_key: 'strength_training',
    })
  })

  test('carries a positive duration in milliseconds and leaves out any other', () => {
    for (const duration of [0, -1000, Number.NaN, Number.POSITIVE_INFINITY, '3600000', null]) {
      expect(garminIndexEntry({ activityId: 1, duration })).toEqual({ activity_id: 1 })
    }
    expect(garminIndexEntry({ activityId: 1, duration: 1801234.5 })).toEqual({
      activity_id: 1,
      duration_ms: 1801234.5,
    })
  })
})

describe('exportRecords', () => {
  test('keeps a record that holds lists of its own', () => {
    const record = { calendarDate: '2026-09-02', list: [1, 2] }

    expect(exportRecords([record], (value) => 'calendarDate' in value)).toEqual([record])
    expect(exportRecords({ days: [record] }, (value) => 'calendarDate' in value)).toEqual([record])
  })
})

describe('parseCalendarDate', () => {
  test('reads YYYY-MM-DD, the older month-name object, and epoch ms of local or UTC midnight', () => {
    expect(parseCalendarDate('2026-09-02')).toBe('2026-09-02')
    expect(parseCalendarDate({ date: 'Sep 2, 2026 12:00:00 AM' })).toBe('2026-09-02')
    expect(parseCalendarDate('September 12, 2019')).toBe('2019-09-12')
    expect(parseCalendarDate(Date.UTC(2026, 8, 2))).toBe('2026-09-02')
    expect(parseCalendarDate(Date.UTC(2026, 8, 1, 22))).toBe('2026-09-02')
    expect(parseCalendarDate(Date.UTC(2026, 8, 2, 5))).toBe('2026-09-02')
  })

  test('is null for anything else', () => {
    for (const value of [
      '2026-02-30',
      '02/09/2026',
      'Foo 2, 2026',
      '',
      null,
      undefined,
      Number.NaN,
      1e20,
      {},
    ]) {
      expect(parseCalendarDate(value)).toBeNull()
    }
  })
})

describe('parseExportTimestamp', () => {
  test('reads epoch ms and ISO 8601, a time without an offset as UTC', () => {
    expect(parseExportTimestamp(1725160200000)).toBe(1725160200000)
    expect(parseExportTimestamp('2026-09-01T03:10:00.0')).toBe(Date.UTC(2026, 8, 1, 3, 10))
    expect(parseExportTimestamp('2026-09-01T05:10:00+02:00')).toBe(Date.UTC(2026, 8, 1, 3, 10))
    expect(parseExportTimestamp('yesterday')).toBeNull()
    expect(parseExportTimestamp(-5)).toBeNull()
    expect(parseExportTimestamp(null)).toBeNull()
  })
})

describe('garminExportSleep', () => {
  const night = {
    awakeSleepSeconds: 600,
    calendarDate: '2026-09-02',
    deepSleepSeconds: 3600,
    lightSleepSeconds: 14400,
    remSleepSeconds: 5400,
    sleepEndTimestampGMT: '2026-09-02T05:40:00.0',
    sleepStartTimestampGMT: '2026-09-01T21:10:00.0',
    sleepWindowConfirmationType: 'ENHANCED_CONFIRMED_FINAL',
  }

  test('takes the date, the times as epoch ms and the stages, keeping the record', () => {
    expect(garminExportSleep(night)).toEqual({
      archive_record: night,
      dailySleepDTO: {
        awakeSleepSeconds: 600,
        calendarDate: '2026-09-02',
        deepSleepSeconds: 3600,
        lightSleepSeconds: 14400,
        remSleepSeconds: 5400,
        sleepEndTimestampGMT: Date.UTC(2026, 8, 2, 5, 40),
        sleepStartTimestampGMT: Date.UTC(2026, 8, 1, 21, 10),
      },
    })
  })

  test('reads epoch ms times, the fallback names and an older date', () => {
    const sleep = garminExportSleep({
      calendarDate: { date: 'Sep 2, 2026 12:00:00 AM' },
      deepSleepSeconds: 3600,
      sleepEndTimestampGmt: Date.UTC(2026, 8, 2, 5, 40),
      startTimeGMT: Date.UTC(2026, 8, 1, 21, 10),
    })

    expect(sleep?.dailySleepDTO).toEqual({
      calendarDate: '2026-09-02',
      deepSleepSeconds: 3600,
      sleepEndTimestampGMT: Date.UTC(2026, 8, 2, 5, 40),
      sleepStartTimestampGMT: Date.UTC(2026, 8, 1, 21, 10),
    })
  })

  test('is null for an unconfirmed window without times, a record without sleep stages, or no date', () => {
    expect(
      garminExportSleep({
        calendarDate: '2026-09-03',
        deepSleepSeconds: 0,
        sleepWindowConfirmationType: 'UNCONFIRMED',
      }),
    ).toBeNull()
    expect(
      garminExportSleep({ ...night, deepSleepSeconds: 0, lightSleepSeconds: 0, remSleepSeconds: 0 }),
    ).toBeNull()
    expect(garminExportSleep({ ...night, calendarDate: undefined })).toBeNull()
    expect(garminExportSleep({ ...night, sleepEndTimestampGMT: night.sleepStartTimestampGMT })).toBeNull()
    expect(garminExportSleep('x')).toBeNull()
  })
})

describe('garminExportDailySummary', () => {
  test('takes the TOTAL stress of the aggregator list and the fields whose meaning is certain', () => {
    const record = {
      activeKilocalories: 450,
      allDayStress: {
        aggregatorList: [
          { averageStressLevel: 40, type: 'AWAKE' },
          { averageStressLevel: 31, type: 'TOTAL' },
        ],
      },
      bodyBattery: { chargedValue: 50 },
      calendarDate: '2026-09-02',
      currentDayRestingHeartRate: 52,
      floorsAscendedInMeters: 30,
      totalDistanceMeters: 8123,
      totalKilocalories: 2400,
      totalSteps: 10234,
    }

    expect(garminExportDailySummary(record)).toEqual({
      activeKilocalories: 450,
      archive_record: record,
      averageStressLevel: 31,
      calendarDate: '2026-09-02',
      restingHeartRate: 52,
      totalDistanceMeters: 8123,
      totalKilocalories: 2400,
      totalSteps: 10234,
    })
  })

  test('takes flat stress and resting heart rate; negative stress is no data', () => {
    expect(
      garminExportDailySummary({
        averageStressLevel: 25,
        calendarDate: { date: 'Sep 2, 2026 12:00:00 AM' },
        restingHeartRate: 50,
        totalSteps: 0,
      }),
    ).toMatchObject({
      averageStressLevel: 25,
      calendarDate: '2026-09-02',
      restingHeartRate: 50,
      totalSteps: 0,
    })
    const noData = garminExportDailySummary({
      allDayStress: { aggregatorList: [{ averageStressLevel: -1, type: 'TOTAL' }] },
      averageStressLevel: 20,
      calendarDate: '2026-09-02',
    })
    expect(noData?.averageStressLevel).toBeUndefined()
    expect(noData && hasDailyValues(noData)).toBe(false)
  })

  test('is null without a date', () => {
    expect(garminExportDailySummary({ totalSteps: 1 })).toBeNull()
  })
})

describe('garminIdInFileName', () => {
  test('is the last run of six or more digits of the stem', () => {
    expect(garminIdInFileName('Part1.zip/john123456@example.com_12345678901.fit')).toBe(12345678901)
    expect(garminIdInFileName('Part1.zip/987654.FIT')).toBe(987654)
    expect(garminIdInFileName('Part1.zip/2019-03-03-07-21-34.fit')).toBeNull()
    expect(garminIdInFileName('Part1.zip/12345.fit')).toBeNull()
    expect(garminIdInFileName('Part123456.zip/a.fit')).toBeNull()
  })
})

describe('fitSportTypeKey', () => {
  test.each([
    ['running', undefined, 'running'],
    ['running', 'trail', 'trail_running'],
    ['running', 'treadmill', 'treadmill_running'],
    ['running', 'indoorRunning', 'indoor_running'],
    ['running', 'virtualActivity', 'running'],
    ['cycling', 'road', 'road_biking'],
    ['cycling', 'mountain', 'mountain_biking'],
    ['cycling', 'indoorCycling', 'indoor_cycling'],
    ['cycling', 'gravelCycling', 'gravel_cycling'],
    ['cycling', 'virtualActivity', 'virtual_ride'],
    ['walking', 'indoorWalking', 'indoor_walking'],
    ['hiking', undefined, 'hiking'],
    ['swimming', 'lapSwimming', 'lap_swimming'],
    ['swimming', 'openWater', 'open_water_swimming'],
    ['training', 'strengthTraining', 'strength_training'],
    ['training', 'yoga', 'yoga'],
    ['training', 'pilates', 'pilates'],
    ['training', 'cardioTraining', 'cardio'],
    ['training', 'breathing', 'breathwork'],
    ['fitnessEquipment', 'elliptical', 'elliptical'],
    ['fitnessEquipment', 'stairClimbing', 'stair_climbing'],
    ['fitnessEquipment', 'indoorRowing', 'indoor_rowing'],
    ['rowing', undefined, 'rowing'],
    ['crossCountrySkiing', undefined, 'cross_country_skiing'],
    ['alpineSkiing', 'resort', 'resort_skiing_snowboarding'],
    ['Running', undefined, 'running'],
    ['Biking', undefined, 'cycling'],
    ['golf', undefined, 'other'],
    ['1', undefined, 'other'],
    [undefined, undefined, 'other'],
  ])('%s / %s is %s', (sport, subSport, typeKey) => {
    expect(fitSportTypeKey(sport, subSport)).toBe(typeKey)
  })
})

describe('describeJson and parseExportJson', () => {
  test('names the keys of the object or of the first record', () => {
    expect(describeJson([{ b: 1, a: 2 }])).toBe('keys a, b')
    expect(describeJson({ x: 1 })).toBe('keys x')
    expect(describeJson([])).toBe('an empty list')
    expect(describeJson('s')).toBe('a string')
  })

  test('reads JSON with a byte order mark', () => {
    expect(parseExportJson(new TextEncoder().encode('﻿[1]'))).toEqual([1])
  })
})
