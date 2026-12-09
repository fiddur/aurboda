import { subDays } from 'date-fns'
import { beforeEach, describe, expect, test, vi } from 'vitest'

import type { OuraDataType } from './process.ts'

import * as db from '../../db/index.ts'
import { writeCumulativeImport } from '../../services/archive-imports/dedupe.ts'
import { triggerCalorieComputation } from '../../services/calorie-computation.ts'
import {
  calculateRetryAfter,
  computeSleepMinutes,
  convertOuraSleepPhases,
  hasOuraToken,
  isRateLimited,
  OURA_FORBIDDEN_MESSAGE,
  OURA_HISTORY_START,
  OURA_HISTORY_VERSION,
  HEART_RATE_HISTORY_WINDOWS_PER_PASS,
  HISTORY_PASS_BUDGET_MS,
  HISTORY_WINDOW_DAYS,
  nextOuraHistoryPass,
  OURA_SYNC_ORDER,
  processOuraData,
  syncAllOuraData,
  syncOuraDataType,
} from './sync.ts'

vi.mock('../../db/index.ts', () => ({
  ensureActivityType: vi.fn().mockResolvedValue(true),
  findActivityTypeForName: vi.fn().mockResolvedValue(null),
  getAllSyncStates: vi.fn().mockResolvedValue([]),
  getEarliestRawRecordTime: vi.fn().mockResolvedValue(null),
  getOAuthToken: vi.fn(),
  getSyncState: vi.fn(),
  getUserSettings: vi.fn(),
  insertActivity: vi.fn().mockResolvedValue('activity-uuid-123'),
  insertRawRecord: vi.fn(),
  insertTimeSeries: vi.fn(),
  resolveOrCreateActivityType: vi
    .fn()
    .mockImplementation((_user: string, tagName: string) =>
      Promise.resolve(tagName.toLowerCase().replaceAll(/\s+/g, '_')),
    ),
  setSyncHistory: vi.fn(),
  softDeleteSourceActivitiesAt: vi.fn().mockResolvedValue(1),
  softDeleteTimeSeriesInWindows: vi.fn().mockResolvedValue(0),
  upsertSyncState: vi.fn(),
  upsertSyncedNote: vi.fn(),
}))
vi.mock('../../services/archive-imports/dedupe.ts', () => ({
  writeCumulativeImport: vi.fn().mockResolvedValue({ already: 0, written: 1 }),
}))
vi.mock('../../services/settings.ts', () => ({
  getUserTimezone: vi.fn().mockResolvedValue('Europe/Stockholm'),
}))
vi.mock('../../services/calorie-computation.ts', () => ({
  triggerCalorieComputation: vi.fn(),
}))

/** The order in which the mocked writes were called, by the names they are given here. */
const writeOrder = (fns: Record<string, unknown>) =>
  Object.entries(fns)
    .flatMap(([name, fn]) =>
      vi.mocked(fn as () => unknown).mock.invocationCallOrder.map((order) => [order, name] as const),
    )
    .sort(([a], [b]) => a - b)
    .map(([, name]) => name)

describe('calculateRetryAfter', () => {
  beforeEach(() => {
    vi.useFakeTimers()
    vi.setSystemTime(new Date('2025-01-01T12:00:00Z'))
  })

  test('uses Retry-After header when available (seconds)', () => {
    const result = calculateRetryAfter('120', 0)
    expect(result).toEqual(new Date('2025-01-01T12:02:00Z'))
  })

  test('uses exponential backoff when no header (attempt 0)', () => {
    const result = calculateRetryAfter(undefined, 0)
    expect(result).toEqual(new Date('2025-01-01T12:01:00Z'))
  })

  test('uses exponential backoff when no header (attempt 1)', () => {
    const result = calculateRetryAfter(undefined, 1)
    expect(result).toEqual(new Date('2025-01-01T12:05:00Z'))
  })

  test('uses exponential backoff when no header (attempt 2)', () => {
    const result = calculateRetryAfter(undefined, 2)
    expect(result).toEqual(new Date('2025-01-01T12:15:00Z'))
  })

  test('caps backoff at max value (attempt >= 3)', () => {
    const result = calculateRetryAfter(undefined, 5)
    expect(result).toEqual(new Date('2025-01-01T13:00:00Z'))
  })

  test('handles invalid Retry-After header', () => {
    const result = calculateRetryAfter('invalid', 0)
    expect(result).toEqual(new Date('2025-01-01T12:01:00Z'))
  })
})

describe('hasOuraToken', () => {
  test('is true when an oura token is stored', async () => {
    vi.mocked(db.getOAuthToken).mockResolvedValue({ access_token: 'token', provider: 'oura' })
    expect(await hasOuraToken('alice')).toBe(true)
    expect(db.getOAuthToken).toHaveBeenCalledWith('alice', 'oura')
  })

  test('is false when no oura token is stored', async () => {
    vi.mocked(db.getOAuthToken).mockResolvedValue(null)
    expect(await hasOuraToken('alice')).toBe(false)
  })
})

describe('isRateLimited', () => {
  beforeEach(() => {
    vi.useFakeTimers()
    vi.setSystemTime(new Date('2025-01-01T12:00:00Z'))
  })

  test('returns false when syncState is null', () => {
    expect(isRateLimited(null)).toBe(false)
  })

  test('returns false when status is not rate_limited', () => {
    expect(
      isRateLimited({
        data_type: 'dailyReadiness',
        provider: 'oura',
        retry_after: new Date('2025-01-01T13:00:00Z'),
        status: 'idle',
      }),
    ).toBe(false)
  })

  test('returns false when retry_after is in the past', () => {
    expect(
      isRateLimited({
        data_type: 'dailyReadiness',
        provider: 'oura',
        retry_after: new Date('2025-01-01T11:00:00Z'),
        status: 'rate_limited',
      }),
    ).toBe(false)
  })

  test('returns true when rate_limited and retry_after is in the future', () => {
    expect(
      isRateLimited({
        data_type: 'dailyReadiness',
        provider: 'oura',
        retry_after: new Date('2025-01-01T13:00:00Z'),
        status: 'rate_limited',
      }),
    ).toBe(true)
  })
})

describe('convertOuraSleepPhases', () => {
  const bedtime = new Date('2025-01-15T23:00:00Z')

  test('converts basic Oura phases to HC stages', () => {
    // 1=deep→5, 2=light→4, 3=REM→6, 4=awake→1
    const stages = convertOuraSleepPhases('1234', bedtime)
    expect(stages).toEqual([
      { endTime: '2025-01-15T23:05:00.000Z', stage: 5, startTime: '2025-01-15T23:00:00.000Z' },
      { endTime: '2025-01-15T23:10:00.000Z', stage: 4, startTime: '2025-01-15T23:05:00.000Z' },
      { endTime: '2025-01-15T23:15:00.000Z', stage: 6, startTime: '2025-01-15T23:10:00.000Z' },
      { endTime: '2025-01-15T23:20:00.000Z', stage: 1, startTime: '2025-01-15T23:15:00.000Z' },
    ])
  })

  test('merges consecutive same-stage epochs', () => {
    // Three consecutive deep (1) then one awake (4)
    const stages = convertOuraSleepPhases('1114', bedtime)
    expect(stages).toEqual([
      { endTime: '2025-01-15T23:15:00.000Z', stage: 5, startTime: '2025-01-15T23:00:00.000Z' },
      { endTime: '2025-01-15T23:20:00.000Z', stage: 1, startTime: '2025-01-15T23:15:00.000Z' },
    ])
  })

  test('returns empty array for null input', () => {
    expect(convertOuraSleepPhases(null, bedtime)).toEqual([])
  })

  test('returns empty array for empty string', () => {
    expect(convertOuraSleepPhases('', bedtime)).toEqual([])
  })

  test('skips unknown digit characters', () => {
    // '0' and '9' are not valid Oura phases — they should be skipped
    const stages = convertOuraSleepPhases('091', bedtime)
    // Only the '1' (deep) at position 2 should be converted
    // Position 0 (0) and position 1 (9) are skipped, position 2 (1) is deep
    expect(stages).toEqual([
      { endTime: '2025-01-15T23:15:00.000Z', stage: 5, startTime: '2025-01-15T23:10:00.000Z' },
    ])
  })

  test('handles realistic sleep phase string', () => {
    // A short sequence: deep, deep, light, light, REM, awake
    const stages = convertOuraSleepPhases('112234', bedtime)
    expect(stages).toEqual([
      { endTime: '2025-01-15T23:10:00.000Z', stage: 5, startTime: '2025-01-15T23:00:00.000Z' }, // deep 10min
      { endTime: '2025-01-15T23:20:00.000Z', stage: 4, startTime: '2025-01-15T23:10:00.000Z' }, // light 10min
      { endTime: '2025-01-15T23:25:00.000Z', stage: 6, startTime: '2025-01-15T23:20:00.000Z' }, // REM 5min
      { endTime: '2025-01-15T23:30:00.000Z', stage: 1, startTime: '2025-01-15T23:25:00.000Z' }, // awake 5min
    ])
  })
})

