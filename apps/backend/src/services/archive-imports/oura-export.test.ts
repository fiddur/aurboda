import { describe, expect, test } from 'vitest'

import {
  ouraCategoryOfName,
  ouraCategoryOfRecord,
  ouraDocuments,
  ouraTime,
  readOuraCsv,
  readOuraExportFile,
} from './oura-export.ts'

const bytes = (text: string) => new TextEncoder().encode(text)
const json = (value: unknown) => bytes(JSON.stringify(value))

const DAILY_SLEEP = {
  contributors: {
    deep_sleep: 57,
    efficiency: 98,
    latency: 81,
    rem_sleep: 20,
    restfulness: 54,
    timing: 84,
    total_sleep: 60,
  },
  day: '2025-01-15',
  id: 'ds-1',
  score: 63,
  timestamp: '2025-01-15T00:00:00+00:00',
}

const READINESS = {
  contributors: { activity_balance: 56, hrv_balance: 75, previous_day_activity: null, recovery_index: 47 },
  day: '2025-01-15',
  id: 'rd-1',
  score: 66,
  temperature_deviation: -0.2,
  timestamp: '2025-01-15T00:00:00+00:00',
}

const SLEEP_PERIOD = {
  average_heart_rate: 55,
  average_hrv: 45,
  bedtime_end: '2025-01-16T07:00:00+01:00',
  bedtime_start: '2025-01-15T23:00:00+01:00',
  day: '2025-01-16',
  heart_rate: { interval: 300, items: [null, 52, 50], timestamp: '2025-01-15T23:00:00+01:00' },
  id: 'sl-1',
  lowest_heart_rate: 48,
  sleep_phase_5_min: '4122334',
  type: 'long_sleep',
}

describe('ouraCategoryOfName', () => {
  test('reads the category from file and key names, plural or not', () => {
    expect(ouraCategoryOfName('dailysleep.csv')).toBe('daily_sleep')
    expect(ouraCategoryOfName('daily_sleep.json')).toBe('daily_sleep')
    expect(ouraCategoryOfName('DailyReadiness.CSV')).toBe('daily_readiness')
    expect(ouraCategoryOfName('sleepmodel.csv')).toBe('sleep')
    expect(ouraCategoryOfName('sleep_periods.json')).toBe('sleep')
    expect(ouraCategoryOfName('sleep')).toBe('sleep')
    expect(ouraCategoryOfName('enhancedtag.csv')).toBe('enhanced_tag')
    expect(ouraCategoryOfName('tags')).toBe('enhanced_tag')
    expect(ouraCategoryOfName('sessions.json')).toBe('session')
    expect(ouraCategoryOfName('dailyspo2.csv')).toBe('daily_spo2')
    expect(ouraCategoryOfName('heartrate.csv')).toBe('heartrate')
    expect(ouraCategoryOfName('dailystress.csv')).toBe('daily_stress')
  })

  test('knows no other name', () => {
    expect(ouraCategoryOfName('sleeptime.csv')).toBeNull()
    expect(ouraCategoryOfName('personal_info.json')).toBeNull()
    expect(ouraCategoryOfName('oura_export.json')).toBeNull()
  })
})

describe('ouraCategoryOfRecord', () => {
  test('tells the category by the fields', () => {
    expect(ouraCategoryOfRecord(DAILY_SLEEP)).toBe('daily_sleep')
    expect(ouraCategoryOfRecord(READINESS)).toBe('daily_readiness')
    expect(ouraCategoryOfRecord(SLEEP_PERIOD)).toBe('sleep')
    expect(ouraCategoryOfRecord({ day: '2025-01-15', id: 'cv', vascular_age: 40 })).toBe(
      'daily_cardiovascular_age',
    )
    expect(
      ouraCategoryOfRecord({ contributors: { daytime_recovery: 50, sleep_recovery: 60 }, level: 'solid' }),
    ).toBe('daily_resilience')
    expect(ouraCategoryOfRecord({ start_time: 'x', tag_type_code: 'tag_generic_beer' })).toBe('enhanced_tag')
    expect(
      ouraCategoryOfRecord({ end_datetime: 'x', mood: 'good', start_datetime: 'x', type: 'breathing' }),
    ).toBe('session')
    expect(ouraCategoryOfRecord({ activity: 'walking', end_datetime: 'x', start_datetime: 'x' })).toBe(
      'workout',
    )
    expect(ouraCategoryOfRecord({ bpm: 60, source: 'awake', timestamp: 'x' })).toBe('heartrate')
    expect(ouraCategoryOfRecord({ active_calories: 300, day: 'x', steps: 9000 })).toBe('daily_activity')
    expect(ouraCategoryOfRecord({ age: 40, email: 'someone@example.com', id: 'me' })).toBeNull()
  })
})