describe('computeSleepMinutes', () => {
  test('returns 0 for empty stages', () => {
    expect(computeSleepMinutes([])).toBe(0)
  })

  test('returns 0 when all stages are awake', () => {
    expect(
      computeSleepMinutes([
        { endTime: '2025-01-15T23:10:00.000Z', stage: 1, startTime: '2025-01-15T23:00:00.000Z' },
        { endTime: '2025-01-15T23:20:00.000Z', stage: 1, startTime: '2025-01-15T23:10:00.000Z' },
      ]),
    ).toBe(0)
  })

  test('sums non-awake stages correctly', () => {
    expect(
      computeSleepMinutes([
        { endTime: '2025-01-15T23:10:00.000Z', stage: 1, startTime: '2025-01-15T23:00:00.000Z' }, // awake 10min
        { endTime: '2025-01-15T23:25:00.000Z', stage: 4, startTime: '2025-01-15T23:10:00.000Z' }, // light 15min
        { endTime: '2025-01-15T23:30:00.000Z', stage: 1, startTime: '2025-01-15T23:25:00.000Z' }, // awake 5min
      ]),
    ).toBe(15)
  })

  test('counts all sleep stage types (light, deep, REM)', () => {
    expect(
      computeSleepMinutes([
        { endTime: '2025-01-15T23:10:00.000Z', stage: 4, startTime: '2025-01-15T23:00:00.000Z' }, // light 10min
        { endTime: '2025-01-15T23:15:00.000Z', stage: 5, startTime: '2025-01-15T23:10:00.000Z' }, // deep 5min
        { endTime: '2025-01-15T23:20:00.000Z', stage: 6, startTime: '2025-01-15T23:15:00.000Z' }, // REM 5min
      ]),
    ).toBe(20)
  })
})