describe('readOuraCsv', () => {
  test('reads a ; separated file with a BOM, JSON cells, numbers, and text the phases keep', () => {
    const csv = [
      '﻿id;contributors;day;score;temperature_deviation;sleep_phase_5_min;type',
      'rd-1;{"activity_balance": 56, "hrv_balance": 75};2025-01-15;66;-0,2;0412233;long_sleep',
      ';;;;;;',
      'rd-2;;2025-01-16;;;;',
    ].join('\n')

    expect(readOuraCsv(csv)).toEqual({
      header: ['id', 'contributors', 'day', 'score', 'temperature_deviation', 'sleep_phase_5_min', 'type'],
      records: [
        {
          contributors: { activity_balance: 56, hrv_balance: 75 },
          day: '2025-01-15',
          id: 'rd-1',
          score: 66,
          sleep_phase_5_min: '0412233',
          temperature_deviation: -0.2,
          type: 'long_sleep',
        },
        { day: '2025-01-16', id: 'rd-2' },
      ],
    })
  })

  test('reads a , separated file whose JSON cells are quoted, and keeps ids that look like numbers', () => {
    const csv =
      'id,heart_rate,low_battery_alert,average_hrv,bedtime_start\r\n' +
      '0123,"{""interval"": 300, ""items"": [null, 52]}",false,45.5,null\r\n'

    expect(readOuraCsv(csv).records).toEqual([
      {
        average_hrv: 45.5,
        heart_rate: { interval: 300, items: [null, 52] },
        id: '0123',
        low_battery_alert: false,
      },
    ])
  })

  test('keeps a cell that is not JSON as text', () => {
    expect(readOuraCsv("id,contributors\na,{'deep_sleep': 57}\n").records).toEqual([
      { contributors: "{'deep_sleep': 57}", id: 'a' },
    ])
  })
})

describe('readOuraExportFile', () => {
  test('reads a JSON list by the file name', () => {
    expect(readOuraExportFile('export.zip/daily_sleep.json', json([DAILY_SLEEP]))).toEqual({
      description: expect.stringContaining('contributors'),
      sections: [{ category: 'daily_sleep', records: [DAILY_SLEEP] }],
      unrecognised: 0,
    })
  })

  test("reads the API's page shape, also as a part of a split file", () => {
    const file = readOuraExportFile('sleepmodel.json#2', json({ data: [SLEEP_PERIOD], next_token: null }))
    expect(file.sections).toEqual([{ category: 'sleep', records: [SLEEP_PERIOD] }])
  })

  test('reads an object of lists keyed by category, the fields telling an unknown key', () => {
    const file = readOuraExportFile(
      'oura_export.json',
      json({
        daily_readiness: [READINESS],
        heart_rate: [{ bpm: 60, source: 'awake', timestamp: '2025-01-15T10:00:00+00:00' }],
        mystery: [SLEEP_PERIOD, { something: 1 }],
      }),
    )
    expect(file.sections).toEqual([
      { category: 'daily_readiness', records: [READINESS] },
      { category: 'heartrate', records: [expect.objectContaining({ bpm: 60 })] },
      { category: 'sleep', records: [SLEEP_PERIOD] },
    ])
    expect(file.unrecognised).toBe(1)
  })

  test('tells each record of a file without a known name by its fields', () => {
    const file = readOuraExportFile('export/data.json', json([DAILY_SLEEP, READINESS, { name: 'x' }]))
    expect(file.sections.map((s) => s.category)).toEqual(['daily_sleep', 'daily_readiness'])
    expect(file.unrecognised).toBe(1)
  })

  test('reads a CSV file by its name', () => {
    const file = readOuraExportFile('dailysleep.csv', bytes('id;day;score\nds-1;2025-01-15;63\n'))
    expect(file.sections).toEqual([
      { category: 'daily_sleep', records: [{ day: '2025-01-15', id: 'ds-1', score: 63 }] },
    ])
  })

  test('recognises nothing in a file of something else, and says what it holds', () => {
    expect(readOuraExportFile('ringconfiguration.csv', bytes('id,color,size\nr,silver,9\n'))).toEqual({
      description: 'columns id, color, size',
      sections: [],
      unrecognised: 1,
    })
    expect(readOuraExportFile('personal_info.json', json({ age: 40, id: 'me' }))).toMatchObject({
      description: 'keys age, id',
      sections: [],
    })
  })

  test('throws on JSON that cannot be read', () => {
    expect(() => readOuraExportFile('sleep.json', bytes('{"data": ['))).toThrow()
  })
})