describe('processOuraData', () => {
  const user = 'testuser'

  beforeEach(() => {
    vi.clearAllMocks()
  })

  test('handles empty data array', async () => {
    await processOuraData(user, 'dailyReadiness', [])
    expect(db.insertRawRecord).not.toHaveBeenCalled()
    expect(db.insertTimeSeries).not.toHaveBeenCalled()
  })

  describe('dailyCardiovascularAge', () => {
    test('processes cardiovascular age data', async () => {
      const data = [
        {
          id: 'cv-1',
          timestamp: '2025-01-01T00:00:00Z',
          vascular_age: 35,
        },
        {
          day: '2025-01-02',
          id: 'cv-2',
          vascular_age: 34,
        },
      ]

      await processOuraData(user, 'dailyCardiovascularAge', data)

      expect(db.insertRawRecord).toHaveBeenCalledTimes(2)
      expect(db.insertRawRecord).toHaveBeenCalledWith(user, {
        data: data[0],
        external_id: 'cv-1',
        record_type: 'daily_cardiovascular_age',
        recorded_at: new Date('2025-01-01T00:00:00Z'),
        source: 'oura',
      })

      expect(db.insertTimeSeries).toHaveBeenCalledWith(user, [
        {
          metric: 'cardiovascular_age',
          source: 'oura',
          time: new Date('2025-01-01T00:00:00Z'),
          value: 35,
        },
        {
          metric: 'cardiovascular_age',
          source: 'oura',
          time: new Date('2025-01-02T00:00:00+01:00'),
          value: 34,
        },
      ])
    })
  })

  describe('dailyReadiness', () => {
    test('processes readiness score data', async () => {
      const data = [
        {
          contributors: { activity_balance: 90 },
          id: 'rd-1',
          score: 85,
          timestamp: '2025-01-01T06:00:00Z',
        },
      ]

      await processOuraData(user, 'dailyReadiness', data)

      expect(db.insertRawRecord).toHaveBeenCalledWith(user, {
        data: data[0],
        external_id: 'rd-1',
        record_type: 'daily_readiness',
        recorded_at: new Date('2025-01-01T06:00:00Z'),
        source: 'oura',
      })

      expect(db.insertTimeSeries).toHaveBeenCalledWith(user, [
        {
          metric: 'readiness_score',
          source: 'oura',
          time: new Date('2025-01-01T06:00:00Z'),
          value: 85,
        },
      ])
    })
  })

  describe('dailyResilience', () => {
    test('processes resilience level data', async () => {
      const data = [
        { id: 'rs-1', level: 'solid', timestamp: '2025-01-01T00:00:00Z' },
        { id: 'rs-2', level: 'exceptional', timestamp: '2025-01-02T00:00:00Z' },
        { id: 'rs-3', level: 'limited', timestamp: '2025-01-03T00:00:00Z' },
        { id: 'rs-4', level: 'strong', timestamp: '2025-01-04T00:00:00Z' },
      ]

      await processOuraData(user, 'dailyResilience', data)

      expect(db.insertRawRecord).toHaveBeenCalledTimes(4)
      expect(db.insertTimeSeries).toHaveBeenCalledWith(user, [
        { metric: 'resilience_score', source: 'oura', time: new Date('2025-01-01T00:00:00Z'), value: 60 },
        { metric: 'resilience_score', source: 'oura', time: new Date('2025-01-02T00:00:00Z'), value: 100 },
        { metric: 'resilience_score', source: 'oura', time: new Date('2025-01-03T00:00:00Z'), value: 20 },
        { metric: 'resilience_score', source: 'oura', time: new Date('2025-01-04T00:00:00Z'), value: 80 },
      ])
    })

    test('maps the five levels in Oura order, by the day when the record has no timestamp', async () => {
      const levels = ['limited', 'adequate', 'solid', 'strong', 'exceptional']
      await processOuraData(
        user,
        'dailyResilience',
        levels.map((level, i) => ({ day: `2025-01-0${i + 1}`, id: `rs-${level}`, level })),
      )

      expect(vi.mocked(db.insertTimeSeries).mock.calls[0][1]).toEqual(
        [20, 40, 60, 80, 100].map((value, i) => ({
          metric: 'resilience_score',
          source: 'oura',
          time: new Date(`2025-01-0${i + 1}T00:00:00+01:00`),
          value,
        })),
      )
      expect(db.insertRawRecord).toHaveBeenCalledWith(
        user,
        expect.objectContaining({
          external_id: 'rs-limited',
          record_type: 'daily_resilience',
          recorded_at: new Date('2025-01-01T00:00:00+01:00'),
        }),
      )
    })

    test('handles unknown resilience level', async () => {
      const data = [{ id: 'rs-1', level: 'unknown_level', timestamp: '2025-01-01T00:00:00Z' }]

      await processOuraData(user, 'dailyResilience', data)

      expect(db.insertRawRecord).toHaveBeenCalled()
      expect(db.insertTimeSeries).not.toHaveBeenCalled()
    })
  })

  describe('dailySleep', () => {
    test('processes daily sleep score data', async () => {
      const data = [
        {
          contributors: { deep_sleep: 88 },
          id: 'sl-1',
          score: 92,
          timestamp: '2025-01-01T07:00:00Z',
        },
      ]

      await processOuraData(user, 'dailySleep', data)

      expect(db.insertRawRecord).toHaveBeenCalledWith(user, {
        data: data[0],
        external_id: 'sl-1',
        record_type: 'daily_sleep',
        recorded_at: new Date('2025-01-01T07:00:00Z'),
        source: 'oura',
      })

      // Should include both the main score and contributor
      expect(db.insertTimeSeries).toHaveBeenCalledWith(
        user,
        expect.arrayContaining([
          {
            metric: 'sleep_score',
            source: 'oura',
            time: new Date('2025-01-01T07:00:00Z'),
            value: 92,
          },
          {
            metric: 'sleep_deep_score',
            source: 'oura',
            time: new Date('2025-01-01T07:00:00Z'),
            value: 88,
          },
        ]),
      )
    })

    test('extracts all sleep contributors as metrics', async () => {
      const data = [
        {
          contributors: {
            deep_sleep: 85,
            efficiency: 90,
            latency: 95,
            rem_sleep: 80,
            restfulness: 75,
            timing: 70,
            total_sleep: 88,
          },
          id: 'sl-2',
          score: 82,
          timestamp: '2025-01-02T07:00:00Z',
        },
      ]

      await processOuraData(user, 'dailySleep', data)

      const insertCall = vi.mocked(db.insertTimeSeries).mock.calls[0]
      const points = insertCall[1]

      // Should have main score + 7 contributors = 8 points
      expect(points).toHaveLength(8)

      expect(points).toContainEqual({
        metric: 'sleep_score',
        source: 'oura',
        time: new Date('2025-01-02T07:00:00Z'),
        value: 82,
      })
      expect(points).toContainEqual({
        metric: 'sleep_efficiency',
        source: 'oura',
        time: new Date('2025-01-02T07:00:00Z'),
        value: 90,
      })
      expect(points).toContainEqual({
        metric: 'sleep_latency',
        source: 'oura',
        time: new Date('2025-01-02T07:00:00Z'),
        value: 95,
      })
      expect(points).toContainEqual({
        metric: 'sleep_restfulness',
        source: 'oura',
        time: new Date('2025-01-02T07:00:00Z'),
        value: 75,
      })
      expect(points).toContainEqual({
        metric: 'sleep_timing',
        source: 'oura',
        time: new Date('2025-01-02T07:00:00Z'),
        value: 70,
      })
      expect(points).toContainEqual({
        metric: 'sleep_deep_score',
        source: 'oura',
        time: new Date('2025-01-02T07:00:00Z'),
        value: 85,
      })
      expect(points).toContainEqual({
        metric: 'sleep_rem_score',
        source: 'oura',
        time: new Date('2025-01-02T07:00:00Z'),
        value: 80,
      })
      expect(points).toContainEqual({
        metric: 'sleep_total_score',
        source: 'oura',
        time: new Date('2025-01-02T07:00:00Z'),
        value: 88,
      })
    })

    test('skips a null score and null contributors without throwing, and writes the raw record after the points', async () => {
      const data = [
        {
          contributors: { deep_sleep: null, efficiency: 90, rem_sleep: null },
          id: 'sl-null',
          score: null,
          timestamp: '2025-01-04T07:00:00Z',
        },
        { id: 'sl-bad-time', score: 70, timestamp: 'not a time' },
      ]

      await processOuraData(user, 'dailySleep', data)

      expect(db.insertTimeSeries).toHaveBeenCalledWith(user, [
        { metric: 'sleep_efficiency', source: 'oura', time: new Date('2025-01-04T07:00:00Z'), value: 90 },
      ])
      expect(db.insertRawRecord).toHaveBeenCalledTimes(1)
      expect(
        writeOrder({ insertRawRecord: db.insertRawRecord, insertTimeSeries: db.insertTimeSeries }),
      ).toEqual(['insertTimeSeries', 'insertRawRecord'])
    })

    test('handles missing contributors gracefully', async () => {
      const data = [
        {
          id: 'sl-3',
          score: 78,
          timestamp: '2025-01-03T07:00:00Z',
          // no contributors field
        },
      ]

      await processOuraData(user, 'dailySleep', data)

      expect(db.insertTimeSeries).toHaveBeenCalledWith(user, [
        {
          metric: 'sleep_score',
          source: 'oura',
          time: new Date('2025-01-03T07:00:00Z'),
          value: 78,
        },
      ])
    })
  })

  describe('nulls in the other daily records', () => {
    test.each([
      ['dailyReadiness', { id: 'rd', score: null, timestamp: '2025-01-01T06:00:00Z' }],
      ['dailyCardiovascularAge', { day: '2025-01-01', id: 'cv', vascular_age: null }],
      ['dailyResilience', { day: '2025-01-01', id: 'rs', level: null }],
      ['dailyActivity', { day: '2025-01-01', id: 'da', score: null, steps: null, timestamp: null }],
      ['dailySpo2', { day: '2025-01-01', id: 'sp', spo2_percentage: null }],
      ['dailyStress', { day: '2025-01-01', id: 'st', recovery_high: null, stress_high: null }],
    ] as [OuraDataType, Record<string, unknown>][])(
      '%s writes no point for a null value',
      async (type, record) => {
        await processOuraData(user, type, [record])

        expect(db.insertTimeSeries).not.toHaveBeenCalled()
        expect(writeCumulativeImport).not.toHaveBeenCalled()
        expect(db.insertRawRecord).toHaveBeenCalledTimes(1)
      },
    )
  })

  describe('dailyActivity', () => {
    test('writes the activity score, the steps through the cumulative import path, and the raw record last', async () => {
      const data = [
        {
          active_calories: 500,
          day: '2025-01-15',
          id: 'da-1',
          score: 81,
          steps: 9000,
          timestamp: '2025-01-15T04:00:00+01:00',
          total_calories: 2500,
        },
      ]

      await processOuraData(user, 'dailyActivity', data)

      expect(db.insertTimeSeries).toHaveBeenCalledWith(user, [
        { metric: 'activity_score', source: 'oura', time: new Date('2025-01-15T03:00:00Z'), value: 81 },
      ])
      expect(writeCumulativeImport).toHaveBeenCalledWith(
        user,
        'oura',
        [{ metric: 'steps', source: 'oura', time: new Date('2025-01-14T23:00:00Z'), value: 9000 }],
        'Europe/Stockholm',
        { replace_own_days: ['2025-01-15'] },
      )
      expect(db.insertRawRecord).toHaveBeenCalledWith(user, {
        data: data[0],
        external_id: 'da-1',
        record_type: 'daily_activity',
        recorded_at: new Date('2025-01-15T03:00:00Z'),
        source: 'oura',
      })
      expect(
        writeOrder({
          insertRawRecord: db.insertRawRecord,
          insertTimeSeries: db.insertTimeSeries,
          writeCumulativeImport,
        }),
      ).toEqual(['insertTimeSeries', 'writeCumulativeImport', 'insertRawRecord'])
    })

    test('names a record without an id by its type and day, and writes no steps of zero', async () => {
      await processOuraData(user, 'dailyActivity', [{ day: '2025-01-15', steps: 0 }])

      expect(writeCumulativeImport).not.toHaveBeenCalled()
      expect(db.insertRawRecord).toHaveBeenCalledWith(
        user,
        expect.objectContaining({
          external_id: 'daily_activity-2025-01-15',
          recorded_at: new Date('2025-01-15T00:00:00+01:00'),
        }),
      )
    })
  })

  describe('dailySpo2 and dailyStress', () => {
    test('SpO2 is the day average', async () => {
      await processOuraData(user, 'dailySpo2', [
        { breathing_disturbance_index: 3, day: '2025-01-15', id: 'sp-1', spo2_percentage: { average: 96.5 } },
      ])

      expect(db.insertTimeSeries).toHaveBeenCalledWith(user, [
        { metric: 'spo2', source: 'oura', time: new Date('2025-01-15T00:00:00+01:00'), value: 96.5 },
      ])
      expect(db.insertRawRecord).toHaveBeenCalledWith(
        user,
        expect.objectContaining({ external_id: 'sp-1', record_type: 'daily_spo2' }),
      )
    })

    test('stress writes the seconds in high stress and high recovery', async () => {
      await processOuraData(user, 'dailyStress', [
        { day: '2025-01-15', day_summary: 'normal', id: 'st-1', recovery_high: 3600, stress_high: 1800 },
      ])

      const localDayStart = new Date('2025-01-15T00:00:00+01:00')
      const points = [
        { metric: 'stress_high_sec', source: 'oura', time: localDayStart, value: 1800 },
        { metric: 'recovery_high_sec', source: 'oura', time: localDayStart, value: 3600 },
      ]
      expect(db.insertTimeSeries).toHaveBeenCalledWith(user, points)
      const utcMidnight = new Date('2025-01-15T00:00:00Z')
      expect(db.softDeleteTimeSeriesInWindows).toHaveBeenCalledWith(
        user,
        'oura',
        [
          { end: utcMidnight, metric: 'stress_high_sec', start: utcMidnight },
          { end: utcMidnight, metric: 'recovery_high_sec', start: utcMidnight },
        ],
        points,
      )
      expect(db.insertRawRecord).toHaveBeenCalledWith(
        user,
        expect.objectContaining({ external_id: 'st-1', record_type: 'daily_stress' }),
      )
    })
  })

  describe('heartRate', () => {
    test('writes every sample as an oura heart rate point and no raw record', async () => {
      await processOuraData(user, 'heartRate', [
        { bpm: 61, source: 'awake', timestamp: '2025-01-15T10:00:00+00:00' },
        { bpm: 55, source: 'sleep', timestamp: '2025-01-15T02:00:00+00:00' },
        { bpm: 120, source: 'workout', timestamp: '2025-01-15T17:00:00+00:00' },
        { bpm: null, source: 'live', timestamp: '2025-01-15T18:00:00+00:00' },
      ])

      expect(db.insertTimeSeries).toHaveBeenCalledWith(user, [
        { metric: 'heart_rate', source: 'oura', time: new Date('2025-01-15T10:00:00Z'), value: 61 },
        { metric: 'heart_rate', source: 'oura', time: new Date('2025-01-15T02:00:00Z'), value: 55 },
        { metric: 'heart_rate', source: 'oura', time: new Date('2025-01-15T17:00:00Z'), value: 120 },
      ])
      expect(db.insertRawRecord).not.toHaveBeenCalled()
    })

    test('inserts a large page in batches', async () => {
      const rows = Array.from({ length: 12_000 }, (_, i) => ({
        bpm: 60,
        source: 'awake',
        timestamp: new Date(Date.UTC(2025, 0, 1) + i * 60_000).toISOString(),
      }))

      await processOuraData(user, 'heartRate', rows)

      expect(vi.mocked(db.insertTimeSeries).mock.calls.map(([, points]) => points.length)).toEqual([
        5000, 5000, 2000,
      ])
    })
  })

  describe('workouts', () => {
    const workout = (overrides: Record<string, unknown> = {}) => ({
      activity: 'cycling',
      calories: 300,
      day: '2025-01-15',
      distance: 12000,
      end_datetime: '2025-01-15T18:00:00+01:00',
      id: 'wo-1',
      intensity: 'moderate',
      label: null,
      source: 'confirmed',
      start_datetime: '2025-01-15T17:00:00+01:00',
      ...overrides,
    })

    test('becomes an exercise activity under its Oura id, the raw record written last', async () => {
      await processOuraData(user, 'workouts', [workout({ label: 'Commute' })])

      expect(db.resolveOrCreateActivityType).toHaveBeenCalledWith(user, 'biking', 'exercise')
      expect(db.insertActivity).toHaveBeenCalledWith(user, {
        activity_type: 'biking',
        data: { calories: 300, distance: 12000, intensity: 'moderate', oura_source: 'confirmed' },
        end_time: new Date('2025-01-15T17:00:00Z'),
        external_id: 'wo-1',
        source: 'oura',
        start_time: new Date('2025-01-15T16:00:00Z'),
        title: 'Commute',
      })
      expect(db.insertRawRecord).toHaveBeenCalledWith(user, {
        data: workout({ label: 'Commute' }),
        external_id: 'wo-1',
        record_type: 'workout',
        recorded_at: new Date('2025-01-15T16:00:00Z'),
        source: 'oura',
      })
      expect(writeOrder({ insertActivity: db.insertActivity, insertRawRecord: db.insertRawRecord })).toEqual([
        'insertActivity',
        'insertRawRecord',
      ])
    })

    test('leaves nulls out of the data and names an unmapped activity in snake_case', async () => {
      await processOuraData(user, 'workouts', [
        workout({ activity: 'stairClimbing', calories: null, distance: null }),
      ])

      expect(db.resolveOrCreateActivityType).toHaveBeenCalledWith(user, 'stair_climbing', 'exercise')
      expect(db.insertActivity).toHaveBeenCalledWith(
        user,
        expect.objectContaining({
          data: { intensity: 'moderate', oura_source: 'confirmed' },
          title: undefined,
        }),
      )
    })

    test('skips a zero-length workout', async () => {
      await processOuraData(user, 'workouts', [workout({ end_datetime: '2025-01-15T17:00:00+01:00' })])

      expect(db.insertActivity).not.toHaveBeenCalled()
    })

    test('one failing workout does not stop the others, and is thrown after them without its raw record', async () => {
      vi.mocked(db.insertActivity).mockRejectedValueOnce(new Error('boom'))

      await expect(
        processOuraData(user, 'workouts', [workout({ id: 'wo-bad' }), workout({ id: 'wo-good' })]),
      ).rejects.toThrow('boom')

      expect(db.insertActivity).toHaveBeenCalledTimes(2)
      expect(vi.mocked(db.insertRawRecord).mock.calls.map(([, raw]) => raw.external_id)).toEqual(['wo-good'])
    })
  })

  describe('sessions', () => {
    test('processes meditation session data', async () => {
      // Data is pre-transformed by oura.ts getSessions()
      const data = [
        {
          endTime: new Date('2025-01-01T10:30:00Z'),
          heartRate: { interval: 5, items: [60, 62, 58] },
          hrv: { interval: 5, items: [50, 55] },
          id: 'sess-1',
          mood: 'good',
          motion: { interval: 5, items: [1, 0, 2] },
          startTime: new Date('2025-01-01T10:00:00Z'),
          type: 'meditation',
        },
      ]

      await processOuraData(user, 'sessions', data)

      expect(db.insertRawRecord).toHaveBeenCalledWith(user, {
        data: data[0],
        external_id: 'sess-1',
        record_type: 'session',
        recorded_at: new Date('2025-01-01T10:00:00Z'),
        source: 'oura',
      })

      expect(db.insertActivity).toHaveBeenCalledWith(user, {
        activity_type: 'meditation',
        data: {
          heartRate: data[0].heartRate,
          hrv: data[0].hrv,
          mood: 'good',
          motion: data[0].motion,
          sessionType: 'meditation',
        },
        end_time: new Date('2025-01-01T10:30:00Z'),
        source: 'oura',
        start_time: new Date('2025-01-01T10:00:00Z'),
        title: 'meditation',
      })
    })

    test('extracts heart rate samples to time series', async () => {
      const data = [
        {
          endTime: new Date('2025-01-01T10:00:15Z'),
          heartRate: { interval: 5, items: [60, 62, 58] },
          hrv: undefined,
          id: 'sess-hr',
          mood: 'good',
          motion: undefined,
          startTime: new Date('2025-01-01T10:00:00Z'),
          type: 'meditation',
        },
      ]

      await processOuraData(user, 'sessions', data)

      expect(db.insertTimeSeries).toHaveBeenCalledWith(user, [
        { metric: 'heart_rate', source: 'oura', time: new Date('2025-01-01T10:00:00Z'), value: 60 },
        { metric: 'heart_rate', source: 'oura', time: new Date('2025-01-01T10:00:05Z'), value: 62 },
        { metric: 'heart_rate', source: 'oura', time: new Date('2025-01-01T10:00:10Z'), value: 58 },
      ])
    })

    test('extracts HRV samples to time series', async () => {
      const data = [
        {
          endTime: new Date('2025-01-01T10:00:10Z'),
          heartRate: undefined,
          hrv: { interval: 5, items: [50, 55] },
          id: 'sess-hrv',
          mood: 'good',
          motion: undefined,
          startTime: new Date('2025-01-01T10:00:00Z'),
          type: 'meditation',
        },
      ]

      await processOuraData(user, 'sessions', data)

      expect(db.insertTimeSeries).toHaveBeenCalledWith(user, [
        { metric: 'hrv_rmssd', source: 'oura', time: new Date('2025-01-01T10:00:00Z'), value: 50 },
        { metric: 'hrv_rmssd', source: 'oura', time: new Date('2025-01-01T10:00:05Z'), value: 55 },
      ])
    })

    test('extracts both HR and HRV samples together', async () => {
      const data = [
        {
          endTime: new Date('2025-01-01T10:00:10Z'),
          heartRate: { interval: 5, items: [60, 62] },
          hrv: { interval: 5, items: [50, 55] },
          id: 'sess-both',
          mood: 'good',
          motion: undefined,
          startTime: new Date('2025-01-01T10:00:00Z'),
          type: 'meditation',
        },
      ]

      await processOuraData(user, 'sessions', data)

      expect(db.insertTimeSeries).toHaveBeenCalledWith(user, [
        { metric: 'heart_rate', source: 'oura', time: new Date('2025-01-01T10:00:00Z'), value: 60 },
        { metric: 'heart_rate', source: 'oura', time: new Date('2025-01-01T10:00:05Z'), value: 62 },
        { metric: 'hrv_rmssd', source: 'oura', time: new Date('2025-01-01T10:00:00Z'), value: 50 },
        { metric: 'hrv_rmssd', source: 'oura', time: new Date('2025-01-01T10:00:05Z'), value: 55 },
      ])
    })

    test('skips null values in HR and HRV samples', async () => {
      const data = [
        {
          endTime: new Date('2025-01-01T10:00:15Z'),
          heartRate: { interval: 5, items: [60, null, 58] },
          hrv: { interval: 5, items: [null, 55, null] },
          id: 'sess-nulls',
          mood: 'good',
          motion: undefined,
          startTime: new Date('2025-01-01T10:00:00Z'),
          type: 'meditation',
        },
      ]

      await processOuraData(user, 'sessions', data)

      expect(db.insertTimeSeries).toHaveBeenCalledWith(user, [
        { metric: 'heart_rate', source: 'oura', time: new Date('2025-01-01T10:00:00Z'), value: 60 },
        { metric: 'heart_rate', source: 'oura', time: new Date('2025-01-01T10:00:10Z'), value: 58 },
        { metric: 'hrv_rmssd', source: 'oura', time: new Date('2025-01-01T10:00:05Z'), value: 55 },
      ])
    })

    test('does not call insertTimeSeries when no HR/HRV data', async () => {
      const data = [
        {
          endTime: new Date('2025-01-01T10:30:00Z'),
          heartRate: undefined,
          hrv: undefined,
          id: 'sess-no-data',
          mood: 'good',
          motion: undefined,
          startTime: new Date('2025-01-01T10:00:00Z'),
          type: 'meditation',
        },
      ]

      await processOuraData(user, 'sessions', data)

      expect(db.insertTimeSeries).not.toHaveBeenCalled()
    })
  })

  describe('sleep', () => {
    const makeSleepRecord = (overrides: Record<string, unknown> = {}) => ({
      average_heart_rate: 55,
      average_hrv: 45,
      bedtime_end: '2025-01-16T07:00:00Z',
      bedtime_start: '2025-01-15T23:00:00Z',
      day: '2025-01-15',
      heart_rate: null,
      heart_rate_variability: null,
      id: 'sleep-1',
      lowest_heart_rate: 48,
      readiness_score_delta: null,
      sleep_phase_5_min: '1122334',
      type: 'long_sleep',
      ...overrides,
    })

    test('processes long_sleep as sleep activity', async () => {
      await processOuraData(user, 'sleep', [makeSleepRecord()])

      expect(db.insertRawRecord).toHaveBeenCalledWith(user, {
        data: expect.objectContaining({ id: 'sleep-1', type: 'long_sleep' }),
        external_id: 'sleep-1',
        record_type: 'sleep',
        recorded_at: new Date('2025-01-15T23:00:00Z'),
        source: 'oura',
      })

      expect(db.insertActivity).toHaveBeenCalledWith(user, {
        activity_type: 'sleep',
        data: expect.objectContaining({
          averageHeartRate: 55,
          averageHrv: 45,
          lowestHeartRate: 48,
          ouraType: 'long_sleep',
          stages: expect.arrayContaining([
            expect.objectContaining({ stage: 5 }), // deep
          ]),
        }),
        end_time: new Date('2025-01-16T07:00:00Z'),
        source: 'oura',
        start_time: new Date('2025-01-15T23:00:00Z'),
        title: 'Sleep',
      })
    })

    test('processes short sleep with >= 15 min of sleep stages as nap', async () => {
      // Oura phases: '4422244' → awake, awake, light, light, light, awake, awake
      // = 3 light epochs × 5 min = 15 min of actual sleep → qualifies as nap
      await processOuraData(user, 'sleep', [
        makeSleepRecord({ id: 'nap-1', sleep_phase_5_min: '4422244', type: 'sleep' }),
      ])

      expect(db.insertActivity).toHaveBeenCalledWith(
        user,
        expect.objectContaining({
          activity_type: 'nap',
          title: 'Nap',
        }),
      )
    })

    test('processes short sleep with < 15 min of sleep stages as rest', async () => {
      // Oura phases: '44124' → awake, awake, deep, light, awake
      // = 2 sleep epochs × 5 min = 10 min of actual sleep → classified as rest
      await processOuraData(user, 'sleep', [
        makeSleepRecord({ id: 'rest-short-1', sleep_phase_5_min: '44124', type: 'sleep' }),
      ])

      expect(db.insertActivity).toHaveBeenCalledWith(
        user,
        expect.objectContaining({
          activity_type: 'rest',
          title: 'Rest',
        }),
      )
    })

    test('processes rest as meditation activity', async () => {
      await processOuraData(user, 'sleep', [makeSleepRecord({ id: 'rest-1', type: 'rest' })])

      expect(db.insertActivity).toHaveBeenCalledWith(
        user,
        expect.objectContaining({
          activity_type: 'meditation',
          title: 'Rest',
        }),
      )
    })

    test('converts sleep phases to HC stage format', async () => {
      // '12' → deep(5) then light(4), each 5 min
      await processOuraData(user, 'sleep', [makeSleepRecord({ sleep_phase_5_min: '12' })])

      const activityCall = vi.mocked(db.insertActivity).mock.calls[0]!
      const data = activityCall[1].data as { stages: Array<{ stage: number }> }
      expect(data.stages).toEqual([
        {
          endTime: '2025-01-15T23:05:00.000Z',
          stage: 5,
          startTime: '2025-01-15T23:00:00.000Z',
        },
        {
          endTime: '2025-01-15T23:10:00.000Z',
          stage: 4,
          startTime: '2025-01-15T23:05:00.000Z',
        },
      ])
    })

    test('handles null sleep phases gracefully', async () => {
      await processOuraData(user, 'sleep', [makeSleepRecord({ sleep_phase_5_min: null })])

      const activityCall = vi.mocked(db.insertActivity).mock.calls[0]!
      const data = activityCall[1].data as { stages: unknown[] }
      expect(data.stages).toEqual([])
    })

    test('extracts HR interval data to time series', async () => {
      await processOuraData(user, 'sleep', [
        makeSleepRecord({
          heart_rate: { interval: 300, items: [55, 52, null, 50] },
        }),
      ])

      expect(db.insertTimeSeries).toHaveBeenCalledWith(
        user,
        expect.arrayContaining([
          { metric: 'heart_rate', source: 'oura', time: new Date('2025-01-15T23:00:00Z'), value: 55 },
          { metric: 'heart_rate', source: 'oura', time: new Date('2025-01-15T23:05:00Z'), value: 52 },
          { metric: 'heart_rate', source: 'oura', time: new Date('2025-01-15T23:15:00Z'), value: 50 },
        ]),
      )
    })

    test('extracts HRV from the hrv sample, each series from its own start time', async () => {
      await processOuraData(user, 'sleep', [
        makeSleepRecord({
          heart_rate: { interval: 300, items: [60], timestamp: '2025-01-15T23:02:00+00:00' },
          hrv: { interval: 300, items: [45, null, 50], timestamp: '2025-01-15T23:05:00+00:00' },
        }),
      ])

      expect(db.insertTimeSeries).toHaveBeenCalledWith(user, [
        { metric: 'heart_rate', source: 'oura', time: new Date('2025-01-15T23:02:00Z'), value: 60 },
        { metric: 'hrv_rmssd', source: 'oura', time: new Date('2025-01-15T23:05:00Z'), value: 45 },
        { metric: 'hrv_rmssd', source: 'oura', time: new Date('2025-01-15T23:15:00Z'), value: 50 },
      ])
    })

    test('writes the activity and its series before the raw record', async () => {
      await processOuraData(user, 'sleep', [makeSleepRecord({ hrv: { interval: 300, items: [45] } })])

      expect(
        writeOrder({
          insertActivity: db.insertActivity,
          insertRawRecord: db.insertRawRecord,
          insertTimeSeries: db.insertTimeSeries,
        }),
      ).toEqual(['insertActivity', 'insertTimeSeries', 'insertRawRecord'])
    })

    test('a deleted period is no sleep: the earlier activity is soft-deleted', async () => {
      await processOuraData(user, 'sleep', [makeSleepRecord({ type: 'deleted' })])

      expect(db.insertActivity).not.toHaveBeenCalled()
      expect(db.softDeleteSourceActivitiesAt).toHaveBeenCalledWith(
        user,
        'oura',
        new Date('2025-01-15T23:00:00Z'),
        ['sleep', 'nap', 'rest', 'meditation'],
      )
      expect(db.insertRawRecord).toHaveBeenCalledWith(
        user,
        expect.objectContaining({ external_id: 'sleep-1', record_type: 'sleep' }),
      )
    })

    test('still reads HRV from records stored in the older heart_rate_variability shape', async () => {
      await processOuraData(user, 'sleep', [
        makeSleepRecord({
          heart_rate_variability: { interval: 300, items: [45, 50] },
        }),
      ])

      expect(db.insertTimeSeries).toHaveBeenCalledWith(
        user,
        expect.arrayContaining([
          { metric: 'hrv_rmssd', source: 'oura', time: new Date('2025-01-15T23:00:00Z'), value: 45 },
          { metric: 'hrv_rmssd', source: 'oura', time: new Date('2025-01-15T23:05:00Z'), value: 50 },
        ]),
      )
    })

    test('does not call insertTimeSeries when no HR/HRV data', async () => {
      await processOuraData(user, 'sleep', [makeSleepRecord()])

      expect(db.insertTimeSeries).not.toHaveBeenCalled()
    })
  })

  describe('tags', () => {
    test('processes tag data with custom name', async () => {
      // Data is pre-transformed by oura.ts getTags() which returns DB Tag type (snake_case)
      const data = [
        {
          end_time: new Date('2025-01-01T08:05:00Z'),
          external_id: 'tag-1',
          source: 'oura' as const,
          start_time: new Date('2025-01-01T08:00:00Z'),
          tag: 'Morning Coffee',
        },
      ]

      await processOuraData(user, 'tags', data)

      expect(db.insertRawRecord).toHaveBeenCalledWith(user, {
        data: data[0],
        external_id: 'tag-1',
        record_type: 'enhanced_tag',
        recorded_at: new Date('2025-01-01T08:00:00Z'),
        source: 'oura',
      })

      expect(db.resolveOrCreateActivityType).toHaveBeenCalledWith(user, 'Morning Coffee')
      expect(db.insertActivity).toHaveBeenCalledWith(
        user,
        expect.objectContaining({
          activity_type: 'morning_coffee',
          external_id: 'tag-1',
          source: 'oura',
        }),
      )
    })

    test('processes tag data without end_time', async () => {
      // Data is pre-transformed by oura.ts getTags() which returns DB Tag type (snake_case)
      const data = [
        {
          end_time: undefined,
          external_id: 'tag-2',
          source: 'oura' as const,
          start_time: new Date('2025-01-01T14:00:00Z'),
          tag: 'stress_high',
        },
      ]

      await processOuraData(user, 'tags', data)

      expect(db.insertActivity).toHaveBeenCalledWith(
        user,
        expect.objectContaining({ activity_type: 'stress_high', external_id: 'tag-2' }),
      )
    })

    test('handles tag with unknown type', async () => {
      // Data is pre-transformed by oura.ts getTags() - 'unknown' is set by oura.ts when tag_type_code is null
      const data = [
        {
          end_time: undefined,
          external_id: 'tag-3',
          source: 'oura' as const,
          start_time: new Date('2025-01-01T14:00:00Z'),
          tag: 'unknown',
        },
      ]

      await processOuraData(user, 'tags', data)

      expect(db.insertActivity).toHaveBeenCalledWith(
        user,
        expect.objectContaining({ activity_type: 'unknown', external_id: 'tag-3' }),
      )
    })

    test('upserts synced note when tag has a comment', async () => {
      const data = [
        {
          comment: 'Felt great after this',
          end_time: new Date('2025-01-01T08:05:00Z'),
          external_id: 'tag-4',
          source: 'oura' as const,
          start_time: new Date('2025-01-01T08:00:00Z'),
          tag: 'Morning Coffee',
        },
      ]

      await processOuraData(user, 'tags', data)

      expect(db.upsertSyncedNote).toHaveBeenCalledWith(
        user,
        'activity',
        'activity-uuid-123',
        'oura',
        'Felt great after this',
        new Date('2025-01-01T08:00:00Z'),
        new Date('2025-01-01T08:05:00Z'),
      )
    })

    test('lands a bare known Oura code on its built-in type with the field value', async () => {
      const data = [
        {
          end_time: undefined,
          external_id: 'tag-6',
          source: 'oura' as const,
          start_time: new Date('2025-01-01T20:00:00Z'),
          tag: 'tag_generic_beer',
          tag_from_code: true,
          tag_key: 'tag_generic_beer',
        },
      ]

      await processOuraData(user, 'tags', data)

      expect(db.ensureActivityType).toHaveBeenCalledWith(user, 'alcohol', expect.anything())
      expect(db.resolveOrCreateActivityType).not.toHaveBeenCalled()
      expect(db.insertActivity).toHaveBeenCalledWith(
        user,
        expect.objectContaining({
          activity_type: 'alcohol',
          data: { kind: 'beer', tag_key: 'tag_generic_beer' },
          external_id: 'tag-6',
        }),
      )
    })

    test('calls upsertSyncedNote with undefined when tag has no comment', async () => {
      const data = [
        {
          end_time: new Date('2025-01-01T08:05:00Z'),
          external_id: 'tag-5',
          source: 'oura' as const,
          start_time: new Date('2025-01-01T08:00:00Z'),
          tag: 'Morning Coffee',
        },
      ]

      await processOuraData(user, 'tags', data)

      expect(db.upsertSyncedNote).toHaveBeenCalledWith(
        user,
        'activity',
        'activity-uuid-123',
        'oura',
        undefined,
        new Date('2025-01-01T08:00:00Z'),
        new Date('2025-01-01T08:05:00Z'),
      )
    })
  })
})