describe('ouraTime', () => {
  test('keeps a time with an offset, and reads one without in the timezone', () => {
    expect(ouraTime('2025-01-15T23:00:00+01:00', 'UTC')).toBe('2025-01-15T23:00:00+01:00')
    expect(ouraTime('2025-01-15T23:00:00Z', 'Europe/Stockholm')).toBe('2025-01-15T23:00:00Z')
    expect(ouraTime('2025-01-15T23:00:00', 'Europe/Stockholm')).toBe('2025-01-15T23:00:00+01:00')
    expect(ouraTime('2025-07-15 23:00:00.500', 'Europe/Stockholm')).toBe('2025-07-15T23:00:00.5+02:00')
    expect(ouraTime('2025-01-15T23:00:00+01', 'UTC')).toBe('2025-01-15T22:00:00Z')
    expect(ouraTime('yesterday', 'UTC')).toBeUndefined()
  })
})

describe('ouraDocuments', () => {
  test('passes API documents through as they are', () => {
    expect(ouraDocuments('daily_sleep', [DAILY_SLEEP], 'UTC')).toEqual({
      documents: [DAILY_SLEEP],
      left_out: 0,
    })
    expect(ouraDocuments('sleep', [SLEEP_PERIOD], 'UTC')).toEqual({ documents: [SLEEP_PERIOD], left_out: 0 })
  })

  test('reads times without an offset in the timezone', () => {
    const { documents } = ouraDocuments(
      'sleep',
      [{ ...SLEEP_PERIOD, bedtime_end: '2025-01-16T07:00:00', bedtime_start: '2025-01-15 23:00:00' }],
      'Europe/Stockholm',
    )
    expect(documents[0]).toMatchObject({
      bedtime_end: '2025-01-16T07:00:00+01:00',
      bedtime_start: '2025-01-15T23:00:00+01:00',
    })
  })

  test('leaves out a record without the time it is keyed on, and an unreadable day', () => {
    expect(
      ouraDocuments(
        'daily_readiness',
        [
          { id: 'a', score: 60 },
          { day: 'someday', id: 'b', score: 60 },
          { day: '2025-01-15', id: 'c' },
        ],
        'UTC',
      ),
    ).toEqual({ documents: [{ day: '2025-01-15', id: 'c' }], left_out: 2 })
    expect(ouraDocuments('sleep', [{ bedtime_start: '2025-01-15T23:00:00Z', id: 'x' }], 'UTC').left_out).toBe(
      1,
    )
    expect(
      ouraDocuments('enhanced_tag', [{ id: 'x', tag_type_code: 'tag_generic_beer' }], 'UTC').left_out,
    ).toBe(1)
  })

  test('gives a record without an id one of its category and time', () => {
    const { documents } = ouraDocuments(
      'daily_cardiovascular_age',
      [{ day: '2025-01-15', vascular_age: 40 }],
      'UTC',
    )
    expect(documents).toEqual([
      { day: '2025-01-15', id: 'daily_cardiovascular_age-2025-01-15', vascular_age: 40 },
    ])
    const tags = ouraDocuments(
      'enhanced_tag',
      [{ start_time: '2025-01-15T20:00:00Z', tag_type_code: 'tag_generic_beer' }],
      'UTC',
    ).documents
    expect(tags[0].id).toBe('enhanced_tag-2025-01-15T20:00:00Z-tag_generic_beer')
  })

  test('leaves out what would be written as a point unless it is a number', () => {
    const { documents } = ouraDocuments(
      'daily_sleep',
      [{ ...DAILY_SLEEP, contributors: { deep_sleep: 57, timing: null }, score: null }],
      'UTC',
    )
    expect(documents[0]).not.toHaveProperty('score')
    expect(documents[0].contributors).toEqual({ deep_sleep: 57 })
    const [sleep] = ouraDocuments(
      'sleep',
      [{ ...SLEEP_PERIOD, heart_rate: 'not samples', sleep_phase_5_min: 4122334 }],
      'UTC',
    ).documents
    expect(sleep).toMatchObject({ heart_rate: null, sleep_phase_5_min: null })
  })
})