describe('syncOuraDataType', () => {
  const user = 'testuser'
  const accessToken = 'test-token'

  type PageHandler = (records: unknown[]) => Promise<void>

  /** A client whose collections answer `pages`, a call of the handler each. */
  const createMockOura = (pages: unknown[][] = []) => ({
    forEachHeartRatePage: vi.fn(async (_s: Date, _e: Date, _t: string, onPage: PageHandler) => {
      for (const page of pages) await onPage(page)
    }),
    forEachPage: vi.fn(
      async (_type: OuraDataType, _s: Date, _e: Date, _t: string, onPage: PageHandler, _o?: unknown) => {
        for (const page of pages) await onPage(page)
      },
    ),
    getAccessToken: vi.fn().mockResolvedValue(accessToken),
  })

  const done = (dataType: OuraDataType, extra: Record<string, unknown> = {}) => ({
    data_type: dataType,
    history_version: OURA_HISTORY_VERSION,
    last_sync_time: new Date('2025-01-14T10:00:00Z'),
    provider: 'oura',
    status: 'idle' as const,
    ...extra,
  })

  beforeEach(() => {
    vi.clearAllMocks()
    vi.useFakeTimers()
    vi.setSystemTime(new Date('2025-01-15T12:00:00Z'))
  })

  test('incremental sync uses 2-day overlap from last_sync_time', async () => {
    vi.mocked(db.getSyncState).mockResolvedValue(done('dailyReadiness'))

    const mockOura = createMockOura()
    await syncOuraDataType(user, mockOura as never, 'dailyReadiness', accessToken)

    expect(mockOura.forEachPage).toHaveBeenCalledWith(
      'dailyReadiness',
      new Date('2025-01-12T10:00:00Z'),
      new Date('2025-01-15T12:00:00Z'),
      accessToken,
      expect.any(Function),
      { tagMappings: undefined },
    )
    expect(db.setSyncHistory).not.toHaveBeenCalled()
  })

  test('full resync uses 90-day history once the history pass is done', async () => {
    vi.mocked(db.getSyncState).mockResolvedValue(done('dailyReadiness'))

    const mockOura = createMockOura()
    await syncOuraDataType(user, mockOura as never, 'dailyReadiness', accessToken, {
      fullResync: true,
    })

    expect(mockOura.forEachPage.mock.calls[0][1]).toEqual(new Date('2024-10-17T12:00:00Z'))
  })

  test.each([
    ['no sync state', null],
    ['a state from before the history pass', { ...done('dailyReadiness'), history_version: undefined }],
    ['a state of an older history version', done('dailyReadiness', { history_version: 0 })],
  ])(
    'with %s, runs the history pass from 2015 and records the version when it finishes',
    async (_, state) => {
      vi.mocked(db.getSyncState).mockResolvedValue(state)

      const mockOura = createMockOura()
      mockOura.forEachPage.mockImplementationOnce(async (_type, _s, _e, _t, onPage) => {
        await onPage([{ id: 'rd-1', score: 80, timestamp: '2016-03-01T06:00:00Z' }])
      })
      const result = await syncOuraDataType(user, mockOura as never, 'dailyReadiness', accessToken, {
        fullResync: true,
        startDate: new Date('2024-12-01T00:00:00Z'),
      })

      expect(result).toEqual({ data_type: 'dailyReadiness', records_processed: 1, status: 'success' })
      expect(mockOura.forEachPage.mock.calls[0].slice(1, 3)).toEqual([
        new Date('2024-01-16T12:00:00Z'),
        new Date('2025-01-15T12:00:00Z'),
      ])
      expect(mockOura.forEachPage.mock.calls.at(-1)?.[1]).toEqual(OURA_HISTORY_START)
      expect(db.upsertSyncState).toHaveBeenCalledWith(
        user,
        expect.objectContaining({ status: 'syncing', sync_start_date: OURA_HISTORY_START }),
      )
      expect(db.insertTimeSeries).toHaveBeenCalled()
      expect(db.setSyncHistory).toHaveBeenCalledWith(user, 'oura', 'dailyReadiness', {
        cursor: null,
        version: OURA_HISTORY_VERSION,
      })
    },
  )

  test('a 429 in the middle of the history pass leaves the version unset and keeps the rate-limit state', async () => {
    vi.mocked(db.getSyncState).mockResolvedValue(null)
    const mockOura = createMockOura()
    mockOura.forEachPage.mockImplementation(async (_type, _s, _e, _t, onPage) => {
      await onPage([{ id: 'rd-1', score: 80, timestamp: '2016-03-01T06:00:00Z' }])
      throw Object.assign(new Error('429'), { response: { headers: { 'retry-after': '120' }, status: 429 } })
    })

    const result = await syncOuraDataType(user, mockOura as never, 'dailyReadiness', accessToken)

    expect(result).toMatchObject({ retry_after: new Date('2025-01-15T12:02:00Z'), status: 'rate_limited' })
    expect(db.setSyncHistory).not.toHaveBeenCalled()
    expect(db.upsertSyncState).toHaveBeenLastCalledWith(user, {
      data_type: 'dailyReadiness',
      error_message: 'Rate limited by Oura API',
      provider: 'oura',
      retry_after: new Date('2025-01-15T12:02:00Z'),
      status: 'rate_limited',
    })
  })

  test.each([401, 403])('a %s ends the data type in error with the reconnect message', async (status) => {
    vi.mocked(db.getSyncState).mockResolvedValue(done('dailyStress'))
    const mockOura = createMockOura()
    mockOura.forEachPage.mockRejectedValue(Object.assign(new Error('nope'), { response: { status } }))

    const result = await syncOuraDataType(user, mockOura as never, 'dailyStress', accessToken)

    expect(result).toEqual({
      data_type: 'dailyStress',
      error: OURA_FORBIDDEN_MESSAGE,
      records_processed: 0,
      status: 'error',
    })
    expect(db.upsertSyncState).toHaveBeenLastCalledWith(user, {
      data_type: 'dailyStress',
      error_message: OURA_FORBIDDEN_MESSAGE,
      provider: 'oura',
      status: 'error',
    })
  })

  test('skips a history pass marked as running in the last minutes, and one already running here', async () => {
    vi.mocked(db.getSyncState).mockResolvedValue({
      data_type: 'sleep',
      provider: 'oura',
      status: 'syncing',
      updated_at: new Date('2025-01-15T11:55:00Z'),
    })
    const mockOura = createMockOura()

    expect(await syncOuraDataType(user, mockOura as never, 'sleep', accessToken)).toMatchObject({
      status: 'skipped',
    })
    expect(mockOura.forEachPage).not.toHaveBeenCalled()

    vi.mocked(db.getSyncState).mockResolvedValue(null)
    let release = () => {}
    mockOura.forEachPage.mockImplementationOnce(
      () =>
        new Promise<void>((resolve) => {
          release = resolve
        }),
    )
    const first = syncOuraDataType(user, mockOura as never, 'sleep', accessToken)
    await vi.waitFor(() => expect(mockOura.forEachPage).toHaveBeenCalledTimes(1))
    expect(await syncOuraDataType(user, mockOura as never, 'sleep', accessToken)).toMatchObject({
      status: 'skipped',
    })
    release()
    expect(await first).toMatchObject({ status: 'success' })
  })

  test('triggers the calorie computation for the span of each page of sleep periods', async () => {
    vi.mocked(db.getSyncState).mockResolvedValue(null)
    const sleep = (id: string, start: string, end: string) => ({
      bedtime_end: end,
      bedtime_start: start,
      heart_rate: null,
      id,
      sleep_phase_5_min: null,
      type: 'long_sleep',
    })
    const mockOura = createMockOura()
    mockOura.forEachPage.mockImplementationOnce(async (_type, _s, _e, _t, onPage) => {
      await onPage([sleep('a', '2016-01-01T23:00:00Z', '2016-01-02T07:00:00Z')])
      await onPage([sleep('b', '2024-01-01T23:00:00Z', '2024-01-02T07:00:00Z')])
    })

    await syncOuraDataType(user, mockOura as never, 'sleep', accessToken)

    expect(vi.mocked(triggerCalorieComputation).mock.calls).toEqual([
      [user, new Date('2016-01-01T23:00:00Z'), new Date('2016-01-02T07:00:00Z')],
      [user, new Date('2024-01-01T23:00:00Z'), new Date('2024-01-02T07:00:00Z')],
    ])
  })

  test('skips sync when rate limited', async () => {
    vi.mocked(db.getSyncState).mockResolvedValue({
      data_type: 'dailyReadiness',
      provider: 'oura',
      retry_after: new Date('2025-01-15T13:00:00Z'),
      status: 'rate_limited',
    })

    const mockOura = createMockOura()
    const result = await syncOuraDataType(user, mockOura as never, 'dailyReadiness', accessToken)

    expect(result.status).toBe('skipped')
    expect(mockOura.forEachPage).not.toHaveBeenCalled()
  })

  test('updates sync state on success', async () => {
    vi.mocked(db.getSyncState).mockResolvedValue(done('dailySleep'))

    const mockOura = createMockOura([[{ id: 'sl-1', score: 85, timestamp: '2025-01-15T07:00:00Z' }]])

    const result = await syncOuraDataType(user, mockOura as never, 'dailySleep', accessToken)

    expect(result.status).toBe('success')
    expect(result.records_processed).toBe(1)

    // Should mark as syncing, then idle
    expect(db.upsertSyncState).toHaveBeenCalledTimes(2)
    expect(db.upsertSyncState).toHaveBeenCalledWith(user, expect.objectContaining({ status: 'syncing' }))
    expect(db.upsertSyncState).toHaveBeenCalledWith(
      user,
      expect.objectContaining({ last_sync_time: expect.any(Date), status: 'idle' }),
    )
  })

  describe('history in yearly windows', () => {
    const now = new Date('2025-01-15T12:00:00Z')
    const windowsBackFrom = (from: Date): [Date, Date][] => {
      const windows: [Date, Date][] = []
      for (let cursor = from; cursor > OURA_HISTORY_START; ) {
        const start = new Date(
          Math.max(subDays(cursor, HISTORY_WINDOW_DAYS).getTime(), OURA_HISTORY_START.getTime()),
        )
        windows.push([start, cursor])
        cursor = start
      }
      return windows
    }
    const pageCalls = (mockOura: ReturnType<typeof createMockOura>) =>
      mockOura.forEachPage.mock.calls.map(([, s, e]) => [s, e])

    test('with the clock standing still, walks every year from now back to 2015 in one pass, newest first', async () => {
      vi.mocked(db.getSyncState).mockResolvedValue(null)
      const mockOura = createMockOura()

      const result = await syncOuraDataType(user, mockOura as never, 'dailySpo2', accessToken)

      const windows = windowsBackFrom(now)
      expect(windows.length).toBeGreaterThan(10)
      expect(result.status).toBe('success')
      expect(pageCalls(mockOura)).toEqual(windows)
      expect(vi.mocked(db.setSyncHistory).mock.calls).toEqual([
        ...windows.map(([start]) => [user, 'oura', 'dailySpo2', { cursor: start, version: null }]),
        [user, 'oura', 'dailySpo2', { cursor: null, version: OURA_HISTORY_VERSION }],
      ])
      expect(writeOrder({ setSyncHistory: db.setSyncHistory, upsertSyncState: db.upsertSyncState })).toEqual([
        'upsertSyncState',
        'setSyncHistory',
        'upsertSyncState',
        ...windows.slice(1).map(() => 'setSyncHistory'),
        'upsertSyncState',
        'setSyncHistory',
      ])
    })

    test('stops after the window during which the time budget ran out, keeping its cursor', async () => {
      vi.mocked(db.getSyncState).mockResolvedValue(null)
      const mockOura = createMockOura()
      mockOura.forEachPage
        .mockImplementationOnce(async () => {})
        .mockImplementationOnce(async () => {
          vi.setSystemTime(new Date(now.getTime() + HISTORY_PASS_BUDGET_MS))
        })

      const result = await syncOuraDataType(user, mockOura as never, 'dailySpo2', accessToken)

      const [first, second] = windowsBackFrom(now)
      expect(result.status).toBe('success')
      expect(pageCalls(mockOura)).toEqual([first, second])
      expect(vi.mocked(db.setSyncHistory).mock.calls).toEqual([
        [user, 'oura', 'dailySpo2', { cursor: first[0], version: null }],
        [user, 'oura', 'dailySpo2', { cursor: second[0], version: null }],
      ])
      expect(db.upsertSyncState).toHaveBeenLastCalledWith(user, {
        data_type: 'dailySpo2',
        last_sync_time: now,
        provider: 'oura',
        status: 'idle',
      })
    })

    test('a resumed walk reads the recent time first, then goes on from the cursor', async () => {
      const cursor = new Date('2023-01-16T12:00:00Z')
      vi.mocked(db.getSyncState).mockResolvedValue({
        data_type: 'dailySpo2',
        history_cursor: cursor,
        last_sync_time: new Date('2025-01-15T11:00:00Z'),
        provider: 'oura',
        status: 'idle',
        updated_at: new Date('2025-01-15T11:00:00Z'),
      })
      const mockOura = createMockOura()

      await syncOuraDataType(user, mockOura as never, 'dailySpo2', accessToken)

      expect(pageCalls(mockOura)).toEqual([
        [new Date('2025-01-13T11:00:00Z'), now],
        ...windowsBackFrom(cursor),
      ])
      expect(vi.mocked(db.setSyncHistory).mock.calls.at(-1)?.[3]).toEqual({
        cursor: null,
        version: OURA_HISTORY_VERSION,
      })
    })

    test('an error in a window keeps the cursor of the last finished one', async () => {
      vi.mocked(db.getSyncState).mockResolvedValue(null)
      const mockOura = createMockOura()
      mockOura.forEachPage
        .mockImplementationOnce(async () => {})
        .mockImplementationOnce(async () => {})
        .mockRejectedValueOnce(new Error('boom'))

      const result = await syncOuraDataType(user, mockOura as never, 'dailySpo2', accessToken)

      const [first, second] = windowsBackFrom(now)
      expect(result).toMatchObject({ error: 'boom', status: 'error' })
      expect(vi.mocked(db.setSyncHistory).mock.calls).toEqual([
        [user, 'oura', 'dailySpo2', { cursor: first[0], version: null }],
        [user, 'oura', 'dailySpo2', { cursor: second[0], version: null }],
      ])
      expect(db.upsertSyncState).toHaveBeenLastCalledWith(user, {
        data_type: 'dailySpo2',
        error_message: 'boom',
        provider: 'oura',
        status: 'error',
      })
    })
  })

  describe('heart rate history', () => {
    const othersDone = OURA_SYNC_ORDER.filter((type) => type !== 'heartRate').map((type) => done(type))

    beforeEach(() => {
      vi.mocked(db.getAllSyncStates).mockResolvedValue(othersDone)
    })

    test('waits for the other types: syncs its usual window while one of them still owes its history', async () => {
      vi.mocked(db.getSyncState).mockResolvedValue(null)
      vi.mocked(db.getAllSyncStates).mockResolvedValue(othersDone.filter((s) => s.data_type !== 'sleep'))
      vi.mocked(db.getEarliestRawRecordTime).mockResolvedValue(new Date('2019-05-01T00:00:00Z'))
      const mockOura = createMockOura()

      await syncOuraDataType(user, mockOura as never, 'heartRate', accessToken)

      expect(mockOura.forEachHeartRatePage.mock.calls.map(([s, e]) => [s, e])).toEqual([
        [new Date('2024-10-17T12:00:00Z'), new Date('2025-01-15T12:00:00Z')],
      ])
      expect(db.setSyncHistory).not.toHaveBeenCalled()
      vi.mocked(db.getEarliestRawRecordTime).mockResolvedValue(null)
    })

    test('does not wait for a type whose history pass failed', async () => {
      vi.mocked(db.getSyncState).mockResolvedValue(null)
      vi.mocked(db.getAllSyncStates).mockResolvedValue([
        ...othersDone.filter((s) => s.data_type !== 'dailySpo2'),
        { data_type: 'dailySpo2', provider: 'oura', status: 'error' },
      ])
      const mockOura = createMockOura()

      await syncOuraDataType(user, mockOura as never, 'heartRate', accessToken)

      expect(vi.mocked(db.setSyncHistory).mock.calls.at(-1)).toEqual([
        user,
        'oura',
        'heartRate',
        { cursor: null, version: OURA_HISTORY_VERSION },
      ])
    })

    test('walks back from now in 30-day windows to the oldest Oura data, saving how far it came', async () => {
      vi.mocked(db.getSyncState).mockResolvedValue(null)
      vi.mocked(db.getEarliestRawRecordTime).mockResolvedValueOnce(new Date('2024-11-20T00:00:00Z'))
      const mockOura = createMockOura()

      await syncOuraDataType(user, mockOura as never, 'heartRate', accessToken)

      expect(mockOura.forEachHeartRatePage.mock.calls.map(([s, e]) => [s, e])).toEqual([
        [new Date('2024-12-16T12:00:00Z'), new Date('2025-01-15T12:00:00Z')],
        [new Date('2024-11-20T00:00:00Z'), new Date('2024-12-16T12:00:00Z')],
      ])
      expect(vi.mocked(db.setSyncHistory).mock.calls).toEqual([
        [user, 'oura', 'heartRate', { cursor: new Date('2024-12-16T12:00:00Z'), version: null }],
        [user, 'oura', 'heartRate', { cursor: new Date('2024-11-20T00:00:00Z'), version: null }],
        [user, 'oura', 'heartRate', { cursor: null, version: OURA_HISTORY_VERSION }],
      ])
    })

    test('a resumed walk first reads the time since it last ran, then goes on from the stored cursor', async () => {
      vi.mocked(db.getSyncState).mockResolvedValue({
        data_type: 'heartRate',
        history_cursor: new Date('2024-12-01T00:00:00Z'),
        last_sync_time: new Date('2025-01-05T12:00:00Z'),
        provider: 'oura',
        status: 'error',
      })
      vi.mocked(db.getEarliestRawRecordTime).mockResolvedValueOnce(new Date('2024-11-20T00:00:00Z'))
      const mockOura = createMockOura()

      await syncOuraDataType(user, mockOura as never, 'heartRate', accessToken)

      expect(mockOura.forEachHeartRatePage.mock.calls.map(([s, e]) => [s, e])).toEqual([
        [new Date('2025-01-03T12:00:00Z'), new Date('2025-01-15T12:00:00Z')],
        [new Date('2024-11-20T00:00:00Z'), new Date('2024-12-01T00:00:00Z')],
      ])
    })

    test('a resumed walk that never recorded a sync reads from its cursor to now', async () => {
      vi.mocked(db.getSyncState).mockResolvedValue({
        data_type: 'heartRate',
        history_cursor: new Date('2024-12-01T00:00:00Z'),
        provider: 'oura',
        status: 'error',
      })
      vi.mocked(db.getEarliestRawRecordTime).mockResolvedValueOnce(new Date('2024-11-20T00:00:00Z'))
      const mockOura = createMockOura()

      await syncOuraDataType(user, mockOura as never, 'heartRate', accessToken)

      expect(mockOura.forEachHeartRatePage.mock.calls[0].slice(0, 2)).toEqual([
        new Date('2024-11-29T00:00:00Z'),
        new Date('2025-01-15T12:00:00Z'),
      ])
    })

    test('the recent time counts as synced even when the walk back then fails', async () => {
      vi.mocked(db.getSyncState).mockResolvedValue({
        data_type: 'heartRate',
        history_cursor: new Date('2024-12-01T00:00:00Z'),
        last_sync_time: new Date('2025-01-05T12:00:00Z'),
        provider: 'oura',
        status: 'error',
      })
      vi.mocked(db.getEarliestRawRecordTime).mockResolvedValueOnce(new Date('2024-11-20T00:00:00Z'))
      const mockOura = createMockOura()
      mockOura.forEachHeartRatePage.mockResolvedValueOnce(undefined).mockRejectedValueOnce(new Error('boom'))

      const result = await syncOuraDataType(user, mockOura as never, 'heartRate', accessToken)

      expect(result.status).toBe('error')
      expect(db.upsertSyncState).toHaveBeenCalledWith(user, {
        data_type: 'heartRate',
        last_sync_time: new Date('2025-01-15T12:00:00Z'),
        provider: 'oura',
        status: 'syncing',
      })
      expect(db.setSyncHistory).not.toHaveBeenCalled()
    })

    test('walks a few windows per sync and leaves the rest, with its cursor, for the next', async () => {
      vi.mocked(db.getSyncState).mockResolvedValue(null)
      vi.mocked(db.getEarliestRawRecordTime).mockResolvedValueOnce(new Date('2019-05-01T00:00:00Z'))
      const mockOura = createMockOura()

      const result = await syncOuraDataType(user, mockOura as never, 'heartRate', accessToken)

      expect(result.status).toBe('success')
      expect(mockOura.forEachHeartRatePage).toHaveBeenCalledTimes(HEART_RATE_HISTORY_WINDOWS_PER_PASS)
      expect(vi.mocked(db.setSyncHistory).mock.calls.at(-1)).toEqual([
        user,
        'oura',
        'heartRate',
        { cursor: new Date('2024-07-19T12:00:00Z'), version: null },
      ])
      expect(db.upsertSyncState).toHaveBeenCalledWith(user, {
        data_type: 'heartRate',
        last_sync_time: new Date('2025-01-15T12:00:00Z'),
        provider: 'oura',
        status: 'idle',
      })
    })

    test('reads 90 days back when there is no Oura data', async () => {
      vi.mocked(db.getSyncState).mockResolvedValue(null)
      const mockOura = createMockOura()

      await syncOuraDataType(user, mockOura as never, 'heartRate', accessToken)

      const calls = mockOura.forEachHeartRatePage.mock.calls.map(([s, e]) => [s, e])
      expect(calls[0]).toEqual([new Date('2024-12-16T12:00:00Z'), new Date('2025-01-15T12:00:00Z')])
      expect(calls.at(-1)?.[0]).toEqual(new Date('2024-10-17T12:00:00Z'))
    })

    test('never walks back past 2015', async () => {
      vi.mocked(db.getSyncState).mockResolvedValue({
        data_type: 'heartRate',
        history_cursor: new Date('2015-01-20T00:00:00Z'),
        last_sync_time: new Date('2025-01-15T11:00:00Z'),
        provider: 'oura',
        status: 'idle',
      })
      vi.mocked(db.getEarliestRawRecordTime).mockResolvedValueOnce(new Date('2010-01-01T00:00:00Z'))
      const mockOura = createMockOura()

      await syncOuraDataType(user, mockOura as never, 'heartRate', accessToken)

      expect(mockOura.forEachHeartRatePage.mock.calls.map(([s, e]) => [s, e]).at(-1)).toEqual([
        OURA_HISTORY_START,
        new Date('2015-01-20T00:00:00Z'),
      ])
      expect(vi.mocked(db.setSyncHistory).mock.calls.at(-1)?.[3]).toEqual({
        cursor: null,
        version: OURA_HISTORY_VERSION,
      })
    })

    test('syncs incrementally once its history is done', async () => {
      vi.mocked(db.getSyncState).mockResolvedValue(done('heartRate'))
      const mockOura = createMockOura([[{ bpm: 60, source: 'awake', timestamp: '2025-01-15T10:00:00Z' }]])

      const result = await syncOuraDataType(user, mockOura as never, 'heartRate', accessToken)

      expect(result.records_processed).toBe(1)
      expect(mockOura.forEachHeartRatePage.mock.calls.map(([s, e]) => [s, e])).toEqual([
        [new Date('2025-01-12T10:00:00Z'), new Date('2025-01-15T12:00:00Z')],
      ])
    })
  })

  describe('nextOuraHistoryPass', () => {
    const now = new Date('2025-01-15T12:00:00Z')
    const allDone = OURA_SYNC_ORDER.map((type) => done(type))
    const without = (...types: OuraDataType[]) => allDone.filter((s) => !types.includes(s.data_type))

    test('none when every type has its history', () => {
      expect(nextOuraHistoryPass(allDone, now)).toBeNull()
    })

    test('the first type in sync order that has no state or an older version', () => {
      expect(nextOuraHistoryPass(without('dailySpo2', 'workouts'), now)).toBe('dailySpo2')
      expect(
        nextOuraHistoryPass([...without('tags'), done('tags', { history_version: undefined })], now),
      ).toBe('tags')
      expect(nextOuraHistoryPass([], now)).toBe(OURA_SYNC_ORDER[0])
    })

    test('passes over a type that failed in the last hours, and takes it again later', () => {
      const failed = (updatedAt: string) => ({
        data_type: 'dailySpo2' as const,
        provider: 'oura',
        status: 'error' as const,
        updated_at: new Date(updatedAt),
      })
      expect(
        nextOuraHistoryPass([...without('dailySpo2', 'heartRate'), failed('2025-01-15T09:00:00Z')], now),
      ).toBe('heartRate')
      expect(
        nextOuraHistoryPass([...without('dailySpo2', 'heartRate'), failed('2025-01-15T05:00:00Z')], now),
      ).toBe('dailySpo2')
    })

    test('none while Oura is rate limiting the user', () => {
      const limited = {
        data_type: 'sleep' as const,
        provider: 'oura',
        retry_after: new Date('2025-01-15T12:30:00Z'),
        status: 'rate_limited' as const,
      }
      expect(nextOuraHistoryPass([...without('sleep', 'tags'), limited], now)).toBeNull()
    })
  })

  describe('syncAllOuraData', () => {
    test('syncs every data type with heart rate last, going on past one Oura refuses', async () => {
      vi.mocked(db.getSyncState).mockImplementation(async (_u, _p, dataType) =>
        done(dataType as OuraDataType),
      )
      const mockOura = createMockOura()
      mockOura.forEachPage.mockImplementation(async (type) => {
        if (type === 'dailySpo2') throw Object.assign(new Error('403'), { response: { status: 403 } })
      })

      const results = await syncAllOuraData(user, mockOura as never)

      expect(results.map((r) => r.data_type)).toEqual(OURA_SYNC_ORDER)
      expect(OURA_SYNC_ORDER.at(-1)).toBe('heartRate')
      expect(results.find((r) => r.data_type === 'dailySpo2')?.status).toBe('error')
      expect(results.filter((r) => r.status === 'success')).toHaveLength(OURA_SYNC_ORDER.length - 1)
    })
  })
})
