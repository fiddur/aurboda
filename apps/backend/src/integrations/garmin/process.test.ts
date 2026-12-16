import { beforeEach, describe, expect, test, vi } from 'vitest'

import type { GarminActivityDetailResponse } from './client.ts'
import type { FitActivity } from './fit.ts'
import type { GarminFitSetsDeps, GarminProcessDeps } from './process.ts'

import { loadExerciseCatalog } from '../../services/exercise-catalog.ts'
import { activityTrackSources } from '../gps-precedence.ts'
import {
  extractNumericValue,
  extractTrackPoints,
  garminSleepLevelsToStages,
  processActivityDetail,
  processActivityFit,
  processGarminData,
} from './process.ts'

/** Activity types the mocked activity_type_definitions table contains. */
const definedActivityTypes = new Set([
  'meditation',
  'other_workout',
  'rowing',
  'rowing_machine',
  'running',
  'walking',
  'yoga',
])

const mockDeps: GarminProcessDeps = {
  activityTypeExists: vi.fn(async (_user: unknown, name: string) => definedActivityTypes.has(name)),
  addMeal: vi.fn().mockResolvedValue({ success: true }),
  auditError: vi.fn(),
  auditInfo: vi.fn(),
  auditWarn: vi.fn(),
  adoptLegacyActivity: vi.fn().mockResolvedValue(null),
  deleteGarminActivityWithWrongType: vi.fn().mockResolvedValue(null),
  deleteMeal: vi.fn().mockResolvedValue({ success: true }),
  getUserTimezone: vi.fn().mockResolvedValue('UTC'),
  insertActivity: vi.fn().mockResolvedValue(undefined),
  insertLocations: vi.fn().mockResolvedValue(undefined),
  insertRawRecord: vi.fn().mockResolvedValue(undefined),
  insertTimeSeries: vi.fn().mockResolvedValue(undefined),
  landCatalogActivityType: vi.fn(async (_user: string, name: string) => name),
  softDeleteSupersededLocations: vi.fn().mockResolvedValue(0),
  storeGarminHrZones: vi.fn().mockResolvedValue(undefined),
  upsertActivityTrack: vi.fn().mockResolvedValue(undefined),
  writeDailyTotals: vi.fn().mockResolvedValue(undefined),
}

/** Helper: noon UTC for a given date string. */
const noonUTC = (date: string): Date => {
  const [y, m, d] = date.split('-').map(Number)
  return new Date(Date.UTC(y, m - 1, d, 12, 0, 0))
}

describe('processGarminData', () => {
  const user = 'testuser'

  beforeEach(() => {
    vi.clearAllMocks()
  })

  test('returns 0 for null data', async () => {
    expect(await processGarminData(user, 'dailySummary', null, mockDeps)).toBe(0)
    expect(mockDeps.insertRawRecord).not.toHaveBeenCalled()
  })

  test('returns 0 for undefined data', async () => {
    expect(await processGarminData(user, 'heartRate', undefined, mockDeps)).toBe(0)
    expect(mockDeps.insertRawRecord).not.toHaveBeenCalled()
  })

  describe('dailySummary', () => {
    const makeSummary = (overrides: Record<string, unknown> = {}) => ({
      activeKilocalories: 450,
      averageSpo2: 97,
      averageStressLevel: 32,
      calendarDate: '2025-01-15',
      floorsAscended: 10,
      restingHeartRate: 58,
      totalDistanceMeters: 6200,
      totalKilocalories: 2100,
      totalSteps: 8500,
      ...overrides,
    })

    test('inserts raw record with correct fields', async () => {
      await processGarminData(user, 'dailySummary', makeSummary(), mockDeps)

      expect(mockDeps.insertRawRecord).toHaveBeenCalledWith(user, {
        data: expect.objectContaining({ calendarDate: '2025-01-15' }),
        external_id: 'garmin-summary-2025-01-15',
        record_type: 'garmin_daily_summary',
        recorded_at: noonUTC('2025-01-15'),
        source: 'garmin',
      })
    })

    test('writes the daily totals at local midnight, naming noon UTC for the metrics that have no samples', async () => {
      await processGarminData(user, 'dailySummary', makeSummary(), mockDeps)

      const midnight = new Date('2025-01-15T00:00:00Z')
      const total = (metric: string, unit: string, value: number) => ({
        date: '2025-01-15',
        metric,
        source: 'garmin',
        time: midnight,
        unit,
        value,
      })
      expect(mockDeps.writeDailyTotals).toHaveBeenCalledTimes(2)
      expect(mockDeps.writeDailyTotals).toHaveBeenNthCalledWith(
        1,
        user,
        [
          total('steps', 'count', 8500),
          total('distance', 'm', 6200),
          total('floors_climbed', 'count', 10),
          total('calories_active', 'kcal', 450),
          total('calories_total', 'kcal', 2100),
          total('resting_heart_rate', 'bpm', 58),
        ],
        { keepIndexedTime: true, legacyTime: noonUTC('2025-01-15') },
      )
      expect(mockDeps.writeDailyTotals).toHaveBeenNthCalledWith(
        2,
        user,
        [total('stress_level', 'score', 32), total('spo2', 'percent', 97)],
        { keepIndexedTime: true },
      )
      expect(mockDeps.insertTimeSeries).not.toHaveBeenCalled()
    })

    const totalsTime = () => vi.mocked(mockDeps.writeDailyTotals).mock.calls[0]![1][0]!.time

    test("the totals' time is Garmin's start of the day from the push", async () => {
      await processGarminData(
        user,
        'dailySummary',
        makeSummary({ startTimeGmt: '2025-01-14T11:00:00.000Z' }),
        mockDeps,
      )

      expect(totalsTime()).toEqual(new Date('2025-01-14T11:00:00Z'))
      expect(mockDeps.getUserTimezone).not.toHaveBeenCalled()
    })

    test("with Garmin's start of the day, the totals move a row already written for the date", async () => {
      await processGarminData(
        user,
        'dailySummary',
        makeSummary({ startTimeGmt: '2025-01-14T11:00:00.000Z' }),
        mockDeps,
      )

      const options = vi.mocked(mockDeps.writeDailyTotals).mock.calls.map((call) => call[2])
      expect(options).toEqual([
        { keepIndexedTime: false, legacyTime: noonUTC('2025-01-15') },
        { keepIndexedTime: false },
      ])
    })

    test("the totals' time is Garmin Connect's start of the day, a UTC time without a zone", async () => {
      await processGarminData(
        user,
        'dailySummary',
        makeSummary({ wellnessStartTimeGmt: '2025-01-14T23:00:00.0' }),
        mockDeps,
      )

      expect(totalsTime()).toEqual(new Date('2025-01-14T23:00:00Z'))
    })

    test.each(['soon', '2025-01-13T23:00:00.0', '2025-01-15T13:00:00.0'])(
      "a start of the day %j that cannot begin the date gives way to the user's zone",
      async (start) => {
        vi.mocked(mockDeps.getUserTimezone).mockResolvedValueOnce('Europe/Stockholm')
        await processGarminData(user, 'dailySummary', makeSummary({ wellnessStartTimeGmt: start }), mockDeps)

        expect(totalsTime()).toEqual(new Date('2025-01-14T23:00:00Z'))
      },
    )

    test("a push start that cannot begin the date gives way to Garmin Connect's", async () => {
      await processGarminData(
        user,
        'dailySummary',
        makeSummary({
          startTimeGmt: '2025-01-10T00:00:00.000Z',
          wellnessStartTimeGmt: '2025-01-14T23:00:00.0',
        }),
        mockDeps,
      )

      expect(totalsTime()).toEqual(new Date('2025-01-14T23:00:00Z'))
    })

    test("without Garmin's start of the day, the totals go at local midnight in the user's zone", async () => {
      vi.mocked(mockDeps.getUserTimezone).mockResolvedValueOnce('Pacific/Auckland')
      await processGarminData(user, 'dailySummary', makeSummary(), mockDeps)

      expect(totalsTime()).toEqual(new Date('2025-01-14T11:00:00Z'))
    })

    test('without a zone either, the totals stay at noon UTC', async () => {
      vi.mocked(mockDeps.getUserTimezone).mockResolvedValueOnce('')
      await processGarminData(user, 'dailySummary', makeSummary(), mockDeps)

      expect(totalsTime()).toEqual(noonUTC('2025-01-15'))
    })

    test('skips zero-value metrics', async () => {
      await processGarminData(
        user,
        'dailySummary',
        makeSummary({ floorsAscended: 0, totalSteps: 0 }),
        mockDeps,
      )

      const metrics = vi
        .mocked(mockDeps.writeDailyTotals)
        .mock.calls.flatMap(([, totals]) => totals.map((p) => p.metric))
      expect(metrics).not.toContain('steps')
      expect(metrics).not.toContain('floors_climbed')
    })

    test('skips null metrics', async () => {
      await processGarminData(user, 'dailySummary', makeSummary({ averageSpo2: null }), mockDeps)

      const metrics = vi
        .mocked(mockDeps.writeDailyTotals)
        .mock.calls.flatMap(([, totals]) => totals.map((p) => p.metric))
      expect(metrics).not.toContain('spo2')
    })

    test('returns 0 for missing calendarDate', async () => {
      expect(await processGarminData(user, 'dailySummary', { calendarDate: null }, mockDeps)).toBe(0)
      expect(mockDeps.insertRawRecord).not.toHaveBeenCalled()
    })

    test('returns 1 on success', async () => {
      expect(await processGarminData(user, 'dailySummary', makeSummary(), mockDeps)).toBe(1)
    })

    test('writes nothing when all metrics are zero', async () => {
      await processGarminData(
        user,
        'dailySummary',
        makeSummary({
          activeKilocalories: 0,
          averageSpo2: 0,
          averageStressLevel: 0,
          floorsAscended: 0,
          restingHeartRate: 0,
          totalDistanceMeters: 0,
          totalKilocalories: 0,
          totalSteps: 0,
        }),
        mockDeps,
      )

      expect(mockDeps.insertTimeSeries).not.toHaveBeenCalled()
      expect(mockDeps.writeDailyTotals).not.toHaveBeenCalled()
    })
  })

  describe('heartRate', () => {
    test('inserts raw record with correct fields', async () => {
      const data = {
        calendarDate: '2025-01-15',
        heartRateValues: [[1736899200000, 72]],
      }

      await processGarminData(user, 'heartRate', data, mockDeps)

      expect(mockDeps.insertRawRecord).toHaveBeenCalledWith(user, {
        data: expect.objectContaining({ calendarDate: '2025-01-15' }),
        external_id: 'garmin-hr-2025-01-15',
        record_type: 'garmin_heart_rate',
        recorded_at: noonUTC('2025-01-15'),
        source: 'garmin',
      })
    })

    test('processes heartRateValues as time series', async () => {
      const data = {
        calendarDate: '2025-01-15',
        heartRateValues: [
          [1736899200000, 72],
          [1736899260000, 75],
        ],
      }

      await processGarminData(user, 'heartRate', data, mockDeps)

      const points = vi.mocked(mockDeps.insertTimeSeries).mock.calls[0]![1]
      expect(points).toEqual([
        { metric: 'heart_rate', source: 'garmin', time: new Date(1736899200000), unit: 'bpm', value: 72 },
        { metric: 'heart_rate', source: 'garmin', time: new Date(1736899260000), unit: 'bpm', value: 75 },
      ])
    })

    test('skips zero heart rate values', async () => {
      const data = {
        calendarDate: '2025-01-15',
        heartRateValues: [
          [1736899200000, 0],
          [1736899260000, 72],
        ],
      }

      await processGarminData(user, 'heartRate', data, mockDeps)

      const points = vi.mocked(mockDeps.insertTimeSeries).mock.calls[0]![1]
      expect(points).toHaveLength(1)
      expect(points[0].value).toBe(72)
    })

    test('returns 0 for missing calendarDate', async () => {
      expect(await processGarminData(user, 'heartRate', { heartRateValues: [] }, mockDeps)).toBe(0)
      expect(mockDeps.insertRawRecord).not.toHaveBeenCalled()
    })

    test('returns 0 when no valid HR points are produced', async () => {
      const data = {
        calendarDate: '2025-01-15',
        heartRateValues: null,
      }

      const result = await processGarminData(user, 'heartRate', data, mockDeps)
      expect(result).toBe(0)
      expect(mockDeps.insertTimeSeries).not.toHaveBeenCalled()
    })

    test('returns 1 when HR points are produced', async () => {
      const data = {
        calendarDate: '2025-01-15',
        heartRateValues: [[1736899200000, 72]],
      }

      expect(await processGarminData(user, 'heartRate', data, mockDeps)).toBe(1)
    })
  })

  describe('hrv', () => {
    test('inserts raw record with correct fields', async () => {
      const data = { calendarDate: '2025-01-15', lastNightAvg: 42, weeklyAvg: 40 }

      await processGarminData(user, 'hrv', data, mockDeps)

      expect(mockDeps.insertRawRecord).toHaveBeenCalledWith(user, {
        data: expect.objectContaining({ calendarDate: '2025-01-15' }),
        external_id: 'garmin-hrv-2025-01-15',
        record_type: 'garmin_hrv',
        recorded_at: noonUTC('2025-01-15'),
        source: 'garmin',
      })
    })

    test('inserts hrv_rmssd time series point', async () => {
      const data = { calendarDate: '2025-01-15', lastNightAvg: 42 }

      await processGarminData(user, 'hrv', data, mockDeps)

      expect(mockDeps.insertTimeSeries).toHaveBeenCalledWith(user, [
        { metric: 'hrv_rmssd', source: 'garmin', time: noonUTC('2025-01-15'), unit: 'ms', value: 42 },
      ])
    })

    test('skips time series when lastNightAvg is 0', async () => {
      const data = { calendarDate: '2025-01-15', lastNightAvg: 0 }

      await processGarminData(user, 'hrv', data, mockDeps)

      expect(mockDeps.insertTimeSeries).not.toHaveBeenCalled()
    })

    test('writes each 5-minute reading at its GMT time next to the nightly average', async () => {
      const data = {
        hrvReadings: [
          {
            hrvValue: 38,
            readingTimeGMT: '2025-01-15T01:00:00.0',
            readingTimeLocal: '2025-01-15T02:00:00.0',
          },
          { hrvValue: 0, readingTimeGMT: '2025-01-15T01:05:00.0' },
          { hrvValue: 45, readingTimeGMT: 'not a time' },
          { hrvValue: 41, readingTimeGMT: '2025-01-15T01:10:00.0' },
          null,
        ],
        hrvSummary: { calendarDate: '2025-01-15', lastNightAvg: 42 },
      }

      await processGarminData(user, 'hrv', data, mockDeps)

      expect(mockDeps.insertTimeSeries).toHaveBeenCalledWith(user, [
        { metric: 'hrv_rmssd', source: 'garmin', time: noonUTC('2025-01-15'), unit: 'ms', value: 42 },
        {
          metric: 'hrv_rmssd',
          source: 'garmin',
          time: new Date('2025-01-15T01:00:00Z'),
          unit: 'ms',
          value: 38,
        },
        {
          metric: 'hrv_rmssd',
          source: 'garmin',
          time: new Date('2025-01-15T01:10:00Z'),
          unit: 'ms',
          value: 41,
        },
      ])
    })

    test('returns 0 for missing calendarDate, warning that the payload was not placed', async () => {
      expect(await processGarminData(user, 'hrv', { lastNightAvg: 42 }, mockDeps)).toBe(0)
      expect(mockDeps.insertRawRecord).not.toHaveBeenCalled()
      expect(mockDeps.auditWarn).toHaveBeenCalledWith(
        user,
        'sync',
        expect.stringContaining('hrv'),
        expect.objectContaining({ data_type: 'hrv', keys: ['lastNightAvg'] }),
      )
    })

    test('keeps a payload it cannot place under the requested date', async () => {
      const data = { nightlyHrv: { avg: 42 } }

      expect(await processGarminData(user, 'hrv', data, mockDeps, '2025-01-15')).toBe(0)

      expect(mockDeps.insertRawRecord).toHaveBeenCalledWith(user, {
        data,
        external_id: 'garmin-hrv-2025-01-15',
        record_type: 'garmin_hrv',
        recorded_at: noonUTC('2025-01-15'),
        source: 'garmin',
      })
      expect(mockDeps.auditWarn).toHaveBeenCalledWith(
        user,
        'sync',
        expect.stringContaining('hrv'),
        expect.objectContaining({ data_type: 'hrv', date: '2025-01-15' }),
      )
    })

    test('a night without HRV data is neither stored nor warned about', async () => {
      const data = { hrvReadings: null, hrvSummary: null }

      expect(await processGarminData(user, 'hrv', data, mockDeps, '2025-01-15')).toBe(0)
      expect(mockDeps.insertRawRecord).not.toHaveBeenCalled()
      expect(mockDeps.auditWarn).not.toHaveBeenCalled()
    })

    test.each(['', '   '])('a blank answer (%j) is neither stored nor warned about', async (data) => {
      expect(await processGarminData(user, 'hrv', data, mockDeps, '2026-01-02')).toBe(0)
      expect(mockDeps.insertRawRecord).not.toHaveBeenCalled()
      expect(mockDeps.auditWarn).not.toHaveBeenCalled()
    })

    test('an unexpected scalar answer is stored as an object under the requested date', async () => {
      expect(await processGarminData(user, 'hrv', 'Service unavailable', mockDeps, '2026-01-02')).toBe(0)

      expect(mockDeps.insertRawRecord).toHaveBeenCalledWith(user, {
        data: { value: 'Service unavailable' },
        external_id: 'garmin-hrv-2026-01-02',
        record_type: 'garmin_hrv',
        recorded_at: noonUTC('2026-01-02'),
        source: 'garmin',
      })
      expect(mockDeps.auditWarn).toHaveBeenCalledWith(
        user,
        'sync',
        expect.stringContaining('payload not recognised'),
        expect.objectContaining({ data_type: 'hrv', date: '2026-01-02' }),
      )
    })

    test('returns 1 on success', async () => {
      expect(
        await processGarminData(user, 'hrv', { calendarDate: '2025-01-15', lastNightAvg: 42 }, mockDeps),
      ).toBe(1)
    })

    test("reads Garmin's nested hrvSummary, storing the whole answer with its readings", async () => {
      const data = {
        hrvReadings: [{ hrvValue: 50, readingTimeGMT: '2025-01-15T02:00:00.0' }],
        hrvSummary: { calendarDate: '2025-01-15', lastNightAvg: 47, status: 'BALANCED', weeklyAvg: 45 },
      }

      expect(await processGarminData(user, 'hrv', data, mockDeps)).toBe(1)

      expect(mockDeps.insertRawRecord).toHaveBeenCalledWith(user, {
        data,
        external_id: 'garmin-hrv-2025-01-15',
        record_type: 'garmin_hrv',
        recorded_at: noonUTC('2025-01-15'),
        source: 'garmin',
      })
      expect(mockDeps.insertTimeSeries).toHaveBeenCalledTimes(1)
      expect(mockDeps.insertTimeSeries).toHaveBeenCalledWith(user, [
        { metric: 'hrv_rmssd', source: 'garmin', time: noonUTC('2025-01-15'), unit: 'ms', value: 47 },
        {
          metric: 'hrv_rmssd',
          source: 'garmin',
          time: new Date('2025-01-15T02:00:00Z'),
          unit: 'ms',
          value: 50,
        },
      ])
    })

    test('a nested summary without lastNightAvg stores the raw record only', async () => {
      const data = { hrvReadings: null, hrvSummary: { calendarDate: '2025-01-15', lastNightAvg: null } }

      expect(await processGarminData(user, 'hrv', data, mockDeps)).toBe(1)
      expect(mockDeps.insertRawRecord).toHaveBeenCalled()
      expect(mockDeps.insertTimeSeries).not.toHaveBeenCalled()
    })
  })

  describe('sleep', () => {
    const makeSleepData = (overrides: Record<string, unknown> = {}) => ({
      avgOvernightHrv: 45,
      dailySleepDTO: {
        awakeSleepSeconds: 1800,
        calendarDate: '2025-01-15',
        deepSleepSeconds: 3600,
        lightSleepSeconds: 7200,
        remSleepSeconds: 5400,
        sleepEndTimestampGMT: 1736924400000,
        sleepScores: { overall: { value: 82 } },
        sleepStartTimestampGMT: 1736899200000,
      },
      restingHeartRate: 52,
      sleepHeartRate: [{ startGMT: '2025-01-15T00:00:00', value: 55 }],
      ...overrides,
    })

    test('inserts raw record with correct fields', async () => {
      await processGarminData(user, 'sleep', makeSleepData(), mockDeps)

      expect(mockDeps.insertRawRecord).toHaveBeenCalledWith(user, {
        data: expect.objectContaining({ dailySleepDTO: expect.any(Object) }),
        external_id: 'garmin-sleep-2025-01-15',
        record_type: 'garmin_sleep',
        recorded_at: noonUTC('2025-01-15'),
        source: 'garmin',
      })
    })

    test('creates sleep activity with correct times and data', async () => {
      await processGarminData(user, 'sleep', makeSleepData(), mockDeps)

      expect(mockDeps.insertActivity).toHaveBeenCalledWith(user, {
        activity_type: 'sleep',
        data: {
          awake_seconds: 1800,
          deep_sleep_seconds: 3600,
          light_sleep_seconds: 7200,
          rem_sleep_seconds: 5400,
          sleep_score: 82,
        },
        end_time: new Date(1736924400000),
        external_id: 'garmin-sleep-2025-01-15',
        source: 'garmin',
        start_time: new Date(1736899200000),
        title: 'Sleep',
      })
    })

    test('maps sleepLevels into data.stages', async () => {
      await processGarminData(
        user,
        'sleep',
        makeSleepData({
          sleepLevels: [
            { activityLevel: 1, endGMT: '2025-01-15T00:30:00.0', startGMT: '2025-01-15T00:00:00.0' },
            { activityLevel: 0, endGMT: '2025-01-15T01:00:00.0', startGMT: '2025-01-15T00:30:00.0' },
          ],
        }),
        mockDeps,
      )

      expect(mockDeps.insertActivity).toHaveBeenCalledWith(
        user,
        expect.objectContaining({
          data: expect.objectContaining({
            stages: [
              { endTime: '2025-01-15T00:30:00.000Z', stage: 4, startTime: '2025-01-15T00:00:00.000Z' },
              { endTime: '2025-01-15T01:00:00.000Z', stage: 5, startTime: '2025-01-15T00:30:00.000Z' },
            ],
          }),
        }),
      )
    })

    test('omits data.stages when sleepLevels is empty', async () => {
      await processGarminData(user, 'sleep', makeSleepData({ sleepLevels: [] }), mockDeps)

      const activity = vi.mocked(mockDeps.insertActivity).mock.calls[0][1]
      expect(activity.data).not.toHaveProperty('stages')
    })

    test('inserts sleep_score and hrv_rmssd time series', async () => {
      await processGarminData(user, 'sleep', makeSleepData(), mockDeps)

      const points = vi.mocked(mockDeps.insertTimeSeries).mock.calls[0]![1]
      expect(points).toEqual(
        expect.arrayContaining([
          { metric: 'sleep_score', source: 'garmin', time: noonUTC('2025-01-15'), unit: 'score', value: 82 },
          { metric: 'hrv_rmssd', source: 'garmin', time: noonUTC('2025-01-15'), unit: 'ms', value: 45 },
        ]),
      )
    })

    test("writes resting heart rate as the day's value at local midnight, as the daily summary does", async () => {
      vi.mocked(mockDeps.getUserTimezone).mockResolvedValueOnce('Pacific/Auckland')
      await processGarminData(user, 'sleep', makeSleepData(), mockDeps)

      expect(mockDeps.writeDailyTotals).toHaveBeenCalledExactlyOnceWith(
        user,
        [
          {
            date: '2025-01-15',
            metric: 'resting_heart_rate',
            source: 'garmin',
            time: new Date('2025-01-14T11:00:00Z'),
            unit: 'bpm',
            value: 52,
          },
        ],
        { keepIndexedTime: true, legacyTime: noonUTC('2025-01-15') },
      )
      const points = vi.mocked(mockDeps.insertTimeSeries).mock.calls[0]![1]
      expect(points.map((p: { metric: string }) => p.metric)).not.toContain('resting_heart_rate')
    })

    test('inserts heart rate samples from sleepHeartRate', async () => {
      await processGarminData(user, 'sleep', makeSleepData(), mockDeps)

      const points = vi.mocked(mockDeps.insertTimeSeries).mock.calls[0]![1]
      expect(points).toEqual(
        expect.arrayContaining([
          {
            metric: 'heart_rate',
            source: 'garmin',
            time: new Date('2025-01-15T00:00:00'),
            unit: 'bpm',
            value: 55,
          },
        ]),
      )
    })

    test('skips restingHeartRate when 0', async () => {
      await processGarminData(user, 'sleep', makeSleepData({ restingHeartRate: 0 }), mockDeps)

      expect(mockDeps.writeDailyTotals).not.toHaveBeenCalled()
    })

    test('skips avgOvernightHrv when 0', async () => {
      await processGarminData(user, 'sleep', makeSleepData({ avgOvernightHrv: 0 }), mockDeps)

      const points = vi.mocked(mockDeps.insertTimeSeries).mock.calls[0]![1]
      const metrics = points.map((p: { metric: string }) => p.metric)
      expect(metrics).not.toContain('hrv_rmssd')
    })

    test('does not insert activity when sleep timestamps are missing', async () => {
      const data = makeSleepData({
        dailySleepDTO: {
          calendarDate: '2025-01-15',
          sleepEndTimestampGMT: null,
          sleepScores: { overall: { value: 80 } },
          sleepStartTimestampGMT: null,
        },
      })

      await processGarminData(user, 'sleep', data, mockDeps)

      expect(mockDeps.insertActivity).not.toHaveBeenCalled()
    })

    test('returns 0 for missing calendarDate in dailySleepDTO', async () => {
      const data = makeSleepData({
        dailySleepDTO: { calendarDate: null },
      })

      expect(await processGarminData(user, 'sleep', data, mockDeps)).toBe(0)
      expect(mockDeps.insertRawRecord).not.toHaveBeenCalled()
    })

    test('returns 1 on success', async () => {
      expect(await processGarminData(user, 'sleep', makeSleepData(), mockDeps)).toBe(1)
    })

    const makeSleepDataWithNaps = (naps: Record<string, unknown>[] | null) =>
      makeSleepData({
        dailySleepDTO: {
          awakeSleepSeconds: 1800,
          calendarDate: '2025-01-15',
          dailyNapDTOS: naps,
          deepSleepSeconds: 3600,
          lightSleepSeconds: 7200,
          remSleepSeconds: 5400,
          sleepEndTimestampGMT: 1736924400000,
          sleepScores: { overall: { value: 82 } },
          sleepStartTimestampGMT: 1736899200000,
        },
      })

    test('creates a nap activity for each entry in dailySleepDTO.dailyNapDTOS', async () => {
      const data = makeSleepDataWithNaps([
        {
          calendarDate: '2025-01-15',
          napEndTimestampGMT: '2025-01-15T12:39:46',
          napFeedback: 'IDEAL_DURATION_LOW_NEED',
          napSource: 0,
          napStartTimestampGMT: '2025-01-15T12:17:46',
          napTimeSec: 1320,
        },
      ])

      await processGarminData(user, 'sleep', data, mockDeps)

      expect(mockDeps.insertActivity).toHaveBeenCalledWith(user, {
        activity_type: 'nap',
        data: { nap_feedback: 'IDEAL_DURATION_LOW_NEED', nap_time_seconds: 1320 },
        end_time: new Date('2025-01-15T12:39:46Z'),
        external_id: 'garmin-nap-2025-01-15T12:17:46',
        source: 'garmin',
        start_time: new Date('2025-01-15T12:17:46Z'),
        title: 'Nap',
      })
    })

    test('parses nap timestamps that include a timezone offset', async () => {
      // Real Garmin responses return "...+02:00" suffixes despite the field name.
      const data = makeSleepDataWithNaps([
        {
          calendarDate: '2026-05-06',
          napEndTimestampGMT: '2026-05-06T15:00:20+02:00',
          napFeedback: 'IDEAL_TIMING_IDEAL_DURATION_LOW_NEED',
          napStartTimestampGMT: '2026-05-06T14:35:32+02:00',
          napTimeSec: 1488,
        },
      ])

      await processGarminData(user, 'sleep', data, mockDeps)

      expect(mockDeps.insertActivity).toHaveBeenCalledWith(user, {
        activity_type: 'nap',
        data: { nap_feedback: 'IDEAL_TIMING_IDEAL_DURATION_LOW_NEED', nap_time_seconds: 1488 },
        end_time: new Date('2026-05-06T15:00:20+02:00'),
        external_id: 'garmin-nap-2026-05-06T14:35:32+02:00',
        source: 'garmin',
        start_time: new Date('2026-05-06T14:35:32+02:00'),
        title: 'Nap',
      })
    })

    test('does not read dailyNapDTOS from the top level (real API nests it under dailySleepDTO)', async () => {
      // Top-level dailyNapDTOS must be ignored; only dailySleepDTO.dailyNapDTOS counts.
      const data = makeSleepData({
        dailyNapDTOS: [
          {
            calendarDate: '2025-01-15',
            napEndTimestampGMT: '2025-01-15T12:39:46',
            napStartTimestampGMT: '2025-01-15T12:17:46',
            napTimeSec: 1320,
          },
        ],
      })

      await processGarminData(user, 'sleep', data, mockDeps)

      expect(mockDeps.insertActivity).toHaveBeenCalledTimes(1)
      const activity = vi.mocked(mockDeps.insertActivity).mock.calls[0]![1]
      expect(activity.activity_type).toBe('sleep')
    })

    test('inserts both the sleep activity and multiple naps', async () => {
      const data = makeSleepDataWithNaps([
        {
          calendarDate: '2025-01-15',
          napEndTimestampGMT: '2025-01-15T13:00:00',
          napStartTimestampGMT: '2025-01-15T12:30:00',
          napTimeSec: 1800,
        },
        {
          calendarDate: '2025-01-15',
          napEndTimestampGMT: '2025-01-15T16:30:00',
          napStartTimestampGMT: '2025-01-15T16:00:00',
          napTimeSec: 1800,
        },
      ])

      await processGarminData(user, 'sleep', data, mockDeps)

      // 1 sleep + 2 naps
      expect(mockDeps.insertActivity).toHaveBeenCalledTimes(3)
      const activityTypes = vi
        .mocked(mockDeps.insertActivity)
        .mock.calls.map((call) => (call[1] as { activity_type: string }).activity_type)
      expect(activityTypes).toEqual(['sleep', 'nap', 'nap'])
    })

    test('skips nap entries with missing timestamps', async () => {
      const data = makeSleepDataWithNaps([
        {
          calendarDate: '2025-01-15',
          napEndTimestampGMT: null,
          napStartTimestampGMT: null,
          napTimeSec: 0,
        },
      ])

      await processGarminData(user, 'sleep', data, mockDeps)

      // Only the main sleep activity should be inserted.
      expect(mockDeps.insertActivity).toHaveBeenCalledTimes(1)
      const activity = vi.mocked(mockDeps.insertActivity).mock.calls[0]![1]
      expect(activity.activity_type).toBe('sleep')
    })

    test('handles null/missing dailyNapDTOS without error', async () => {
      const withNullNaps = makeSleepDataWithNaps(null)
      await expect(processGarminData(user, 'sleep', withNullNaps, mockDeps)).resolves.toBe(1)

      vi.clearAllMocks()

      const withoutField = makeSleepData()
      await expect(processGarminData(user, 'sleep', withoutField, mockDeps)).resolves.toBe(1)
    })
  })

  describe('stress', () => {
    test('inserts raw record with correct fields', async () => {
      const data = { calendarDate: '2025-01-15', overallStressLevel: 38, stressValuesArray: null }

      await processGarminData(user, 'stress', data, mockDeps)

      expect(mockDeps.insertRawRecord).toHaveBeenCalledWith(user, {
        data: expect.objectContaining({ calendarDate: '2025-01-15' }),
        external_id: 'garmin-stress-2025-01-15',
        record_type: 'garmin_stress',
        recorded_at: noonUTC('2025-01-15'),
        source: 'garmin',
      })
    })

    test('inserts granular stress time series from stressValuesArray', async () => {
      const data = {
        calendarDate: '2025-01-15',
        overallStressLevel: 38,
        stressValuesArray: [
          [1736935200000, 25],
          [1736935500000, 42],
          [1736935800000, -1],
          [1736936100000, 0],
          [1736936400000, 55],
        ] as [number, number][],
      }

      await processGarminData(user, 'stress', data, mockDeps)

      expect(mockDeps.insertTimeSeries).toHaveBeenCalledWith(user, [
        { metric: 'stress_level', source: 'garmin', time: new Date(1736935200000), unit: 'score', value: 25 },
        { metric: 'stress_level', source: 'garmin', time: new Date(1736935500000), unit: 'score', value: 42 },
        { metric: 'stress_level', source: 'garmin', time: new Date(1736936400000), unit: 'score', value: 55 },
      ])
    })

    test('falls back to overallStressLevel when stressValuesArray is null', async () => {
      const data = { calendarDate: '2025-01-15', overallStressLevel: 38, stressValuesArray: null }

      await processGarminData(user, 'stress', data, mockDeps)

      expect(mockDeps.insertTimeSeries).not.toHaveBeenCalled()
      expect(mockDeps.writeDailyTotals).toHaveBeenCalledExactlyOnceWith(
        user,
        [
          {
            date: '2025-01-15',
            metric: 'stress_level',
            source: 'garmin',
            time: new Date('2025-01-15T00:00:00Z'),
            unit: 'score',
            value: 38,
          },
        ],
        { keepIndexedTime: true },
      )
    })

    test('skips time series when no valid data', async () => {
      const data = { calendarDate: '2025-01-15', overallStressLevel: 0, stressValuesArray: null }

      await processGarminData(user, 'stress', data, mockDeps)

      expect(mockDeps.insertTimeSeries).not.toHaveBeenCalled()
      expect(mockDeps.writeDailyTotals).not.toHaveBeenCalled()
    })

    test('filters out negative and zero stress values', async () => {
      const data = {
        calendarDate: '2025-01-15',
        overallStressLevel: 0,
        stressValuesArray: [
          [1736935200000, -1],
          [1736935500000, -2],
          [1736935800000, 0],
        ] as [number, number][],
      }

      await processGarminData(user, 'stress', data, mockDeps)

      expect(mockDeps.insertTimeSeries).not.toHaveBeenCalled()
    })

    test('returns 0 for missing calendarDate', async () => {
      expect(await processGarminData(user, 'stress', { overallStressLevel: 38 }, mockDeps)).toBe(0)
      expect(mockDeps.insertRawRecord).not.toHaveBeenCalled()
    })

    test('returns 1 on success', async () => {
      expect(
        await processGarminData(
          user,
          'stress',
          { calendarDate: '2025-01-15', overallStressLevel: 38, stressValuesArray: null },
          mockDeps,
        ),
      ).toBe(1)
    })
  })

  describe('bodyBattery', () => {
    test('inserts raw record per day', async () => {
      const data = [{ bodyBatteryValuesArray: null, charged: 60, date: '2025-01-15', drained: 40 }]

      await processGarminData(user, 'bodyBattery', data, mockDeps)

      expect(mockDeps.insertRawRecord).toHaveBeenCalledWith(user, {
        data: expect.objectContaining({ date: '2025-01-15' }),
        external_id: 'garmin-bb-2025-01-15',
        record_type: 'garmin_body_battery',
        recorded_at: noonUTC('2025-01-15'),
        source: 'garmin',
      })
    })

    test('inserts time series from bodyBatteryValuesArray', async () => {
      const data = [
        {
          bodyBatteryValuesArray: [
            [1736899200000, 75],
            [1736902800000, 68],
          ],
          charged: 60,
          date: '2025-01-15',
          drained: 40,
        },
      ]

      await processGarminData(user, 'bodyBattery', data, mockDeps)

      const points = vi.mocked(mockDeps.insertTimeSeries).mock.calls[0]![1]
      expect(points).toEqual([
        { metric: 'body_battery', source: 'garmin', time: new Date(1736899200000), unit: 'score', value: 75 },
        { metric: 'body_battery', source: 'garmin', time: new Date(1736902800000), unit: 'score', value: 68 },
      ])
    })

    test('falls back to charged value when no bodyBatteryValuesArray', async () => {
      const data = [{ bodyBatteryValuesArray: null, charged: 60, date: '2025-01-15', drained: 40 }]

      await processGarminData(user, 'bodyBattery', data, mockDeps)

      expect(mockDeps.insertTimeSeries).toHaveBeenCalledWith(user, [
        { metric: 'body_battery', source: 'garmin', time: noonUTC('2025-01-15'), unit: 'score', value: 60 },
      ])
    })

    test('does not fall back when bodyBatteryValuesArray has data', async () => {
      const data = [
        {
          bodyBatteryValuesArray: [[1736899200000, 75]],
          charged: 60,
          date: '2025-01-15',
          drained: 40,
        },
      ]

      await processGarminData(user, 'bodyBattery', data, mockDeps)

      const points = vi.mocked(mockDeps.insertTimeSeries).mock.calls[0]![1]
      // Should only have the array value, not the charged fallback
      expect(points).toHaveLength(1)
      expect(points[0].value).toBe(75)
    })

    test('processes multiple days and returns count', async () => {
      const data = [
        { bodyBatteryValuesArray: null, charged: 60, date: '2025-01-15', drained: 40 },
        { bodyBatteryValuesArray: null, charged: 55, date: '2025-01-16', drained: 45 },
      ]

      const result = await processGarminData(user, 'bodyBattery', data, mockDeps)
      expect(result).toBe(2)
      expect(mockDeps.insertRawRecord).toHaveBeenCalledTimes(2)
    })

    test('returns 0 for empty array', async () => {
      expect(await processGarminData(user, 'bodyBattery', [], mockDeps)).toBe(0)
      expect(mockDeps.insertRawRecord).not.toHaveBeenCalled()
    })

    test('returns 0 for non-array data', async () => {
      expect(await processGarminData(user, 'bodyBattery', 'not-an-array', mockDeps)).toBe(0)
      expect(mockDeps.insertRawRecord).not.toHaveBeenCalled()
    })

    test('skips days with missing date', async () => {
      const data = [
        { bodyBatteryValuesArray: null, charged: 60, date: null, drained: 40 },
        { bodyBatteryValuesArray: null, charged: 55, date: '2025-01-16', drained: 45 },
      ]

      const result = await processGarminData(user, 'bodyBattery', data, mockDeps)
      expect(result).toBe(1)
      expect(mockDeps.insertRawRecord).toHaveBeenCalledTimes(1)
    })

    test('does not insert time series when charged is 0 and no valuesArray', async () => {
      const data = [{ bodyBatteryValuesArray: null, charged: 0, date: '2025-01-15', drained: 0 }]

      await processGarminData(user, 'bodyBattery', data, mockDeps)

      expect(mockDeps.insertTimeSeries).not.toHaveBeenCalled()
    })
  })

  describe('activities', () => {
    const makeActivity = (overrides: Record<string, unknown> = {}) => ({
      activityId: 12345,
      activityName: 'Morning Run',
      activityType: { typeKey: 'running' },
      averageHR: 145,
      beginTimestamp: 1736924400000,
      calories: 350,
      distance: 5000,
      duration: 1800,
      elapsedDuration: 1800,
      elevationGain: 50,
      maxHR: 175,
      startTimeGMT: '2025-01-15T07:00:00.000',
      steps: 6000,
      vO2MaxValue: 48.5,
      ...overrides,
    })

    test('inserts raw record with correct fields', async () => {
      await processGarminData(user, 'activities', [makeActivity()], mockDeps)

      expect(mockDeps.insertRawRecord).toHaveBeenCalledWith(user, {
        data: expect.objectContaining({ activityId: 12345 }),
        external_id: 'garmin-activity-12345',
        record_type: 'garmin_activity',
        recorded_at: new Date('2025-01-15T07:00:00.000'),
        source: 'garmin',
      })
    })

    test('creates exercise activity with correct fields', async () => {
      await processGarminData(user, 'activities', [makeActivity()], mockDeps)

      const startTime = new Date('2025-01-15T07:00:00.000')
      const endTime = new Date(startTime.getTime() + 1800 * 1000)

      expect(mockDeps.insertActivity).toHaveBeenCalledWith(user, {
        activity_type: 'running',
        data: {
          average_hr: 145,
          calories: 350,
          distance: 5000,
          elevation_gain: 50,
          garmin_activity_id: 12345,
          max_hr: 175,
          steps: 6000,
          vo2_max: 48.5,
        },
        end_time: endTime,
        external_id: 'garmin-activity-12345',
        source: 'garmin',
        start_time: startTime,
        title: 'Morning Run',
      })
    })

    test('inserts vo2_max time series when value > 0', async () => {
      await processGarminData(user, 'activities', [makeActivity()], mockDeps)

      expect(mockDeps.insertTimeSeries).toHaveBeenCalledWith(user, [
        {
          metric: 'vo2_max',
          source: 'garmin',
          time: new Date('2025-01-15T07:00:00.000'),
          unit: 'mL/kg/min',
          value: 48.5,
        },
      ])
    })

    test('skips vo2_max time series when value is 0', async () => {
      await processGarminData(user, 'activities', [makeActivity({ vO2MaxValue: 0 })], mockDeps)

      expect(mockDeps.insertTimeSeries).not.toHaveBeenCalled()
    })

    test('uses activityType.typeKey as title when activityName is missing', async () => {
      await processGarminData(user, 'activities', [makeActivity({ activityName: '' })], mockDeps)

      const activityArg = vi.mocked(mockDeps.insertActivity).mock.calls[0]![1]
      expect(activityArg.title).toBe('running')
    })

    test('falls back to other_workout when activityType is missing', async () => {
      await processGarminData(user, 'activities', [makeActivity({ activityType: null })], mockDeps)

      const activityArg = vi.mocked(mockDeps.insertActivity).mock.calls[0]![1]
      expect(activityArg.activity_type).toBe('other_workout')
      expect(activityArg.data).toMatchObject({ garmin_type_key: 'unknown' })
    })

    test('processes multiple activities and returns count', async () => {
      const data = [makeActivity({ activityId: 1 }), makeActivity({ activityId: 2 })]

      const result = await processGarminData(user, 'activities', data, mockDeps)
      expect(result).toBe(2)
      expect(mockDeps.insertRawRecord).toHaveBeenCalledTimes(2)
      expect(mockDeps.insertActivity).toHaveBeenCalledTimes(2)
    })

    test('returns 0 for empty array', async () => {
      expect(await processGarminData(user, 'activities', [], mockDeps)).toBe(0)
      expect(mockDeps.insertRawRecord).not.toHaveBeenCalled()
    })

    test('returns 0 for non-array data', async () => {
      expect(await processGarminData(user, 'activities', 'not-array', mockDeps)).toBe(0)
    })

    test('skips activities without activityId', async () => {
      const data = [makeActivity({ activityId: null }), makeActivity({ activityId: 99 })]

      const result = await processGarminData(user, 'activities', data, mockDeps)
      expect(result).toBe(1)
      expect(mockDeps.insertRawRecord).toHaveBeenCalledTimes(1)
    })

    describe('an item without a name or a duration', () => {
      const START = new Date('2025-01-15T07:00:00.000')
      const storedRow = {
        activity_type: 'running',
        end_time: new Date(START.getTime() + 2400 * 1000),
        start_time: START,
        title: 'Lunch run',
      }
      const bare = makeActivity({ activityName: undefined, duration: undefined, elapsedDuration: undefined })

      test('a new row gets the type key as title and ends at its start', async () => {
        const findActivityByExternalId = vi.fn().mockResolvedValue(null)
        await processGarminData(user, 'activities', [bare], { ...mockDeps, findActivityByExternalId })

        expect(findActivityByExternalId).toHaveBeenCalledWith(user, 'garmin', 'garmin-activity-12345')
        const activityArg = vi.mocked(mockDeps.insertActivity).mock.calls[0]![1]
        expect(activityArg.title).toBe('running')
        expect(activityArg.end_time).toEqual(START)
      })

      test('an existing row keeps its title and end', async () => {
        const findActivityByExternalId = vi.fn().mockResolvedValue(storedRow)
        await processGarminData(user, 'activities', [bare], { ...mockDeps, findActivityByExternalId })

        const activityArg = vi.mocked(mockDeps.insertActivity).mock.calls[0]![1]
        expect(activityArg.title).toBe('Lunch run')
        expect(activityArg.end_time).toEqual(storedRow.end_time)
      })

      test('a name and a duration the item has win over the stored row, which is not looked up', async () => {
        const findActivityByExternalId = vi.fn().mockResolvedValue(storedRow)
        await processGarminData(user, 'activities', [makeActivity()], {
          ...mockDeps,
          findActivityByExternalId,
        })

        expect(findActivityByExternalId).not.toHaveBeenCalled()
        const activityArg = vi.mocked(mockDeps.insertActivity).mock.calls[0]![1]
        expect(activityArg.title).toBe('Morning Run')
        expect(activityArg.end_time).toEqual(new Date(START.getTime() + 1800 * 1000))
      })

      test('a stored end before the start is not kept', async () => {
        const findActivityByExternalId = vi
          .fn()
          .mockResolvedValue({ ...storedRow, end_time: new Date(START.getTime() - 1000) })
        await processGarminData(user, 'activities', [bare], { ...mockDeps, findActivityByExternalId })

        expect(vi.mocked(mockDeps.insertActivity).mock.calls[0]![1].end_time).toEqual(START)
      })
    })

    test('calculates end time from duration', async () => {
      await processGarminData(user, 'activities', [makeActivity({ duration: 3600 })], mockDeps)

      const activityArg = vi.mocked(mockDeps.insertActivity).mock.calls[0]![1]
      const startTime = new Date('2025-01-15T07:00:00.000')
      const expectedEnd = new Date(startTime.getTime() + 3600 * 1000)
      expect(activityArg.end_time).toEqual(expectedEnd)
    })

    test('maps meditation typeKey to meditation activity_type', async () => {
      await processGarminData(
        user,
        'activities',
        [makeActivity({ activityType: { typeKey: 'meditation' }, activityName: 'Meditation' })],
        mockDeps,
      )

      const activityArg = vi.mocked(mockDeps.insertActivity).mock.calls[0]![1]
      expect(activityArg.activity_type).toBe('meditation')
      expect(activityArg.title).toBe('Meditation')
    })

    test('maps breathwork typeKey to meditation activity_type', async () => {
      await processGarminData(
        user,
        'activities',
        [makeActivity({ activityType: { typeKey: 'breathwork' }, activityName: 'Breathwork' })],
        mockDeps,
      )

      const activityArg = vi.mocked(mockDeps.insertActivity).mock.calls[0]![1]
      expect(activityArg.activity_type).toBe('meditation')
    })

    test('maps casual_walking typeKey to walking activity_type', async () => {
      await processGarminData(
        user,
        'activities',
        [makeActivity({ activityType: { typeKey: 'casual_walking' } })],
        mockDeps,
      )

      const activityArg = vi.mocked(mockDeps.insertActivity).mock.calls[0]![1]
      expect(activityArg.activity_type).toBe('walking')
    })

    test('maps running typeKey to running activity_type', async () => {
      await processGarminData(user, 'activities', [makeActivity()], mockDeps)

      const activityArg = vi.mocked(mockDeps.insertActivity).mock.calls[0]![1]
      expect(activityArg.activity_type).toBe('running')
    })

    test('strips the version suffix from a versioned typeKey', async () => {
      await processGarminData(
        user,
        'activities',
        [makeActivity({ activityName: 'Gothenburg Rowing', activityType: { typeKey: 'rowing_v2' } })],
        mockDeps,
      )

      const activityArg = vi.mocked(mockDeps.insertActivity).mock.calls[0]![1]
      expect(activityArg.activity_type).toBe('rowing')
      expect(activityArg.data).not.toHaveProperty('garmin_type_key')
    })

    test('applies the override map to the unversioned form of a versioned typeKey', async () => {
      await processGarminData(
        user,
        'activities',
        [makeActivity({ activityType: { typeKey: 'indoor_rowing_v2' } })],
        mockDeps,
      )

      const activityArg = vi.mocked(mockDeps.insertActivity).mock.calls[0]![1]
      expect(activityArg.activity_type).toBe('rowing_machine')
    })

    test('falls back to other_workout for a typeKey with no definition', async () => {
      await processGarminData(
        user,
        'activities',
        [makeActivity({ activityName: 'Kite Day', activityType: { typeKey: 'kitesurfing' } })],
        mockDeps,
      )

      const activityArg = vi.mocked(mockDeps.insertActivity).mock.calls[0]![1]
      expect(activityArg.activity_type).toBe('other_workout')
      expect(activityArg.data).toMatchObject({ garmin_type_key: 'kitesurfing' })
      expect(activityArg.title).toBe('Kite Day')
    })

    test('deletes the previous activity using the resolved type, not the raw typeKey', async () => {
      await processGarminData(
        user,
        'activities',
        [makeActivity({ activityType: { typeKey: 'rowing_v2' } })],
        mockDeps,
      )

      expect(mockDeps.deleteGarminActivityWithWrongType).toHaveBeenCalledWith(user, 12345, 'rowing')
    })

    test('audits a warning when a typeKey degrades to the fallback', async () => {
      await processGarminData(
        user,
        'activities',
        [makeActivity({ activityType: { typeKey: 'kitesurfing' } })],
        mockDeps,
      )

      expect(mockDeps.auditWarn).toHaveBeenCalledWith(
        user,
        'sync',
        expect.stringContaining('kitesurfing'),
        expect.objectContaining({ garmin_type_key: 'kitesurfing', stored_as: 'other_workout' }),
      )
    })

    test('does not warn for a typeKey that resolves to a known type', async () => {
      const data = [
        makeActivity({ activityId: 1, activityType: { typeKey: 'rowing_v2' } }),
        makeActivity({ activityId: 2, activityType: { typeKey: 'indoor_rowing_v2' } }),
        makeActivity({ activityId: 3, activityType: { typeKey: 'running' } }),
      ]

      await processGarminData(user, 'activities', data, mockDeps)

      expect(mockDeps.auditWarn).not.toHaveBeenCalled()
    })

    test('warns once per distinct unmapped typeKey, not once per activity', async () => {
      const data = [
        makeActivity({ activityId: 1, activityType: { typeKey: 'kitesurfing' } }),
        makeActivity({ activityId: 2, activityType: { typeKey: 'kitesurfing' } }),
        makeActivity({ activityId: 3, activityType: { typeKey: 'wingfoiling' } }),
      ]

      await processGarminData(user, 'activities', data, mockDeps)

      expect(mockDeps.auditWarn).toHaveBeenCalledTimes(2)
    })

    test('looks up each distinct typeKey only once per batch', async () => {
      const data = [
        makeActivity({ activityId: 1, activityType: { typeKey: 'rowing_v2' } }),
        makeActivity({ activityId: 2, activityType: { typeKey: 'rowing_v2' } }),
        makeActivity({ activityId: 3, activityType: { typeKey: 'yoga' } }),
      ]

      await processGarminData(user, 'activities', data, mockDeps)

      expect(mockDeps.activityTypeExists).toHaveBeenCalledTimes(2)
    })

    test('keeps processing the batch when one activity fails', async () => {
      vi.mocked(mockDeps.insertActivity).mockRejectedValueOnce(new Error('boom'))
      const data = [makeActivity({ activityId: 1 }), makeActivity({ activityId: 2 })]

      const result = await processGarminData(user, 'activities', data, mockDeps)

      expect(result).toBe(1)
      expect(mockDeps.insertActivity).toHaveBeenCalledTimes(2)
      expect(mockDeps.auditError).toHaveBeenCalledWith(
        user,
        'sync',
        expect.stringContaining('1'),
        expect.objectContaining({ error: 'boom' }),
      )
    })

    test('calls deleteGarminActivityWithWrongType before insert', async () => {
      await processGarminData(
        user,
        'activities',
        [makeActivity({ activityType: { typeKey: 'meditation' } })],
        mockDeps,
      )

      expect(mockDeps.deleteGarminActivityWithWrongType).toHaveBeenCalledWith(user, 12345, 'meditation')
      const deleteOrder = vi.mocked(mockDeps.deleteGarminActivityWithWrongType).mock.invocationCallOrder[0]
      const insertOrder = vi.mocked(mockDeps.insertActivity).mock.invocationCallOrder[0]
      expect(deleteOrder).toBeLessThan(insertOrder!)
    })
  })

  describe('spo2', () => {
    test('inserts raw record with correct fields', async () => {
      const data = { averageSpO2: 97, calendarDate: '2025-01-15' }

      await processGarminData(user, 'spo2', data, mockDeps)

      expect(mockDeps.insertRawRecord).toHaveBeenCalledWith(user, {
        data: expect.objectContaining({ calendarDate: '2025-01-15' }),
        external_id: 'garmin-spo2-2025-01-15',
        record_type: 'garmin_spo2',
        recorded_at: noonUTC('2025-01-15'),
        source: 'garmin',
      })
    })

    test("writes the average as the day's value at local midnight", async () => {
      const data = { averageSpO2: 97, calendarDate: '2025-01-15' }

      await processGarminData(user, 'spo2', data, mockDeps)

      expect(mockDeps.insertTimeSeries).not.toHaveBeenCalled()
      expect(mockDeps.writeDailyTotals).toHaveBeenCalledExactlyOnceWith(
        user,
        [
          {
            date: '2025-01-15',
            metric: 'spo2',
            source: 'garmin',
            time: new Date('2025-01-15T00:00:00Z'),
            unit: 'percent',
            value: 97,
          },
        ],
        { keepIndexedTime: true },
      )
    })

    test('skips time series when averageSpO2 is 0', async () => {
      const data = { averageSpO2: 0, calendarDate: '2025-01-15' }

      await processGarminData(user, 'spo2', data, mockDeps)

      expect(mockDeps.insertTimeSeries).not.toHaveBeenCalled()
      expect(mockDeps.writeDailyTotals).not.toHaveBeenCalled()
    })

    const spo2Points = () =>
      vi
        .mocked(mockDeps.insertTimeSeries)
        .mock.calls.flatMap((call) => call[1])
        .map(({ time, value }) => [time.toISOString(), value])

    test('writes the single readings by the columns their descriptors name', async () => {
      const data = {
        averageSpO2: 95,
        calendarDate: '2025-01-15',
        spO2SingleValues: [
          [90, Date.parse('2025-01-15T01:00:00Z'), 96],
          [80, Date.parse('2025-01-15T01:01:00Z'), 0],
          [95, Date.parse('2025-01-15T01:02:00Z'), 94],
        ],
        spO2SingleValuesDescriptorList: [
          { spo2ValueDescriptorIndex: 0, spo2ValueDescriptorKey: 'spo2Confidence' },
          { spo2ValueDescriptorIndex: 1, spo2ValueDescriptorKey: 'timestamp' },
          { spo2ValueDescriptorIndex: 2, spo2ValueDescriptorKey: 'spo2Reading' },
        ],
      }

      await processGarminData(user, 'spo2', data, mockDeps)

      expect(spo2Points()).toEqual([
        ['2025-01-15T01:00:00.000Z', 96],
        ['2025-01-15T01:02:00.000Z', 94],
      ])
    })

    test("reads the login answer's descriptor list, spO2ValueDescriptorsDTOList", async () => {
      const data = {
        averageSpO2: 0,
        calendarDate: '2025-01-15',
        spO2SingleValues: [[96, Date.parse('2025-01-15T01:00:00Z')]],
        spO2ValueDescriptorsDTOList: [
          { spo2ValueDescriptorIndex: 0, spo2ValueDescriptorKey: 'spo2Reading' },
          { spo2ValueDescriptorIndex: 1, spo2ValueDescriptorKey: 'timestamp' },
        ],
      }

      await processGarminData(user, 'spo2', data, mockDeps)

      expect(spo2Points()).toEqual([['2025-01-15T01:00:00.000Z', 96]])
    })

    test('reads columns 0 and 1 without descriptors, seconds and GMT strings as times', async () => {
      const data = {
        averageSpO2: 0,
        calendarDate: '2025-01-15',
        spO2SingleValues: [
          [Date.parse('2025-01-15T01:00:00Z') / 1000, 97],
          ['2025-01-15T01:01:00.0', 98],
          ['2025-01-15T01:02:00.0', 101],
        ],
      }

      await processGarminData(user, 'spo2', data, mockDeps)

      expect(spo2Points()).toEqual([
        ['2025-01-15T01:00:00.000Z', 97],
        ['2025-01-15T01:01:00.000Z', 98],
      ])
    })

    test('falls back to the hourly averages without single readings', async () => {
      const data = {
        averageSpO2: 0,
        calendarDate: '2025-01-15',
        spO2HourlyAverages: [[Date.parse('2025-01-15T02:00:00Z'), 3, 93]],
        spO2HourlyAveragesDescriptorList: [
          { spo2ValueDescIndex: 0, spo2ValueDescKey: 'timestamp' },
          { spo2ValueDescIndex: 1, spo2ValueDescKey: 'monitoringEnvironmentLevel' },
          { spo2ValueDescIndex: 2, spo2ValueDescKey: 'spo2Level' },
        ],
        spO2SingleValues: null,
      }

      await processGarminData(user, 'spo2', data, mockDeps)

      expect(spo2Points()).toEqual([['2025-01-15T02:00:00.000Z', 93]])
    })

    test('returns 0 for missing calendarDate', async () => {
      expect(await processGarminData(user, 'spo2', { averageSpO2: 97 }, mockDeps)).toBe(0)
      expect(mockDeps.insertRawRecord).not.toHaveBeenCalled()
    })

    test('returns 1 on success', async () => {
      expect(
        await processGarminData(user, 'spo2', { averageSpO2: 97, calendarDate: '2025-01-15' }, mockDeps),
      ).toBe(1)
    })
  })

  describe('respiration', () => {
    test('inserts raw record with correct fields', async () => {
      const data = { avgWakingRespirationValue: 15.5, calendarDate: '2025-01-15' }

      await processGarminData(user, 'respiration', data, mockDeps)

      expect(mockDeps.insertRawRecord).toHaveBeenCalledWith(user, {
        data: expect.objectContaining({ calendarDate: '2025-01-15' }),
        external_id: 'garmin-resp-2025-01-15',
        record_type: 'garmin_respiration',
        recorded_at: noonUTC('2025-01-15'),
        source: 'garmin',
      })
    })

    test('inserts respiratory_rate time series point', async () => {
      const data = { avgWakingRespirationValue: 15.5, calendarDate: '2025-01-15' }

      await processGarminData(user, 'respiration', data, mockDeps)

      expect(mockDeps.insertTimeSeries).toHaveBeenCalledWith(user, [
        {
          metric: 'respiratory_rate',
          source: 'garmin',
          time: noonUTC('2025-01-15'),
          unit: 'brpm',
          value: 15.5,
        },
      ])
    })

    test('skips time series when avgWakingRespirationValue is 0', async () => {
      const data = { avgWakingRespirationValue: 0, calendarDate: '2025-01-15' }

      await processGarminData(user, 'respiration', data, mockDeps)

      expect(mockDeps.insertTimeSeries).not.toHaveBeenCalled()
    })

    test('writes the samples of respirationValuesArray next to the daily average', async () => {
      const data = {
        avgWakingRespirationValue: 15.5,
        calendarDate: '2025-01-15',
        respirationValuesArray: [
          [Date.parse('2025-01-15T01:00:00Z'), 14],
          [Date.parse('2025-01-15T01:02:00Z'), -1],
          [Date.parse('2025-01-15T01:04:00Z'), 13.5],
          'garbled',
        ],
      }

      await processGarminData(user, 'respiration', data, mockDeps)

      expect(mockDeps.insertTimeSeries).toHaveBeenCalledWith(user, [
        {
          metric: 'respiratory_rate',
          source: 'garmin',
          time: noonUTC('2025-01-15'),
          unit: 'brpm',
          value: 15.5,
        },
        {
          metric: 'respiratory_rate',
          source: 'garmin',
          time: new Date('2025-01-15T01:00:00Z'),
          unit: 'brpm',
          value: 14,
        },
        {
          metric: 'respiratory_rate',
          source: 'garmin',
          time: new Date('2025-01-15T01:04:00Z'),
          unit: 'brpm',
          value: 13.5,
        },
      ])
    })

    test('returns 0 for missing calendarDate', async () => {
      expect(
        await processGarminData(user, 'respiration', { avgWakingRespirationValue: 15.5 }, mockDeps),
      ).toBe(0)
      expect(mockDeps.insertRawRecord).not.toHaveBeenCalled()
    })

    test('returns 1 on success', async () => {
      expect(
        await processGarminData(
          user,
          'respiration',
          { avgWakingRespirationValue: 15.5, calendarDate: '2025-01-15' },
          mockDeps,
        ),
      ).toBe(1)
    })
  })

  describe('trainingReadiness', () => {
    const entry = (overrides: Record<string, unknown> = {}) => ({
      calendarDate: '2025-01-15',
      hrvFactorPercent: 90,
      inputContext: 'AFTER_WAKEUP_RESET',
      level: 'HIGH',
      recoveryTime: 120,
      score: 72,
      sleepScore: 81,
      timestamp: '2025-01-15T05:40:00.0',
      ...overrides,
    })

    test('stores an array answer as entries and the latest score as training_readiness', async () => {
      const data = [
        entry({ score: 64, timestamp: '2025-01-15T05:40:00.0' }),
        entry({ inputContext: 'UPDATE_REALTIME_VARIABLES', score: 70, timestamp: '2025-01-15T14:10:00.0' }),
      ]

      expect(await processGarminData(user, 'trainingReadiness', data, mockDeps, '2025-01-15')).toBe(1)

      expect(mockDeps.insertRawRecord).toHaveBeenCalledWith(user, {
        data: { entries: data },
        external_id: 'garmin-tr-2025-01-15',
        record_type: 'garmin_training_readiness',
        recorded_at: noonUTC('2025-01-15'),
        source: 'garmin',
      })
      expect(mockDeps.insertTimeSeries).toHaveBeenCalledWith(user, [
        {
          metric: 'training_readiness',
          source: 'garmin',
          time: noonUTC('2025-01-15'),
          unit: 'score',
          value: 70,
        },
      ])
      expect(mockDeps.auditWarn).not.toHaveBeenCalled()
    })

    test('reads a single object with overallScore', async () => {
      const data = { calendarDate: '2025-01-15', level: 'HIGH', overallScore: 72 }

      expect(await processGarminData(user, 'trainingReadiness', data, mockDeps)).toBe(1)

      expect(mockDeps.insertRawRecord).toHaveBeenCalledWith(user, {
        data,
        external_id: 'garmin-tr-2025-01-15',
        record_type: 'garmin_training_readiness',
        recorded_at: noonUTC('2025-01-15'),
        source: 'garmin',
      })
      expect(mockDeps.insertTimeSeries).toHaveBeenCalledWith(user, [
        {
          metric: 'training_readiness',
          source: 'garmin',
          time: noonUTC('2025-01-15'),
          unit: 'score',
          value: 72,
        },
      ])
    })

    test('an entry without calendarDate is dated by the requested day', async () => {
      expect(await processGarminData(user, 'trainingReadiness', { score: 55 }, mockDeps, '2025-01-15')).toBe(
        1,
      )

      expect(mockDeps.insertTimeSeries).toHaveBeenCalledWith(user, [
        {
          metric: 'training_readiness',
          source: 'garmin',
          time: noonUTC('2025-01-15'),
          unit: 'score',
          value: 55,
        },
      ])
    })

    test('skips time series when the score is 0 or null', async () => {
      await processGarminData(user, 'trainingReadiness', [entry({ score: 0 })], mockDeps)
      await processGarminData(user, 'trainingReadiness', [entry({ score: null })], mockDeps)

      expect(mockDeps.insertRawRecord).toHaveBeenCalledTimes(2)
      expect(mockDeps.insertTimeSeries).not.toHaveBeenCalled()
      expect(mockDeps.auditWarn).not.toHaveBeenCalled()
    })

    test('stores an answer it cannot read before warning about it', async () => {
      const data = { readiness: { value: 72 } }

      expect(await processGarminData(user, 'trainingReadiness', data, mockDeps, '2025-01-15')).toBe(1)

      expect(mockDeps.insertRawRecord).toHaveBeenCalledWith(user, {
        data,
        external_id: 'garmin-tr-2025-01-15',
        record_type: 'garmin_training_readiness',
        recorded_at: noonUTC('2025-01-15'),
        source: 'garmin',
      })
      expect(mockDeps.insertTimeSeries).not.toHaveBeenCalled()
      expect(mockDeps.auditWarn).toHaveBeenCalledWith(
        user,
        'sync',
        expect.stringContaining('trainingReadiness'),
        expect.objectContaining({ data_type: 'trainingReadiness', date: '2025-01-15', keys: ['readiness'] }),
      )
    })

    test('an empty answer is stored without a warning', async () => {
      expect(await processGarminData(user, 'trainingReadiness', [], mockDeps, '2025-01-15')).toBe(1)

      expect(mockDeps.insertRawRecord).toHaveBeenCalledWith(
        user,
        expect.objectContaining({ data: { entries: [] }, external_id: 'garmin-tr-2025-01-15' }),
      )
      expect(mockDeps.auditWarn).not.toHaveBeenCalled()
    })

    test.each(['', '  ', null])('a blank answer (%j) is neither stored nor warned about', async (data) => {
      expect(await processGarminData(user, 'trainingReadiness', data, mockDeps, '2025-01-15')).toBe(0)
      expect(mockDeps.insertRawRecord).not.toHaveBeenCalled()
      expect(mockDeps.auditWarn).not.toHaveBeenCalled()
    })

    test('without any date it returns 0 and warns', async () => {
      expect(await processGarminData(user, 'trainingReadiness', { overallScore: 72 }, mockDeps)).toBe(0)
      expect(mockDeps.insertRawRecord).not.toHaveBeenCalled()
      expect(mockDeps.auditWarn).toHaveBeenCalledWith(
        user,
        'sync',
        expect.any(String),
        expect.objectContaining({ data_type: 'trainingReadiness' }),
      )
    })
  })

  describe('intensityMinutes', () => {
    const imPayload = (overrides: Record<string, unknown> = {}) => ({
      calendarDate: '2025-01-15',
      endDayMinutes: 95,
      moderateMinutes: 30,
      startDayMinutes: 50,
      vigorousMinutes: 15,
      weekGoal: 150,
      weeklyModerate: 60,
      weeklyTotal: 110,
      weeklyVigorous: 25,
      ...overrides,
    })

    test('inserts raw record with correct fields', async () => {
      const data = imPayload()

      await processGarminData(user, 'intensityMinutes', data, mockDeps)

      expect(mockDeps.insertRawRecord).toHaveBeenCalledWith(user, {
        data,
        external_id: 'garmin-im-2025-01-15',
        record_type: 'garmin_intensity_minutes',
        recorded_at: noonUTC('2025-01-15'),
        source: 'garmin',
      })
    })

    test('inserts intensity_minutes = moderate + vigorous*2 from moderateMinutes/vigorousMinutes', async () => {
      await processGarminData(user, 'intensityMinutes', imPayload(), mockDeps)

      expect(mockDeps.insertTimeSeries).toHaveBeenCalledWith(user, [
        {
          metric: 'intensity_minutes',
          source: 'garmin',
          time: noonUTC('2025-01-15'),
          unit: 'min',
          value: 60,
        },
      ])
      expect(mockDeps.auditWarn).not.toHaveBeenCalled()
    })

    test('still reads the daily summary names the Personal API path maps to', async () => {
      const data = { calendarDate: '2025-01-15', moderateIntensityMinutes: 30, vigorousIntensityMinutes: 15 }

      await processGarminData(user, 'intensityMinutes', data, mockDeps)

      expect(mockDeps.insertTimeSeries).toHaveBeenCalledWith(user, [
        {
          metric: 'intensity_minutes',
          source: 'garmin',
          time: noonUTC('2025-01-15'),
          unit: 'min',
          value: 60,
        },
      ])
    })

    test('handles only moderate minutes', async () => {
      await processGarminData(user, 'intensityMinutes', imPayload({ vigorousMinutes: 0 }), mockDeps)

      expect(mockDeps.insertTimeSeries).toHaveBeenCalledWith(user, [
        {
          metric: 'intensity_minutes',
          source: 'garmin',
          time: noonUTC('2025-01-15'),
          unit: 'min',
          value: 30,
        },
      ])
    })

    test('handles only vigorous minutes', async () => {
      await processGarminData(user, 'intensityMinutes', imPayload({ moderateMinutes: null }), mockDeps)

      expect(mockDeps.insertTimeSeries).toHaveBeenCalledWith(user, [
        {
          metric: 'intensity_minutes',
          source: 'garmin',
          time: noonUTC('2025-01-15'),
          unit: 'min',
          value: 30,
        },
      ])
    })

    test('skips time series when both are 0', async () => {
      await processGarminData(
        user,
        'intensityMinutes',
        imPayload({ moderateMinutes: 0, vigorousMinutes: 0 }),
        mockDeps,
      )

      expect(mockDeps.insertTimeSeries).not.toHaveBeenCalled()
      expect(mockDeps.auditWarn).not.toHaveBeenCalled()
    })

    test('a payload with none of the minute fields is stored and warned about', async () => {
      const data = { calendarDate: '2025-01-15', minutes: { moderate: 30 } }

      expect(await processGarminData(user, 'intensityMinutes', data, mockDeps)).toBe(1)

      expect(mockDeps.insertRawRecord).toHaveBeenCalled()
      expect(mockDeps.insertTimeSeries).not.toHaveBeenCalled()
      expect(mockDeps.auditWarn).toHaveBeenCalledWith(
        user,
        'sync',
        expect.stringContaining('intensityMinutes'),
        expect.objectContaining({ data_type: 'intensityMinutes', date: '2025-01-15' }),
      )
    })

    test('without calendarDate it is kept under the requested date and warned about', async () => {
      const data = { moderateMinutes: 30, vigorousMinutes: 15 }

      expect(await processGarminData(user, 'intensityMinutes', data, mockDeps, '2025-01-15')).toBe(0)

      expect(mockDeps.insertRawRecord).toHaveBeenCalledWith(user, {
        data,
        external_id: 'garmin-im-2025-01-15',
        record_type: 'garmin_intensity_minutes',
        recorded_at: noonUTC('2025-01-15'),
        source: 'garmin',
      })
      expect(mockDeps.auditWarn).toHaveBeenCalledWith(
        user,
        'sync',
        expect.any(String),
        expect.objectContaining({ data_type: 'intensityMinutes' }),
      )
    })

    test('a blank answer is neither stored nor warned about', async () => {
      expect(await processGarminData(user, 'intensityMinutes', '', mockDeps, '2025-01-15')).toBe(0)
      expect(mockDeps.insertRawRecord).not.toHaveBeenCalled()
      expect(mockDeps.auditWarn).not.toHaveBeenCalled()
    })

    test('returns 1 on success', async () => {
      expect(await processGarminData(user, 'intensityMinutes', imPayload(), mockDeps)).toBe(1)
    })
  })
})

describe('processActivityDetail', () => {
  const user = 'testuser'

  beforeEach(() => {
    vi.clearAllMocks()
  })

  const makeDetail = (
    overrides: Partial<GarminActivityDetailResponse> = {},
  ): GarminActivityDetailResponse => ({
    activityDetailMetrics: [
      { metrics: [70, 0, 14, 1700000001000, 25, 0, 0, 0, 0, 72, 0, 0] },
      { metrics: [69, 0, 13, 1700000002000, 30, 1, 1, 0, 0, 68, 0, 0] },
      { metrics: [68, 0, 12, 1700000003000, 20, 2, 2, 0, 0, 65, 0, 0] },
    ],
    activityId: 99999,
    metricDescriptors: [
      { key: 'directBodyBattery', metricsIndex: 0, unit: { key: 'dimensionless' } },
      { key: 'sumMovingDuration', metricsIndex: 1, unit: { key: 'second' } },
      { key: 'directRespirationRate', metricsIndex: 2, unit: { key: 'breathsPerMinute' } },
      { key: 'directTimestamp', metricsIndex: 3, unit: { key: 'gmt' } },
      { key: 'directCurrentStress', metricsIndex: 4, unit: { key: 'dimensionless' } },
      { key: 'sumDuration', metricsIndex: 5, unit: { key: 'second' } },
      { key: 'sumElapsedDuration', metricsIndex: 6, unit: { key: 'second' } },
      { key: 'connectIQDeveloperField-07', metricsIndex: 7, unit: { key: 'dimensionless' } },
      { key: 'connectIQDeveloperField-08', metricsIndex: 8, unit: { key: 'dimensionless' } },
      { key: 'directHeartRate', metricsIndex: 9, unit: { key: 'bpm' } },
      { key: 'connectIQDeveloperField-06', metricsIndex: 10, unit: { key: 'dimensionless' } },
      { key: 'connectIQDeveloperField-09', metricsIndex: 11, unit: { key: 'dimensionless' } },
    ],
    ...overrides,
  })

  test('extracts stress, HR, respiration, body_battery from detail data', async () => {
    await processActivityDetail(user, makeDetail(), { deps: mockDeps })

    const points = vi.mocked(mockDeps.insertTimeSeries).mock.calls[0]![1]

    // 3 entries × 4 metrics = 12 points
    expect(points).toHaveLength(12)

    const t1 = new Date(1700000001000)
    expect(points).toEqual(
      expect.arrayContaining([
        { metric: 'stress_level', source: 'garmin', time: t1, unit: 'score', value: 25 },
        { metric: 'heart_rate', source: 'garmin', time: t1, unit: 'bpm', value: 72 },
        { metric: 'respiratory_rate', source: 'garmin', time: t1, unit: 'brpm', value: 14 },
        { metric: 'body_battery', source: 'garmin', time: t1, unit: 'score', value: 70 },
      ]),
    )
  })

  test('stores raw record', async () => {
    await processActivityDetail(user, makeDetail(), { deps: mockDeps })

    expect(mockDeps.insertRawRecord).toHaveBeenCalledWith(user, {
      data: expect.objectContaining({ activityId: 99999 }),
      external_id: 'garmin-activity-detail-99999',
      record_type: 'garmin_activity_detail',
      recorded_at: new Date(1700000001000),
      source: 'garmin',
    })
  })

  test('returns number of time series points inserted', async () => {
    const result = await processActivityDetail(user, makeDetail(), { deps: mockDeps })
    expect(result).toBe(12)
  })

  test('skips metrics with zero values', async () => {
    const detail = makeDetail({
      activityDetailMetrics: [{ metrics: [0, 0, 0, 1700000001000, 0, 0, 0, 0, 0, 72, 0, 0] }],
    })

    await processActivityDetail(user, detail, { deps: mockDeps })

    const points = vi.mocked(mockDeps.insertTimeSeries).mock.calls[0]![1]
    // Only HR should be present (stress=0, resp=0, bb=0 are skipped)
    expect(points).toHaveLength(1)
    expect(points[0]).toMatchObject({ metric: 'heart_rate', value: 72 })
  })

  test('skips metrics with null values', async () => {
    const detail = makeDetail({
      activityDetailMetrics: [
        {
          metrics: [
            null as unknown as number,
            0,
            null as unknown as number,
            1700000001000,
            15,
            0,
            0,
            0,
            0,
            null as unknown as number,
            0,
            0,
          ],
        },
      ],
    })

    await processActivityDetail(user, detail, { deps: mockDeps })

    const points = vi.mocked(mockDeps.insertTimeSeries).mock.calls[0]![1]
    expect(points).toHaveLength(1)
    expect(points[0]).toMatchObject({ metric: 'stress_level', value: 15 })
  })

  test('handles missing metric descriptors gracefully', async () => {
    const detail = makeDetail({
      metricDescriptors: [
        { key: 'directTimestamp', metricsIndex: 0, unit: { key: 'gmt' } },
        { key: 'directCurrentStress', metricsIndex: 1, unit: { key: 'dimensionless' } },
      ],
      activityDetailMetrics: [{ metrics: [1700000001000, 42] }],
    })

    await processActivityDetail(user, detail, { deps: mockDeps })

    const points = vi.mocked(mockDeps.insertTimeSeries).mock.calls[0]![1]
    expect(points).toHaveLength(1)
    expect(points[0]).toMatchObject({ metric: 'stress_level', value: 42 })
  })

  test('returns 0 for empty activityDetailMetrics', async () => {
    const detail = makeDetail({ activityDetailMetrics: [] })
    const result = await processActivityDetail(user, detail, { deps: mockDeps })
    expect(result).toBe(0)
    expect(mockDeps.insertTimeSeries).not.toHaveBeenCalled()
  })

  test('returns 0 when no timestamp descriptor exists', async () => {
    const detail = makeDetail({
      metricDescriptors: [{ key: 'directCurrentStress', metricsIndex: 0, unit: { key: 'dimensionless' } }],
      activityDetailMetrics: [{ metrics: [25] }],
    })

    const result = await processActivityDetail(user, detail, { deps: mockDeps })
    expect(result).toBe(0)
    expect(mockDeps.insertTimeSeries).not.toHaveBeenCalled()
  })

  test('uses dynamic index lookup from metricDescriptors', async () => {
    // Shuffle indices — stress at 0, timestamp at 1, HR at 2
    const detail = makeDetail({
      metricDescriptors: [
        { key: 'directCurrentStress', metricsIndex: 0, unit: { key: 'dimensionless' } },
        { key: 'directTimestamp', metricsIndex: 1, unit: { key: 'gmt' } },
        { key: 'directHeartRate', metricsIndex: 2, unit: { key: 'bpm' } },
      ],
      activityDetailMetrics: [{ metrics: [35, 1700000001000, 80] }],
    })

    await processActivityDetail(user, detail, { deps: mockDeps })

    const points = vi.mocked(mockDeps.insertTimeSeries).mock.calls[0]![1]
    expect(points).toHaveLength(2)
    expect(points).toEqual(
      expect.arrayContaining([
        expect.objectContaining({ metric: 'stress_level', value: 35 }),
        expect.objectContaining({ metric: 'heart_rate', value: 80 }),
      ]),
    )
  })

  test('extracts running dynamics metrics (cadence, stride, power, etc)', async () => {
    const detail: GarminActivityDetailResponse = {
      activityDetailMetrics: [
        {
          metrics: [
            { source: '1.7E12', parsedValue: 1700000001000 }, // directTimestamp
            { source: '167.0', parsedValue: 167 }, // directDoubleCadence
            87.3, // directStrideLength (cm)
            { source: '290.0', parsedValue: 290 }, // directGroundContactTime
            9.09, // directVerticalRatio
            161.2, // directElevation
            { source: '362.0', parsedValue: 362 }, // directPower
            2.42, // directSpeed
            7.94, // directVerticalOscillation
            -0.2, // directVerticalSpeed (negative = descending)
            2.43, // directGradeAdjustedSpeed
          ],
        },
      ],
      activityId: 88888,
      metricDescriptors: [
        { key: 'directTimestamp', metricsIndex: 0, unit: { key: 'gmt' } },
        { key: 'directDoubleCadence', metricsIndex: 1, unit: { key: 'spm' } },
        { key: 'directStrideLength', metricsIndex: 2, unit: { key: 'centimeter' } },
        { key: 'directGroundContactTime', metricsIndex: 3, unit: { key: 'ms' } },
        { key: 'directVerticalRatio', metricsIndex: 4, unit: { key: 'dimensionless' } },
        { key: 'directElevation', metricsIndex: 5, unit: { key: 'meter' } },
        { key: 'directPower', metricsIndex: 6, unit: { key: 'watt' } },
        { key: 'directSpeed', metricsIndex: 7, unit: { key: 'mps' } },
        { key: 'directVerticalOscillation', metricsIndex: 8, unit: { key: 'centimeter' } },
        { key: 'directVerticalSpeed', metricsIndex: 9, unit: { key: 'mps' } },
        { key: 'directGradeAdjustedSpeed', metricsIndex: 10, unit: { key: 'mps' } },
      ],
    }

    await processActivityDetail(user, detail, { deps: mockDeps })

    const points = vi.mocked(mockDeps.insertTimeSeries).mock.calls[0]![1]
    const t = new Date(1700000001000)

    expect(points).toEqual(
      expect.arrayContaining([
        { metric: 'run_cadence', source: 'garmin', time: t, unit: 'spm', value: 167 },
        { metric: 'stride_length', source: 'garmin', time: t, unit: 'm', value: 0.873 },
        { metric: 'ground_contact_time', source: 'garmin', time: t, unit: 'ms', value: 290 },
        { metric: 'vertical_ratio', source: 'garmin', time: t, unit: 'percent', value: 9.09 },
        { metric: 'elevation', source: 'garmin', time: t, unit: 'm', value: 161.2 },
        { metric: 'power', source: 'garmin', time: t, unit: 'W', value: 362 },
        { metric: 'speed', source: 'garmin', time: t, unit: 'm/s', value: 2.42 },
        { metric: 'vertical_oscillation', source: 'garmin', time: t, unit: 'cm', value: 7.94 },
        { metric: 'vertical_speed', source: 'garmin', time: t, unit: 'm/s', value: -0.2 },
        { metric: 'grade_adjusted_speed', source: 'garmin', time: t, unit: 'm/s', value: 2.43 },
      ]),
    )
  })

  test('handles parsedValue objects in metric values', async () => {
    const detail: GarminActivityDetailResponse = {
      activityDetailMetrics: [
        {
          metrics: [
            { source: '1.7E12', parsedValue: 1700000001000 },
            { source: '74.0', parsedValue: 74 },
          ],
        },
      ],
      activityId: 77777,
      metricDescriptors: [
        { key: 'directTimestamp', metricsIndex: 0, unit: { key: 'gmt' } },
        { key: 'directHeartRate', metricsIndex: 1, unit: { key: 'bpm' } },
      ],
    }

    await processActivityDetail(user, detail, { deps: mockDeps })

    const points = vi.mocked(mockDeps.insertTimeSeries).mock.calls[0]![1]
    expect(points).toHaveLength(1)
    expect(points[0]).toMatchObject({ metric: 'heart_rate', value: 74 })
  })

  test('allows negative elevation values', async () => {
    const detail: GarminActivityDetailResponse = {
      activityDetailMetrics: [{ metrics: [1700000001000, -10.5] }],
      activityId: 66666,
      metricDescriptors: [
        { key: 'directTimestamp', metricsIndex: 0, unit: { key: 'gmt' } },
        { key: 'directElevation', metricsIndex: 1, unit: { key: 'meter' } },
      ],
    }

    await processActivityDetail(user, detail, { deps: mockDeps })

    const points = vi.mocked(mockDeps.insertTimeSeries).mock.calls[0]![1]
    expect(points).toHaveLength(1)
    expect(points[0]).toMatchObject({ metric: 'elevation', value: -10.5 })
  })

  test('converts stride length from cm to m', async () => {
    const detail: GarminActivityDetailResponse = {
      activityDetailMetrics: [{ metrics: [1700000001000, 95.5] }],
      activityId: 55555,
      metricDescriptors: [
        { key: 'directTimestamp', metricsIndex: 0, unit: { key: 'gmt' } },
        { key: 'directStrideLength', metricsIndex: 1, unit: { key: 'centimeter' } },
      ],
    }

    await processActivityDetail(user, detail, { deps: mockDeps })

    const points = vi.mocked(mockDeps.insertTimeSeries).mock.calls[0]![1]
    expect(points).toHaveLength(1)
    expect(points[0]).toMatchObject({ metric: 'stride_length', value: 0.955 })
  })

  test('extracts GPS locations and soft-deletes other sources', async () => {
    // GPS points 61s apart — both should be included (> 60s downsample interval)
    const detail: GarminActivityDetailResponse = {
      activityDetailMetrics: [
        { metrics: [1700000001000, 57.65, 12.62] },
        { metrics: [1700000062000, 57.66, 12.63] },
      ],
      activityId: 44444,
      metricDescriptors: [
        { key: 'directTimestamp', metricsIndex: 0, unit: { key: 'gmt' } },
        { key: 'directLatitude', metricsIndex: 1, unit: { key: 'dd' } },
        { key: 'directLongitude', metricsIndex: 2, unit: { key: 'dd' } },
      ],
    }

    await processActivityDetail(user, detail, { deps: mockDeps })

    // Should soft-delete every non-garmin source in the time range
    expect(mockDeps.softDeleteSupersededLocations).toHaveBeenCalledWith(
      user,
      activityTrackSources,
      new Date(1700000001000),
      new Date(1700000062000),
    )

    // Should batch-insert 2 GPS points
    expect(mockDeps.insertLocations).toHaveBeenCalledWith(user, [
      { lat: 57.65, lon: 12.62, source: 'garmin', time: new Date(1700000001000) },
      { lat: 57.66, lon: 12.63, source: 'garmin', time: new Date(1700000062000) },
    ])
  })

  test('extends GPS precedence to the full activity span', async () => {
    const detail: GarminActivityDetailResponse = {
      activityDetailMetrics: [
        { metrics: [1700000060000, 57.65, 12.62] },
        { metrics: [1700000120000, 57.66, 12.63] },
      ],
      activityId: 44445,
      metricDescriptors: [
        { key: 'directTimestamp', metricsIndex: 0, unit: { key: 'gmt' } },
        { key: 'directLatitude', metricsIndex: 1, unit: { key: 'dd' } },
        { key: 'directLongitude', metricsIndex: 2, unit: { key: 'dd' } },
      ],
    }

    // The activity starts before and ends after the downsampled track
    await processActivityDetail(user, detail, {
      activitySpan: { end: new Date(1700000180000), start: new Date(1700000000000) },
      deps: mockDeps,
    })

    expect(mockDeps.softDeleteSupersededLocations).toHaveBeenCalledWith(
      user,
      activityTrackSources,
      new Date(1700000000000),
      new Date(1700000180000),
    )
  })

  test('audits how many foreign points the Garmin track replaced', async () => {
    vi.mocked(mockDeps.softDeleteSupersededLocations).mockResolvedValueOnce(7)
    const detail: GarminActivityDetailResponse = {
      activityDetailMetrics: [{ metrics: [1700000001000, 57.65, 12.62] }],
      activityId: 44446,
      metricDescriptors: [
        { key: 'directTimestamp', metricsIndex: 0, unit: { key: 'gmt' } },
        { key: 'directLatitude', metricsIndex: 1, unit: { key: 'dd' } },
        { key: 'directLongitude', metricsIndex: 2, unit: { key: 'dd' } },
      ],
    }

    await processActivityDetail(user, detail, { deps: mockDeps })

    expect(mockDeps.auditInfo).toHaveBeenCalledWith(
      user,
      'sync',
      expect.stringContaining('7 location point(s)'),
      expect.objectContaining({ garmin_activity_id: 44446 }),
    )
  })

  test('does not audit when nothing was replaced', async () => {
    const detail: GarminActivityDetailResponse = {
      activityDetailMetrics: [{ metrics: [1700000001000, 57.65, 12.62] }],
      activityId: 44447,
      metricDescriptors: [
        { key: 'directTimestamp', metricsIndex: 0, unit: { key: 'gmt' } },
        { key: 'directLatitude', metricsIndex: 1, unit: { key: 'dd' } },
        { key: 'directLongitude', metricsIndex: 2, unit: { key: 'dd' } },
      ],
    }

    await processActivityDetail(user, detail, { deps: mockDeps })

    expect(mockDeps.auditInfo).not.toHaveBeenCalled()
  })

  test('keeps all GPS points (no downsampling)', async () => {
    const detail: GarminActivityDetailResponse = {
      activityDetailMetrics: [
        { metrics: [1700000001000, 57.65, 12.62] },
        { metrics: [1700000030000, 57.66, 12.63] },
        { metrics: [1700000059000, 57.67, 12.64] },
      ],
      activityId: 33333,
      metricDescriptors: [
        { key: 'directTimestamp', metricsIndex: 0, unit: { key: 'gmt' } },
        { key: 'directLatitude', metricsIndex: 1, unit: { key: 'dd' } },
        { key: 'directLongitude', metricsIndex: 2, unit: { key: 'dd' } },
      ],
    }

    await processActivityDetail(user, detail, { deps: mockDeps })

    expect(mockDeps.insertLocations).toHaveBeenCalledWith(user, [
      { lat: 57.65, lon: 12.62, source: 'garmin', time: new Date(1700000001000) },
      { lat: 57.66, lon: 12.63, source: 'garmin', time: new Date(1700000030000) },
      { lat: 57.67, lon: 12.64, source: 'garmin', time: new Date(1700000059000) },
    ])
  })

  test('does not insert GPS when latitude/longitude are 0', async () => {
    const detail: GarminActivityDetailResponse = {
      activityDetailMetrics: [{ metrics: [1700000001000, 0, 0] }],
      activityId: 22222,
      metricDescriptors: [
        { key: 'directTimestamp', metricsIndex: 0, unit: { key: 'gmt' } },
        { key: 'directLatitude', metricsIndex: 1, unit: { key: 'dd' } },
        { key: 'directLongitude', metricsIndex: 2, unit: { key: 'dd' } },
      ],
    }

    await processActivityDetail(user, detail, { deps: mockDeps })

    expect(mockDeps.insertLocations).not.toHaveBeenCalled()
    expect(mockDeps.softDeleteSupersededLocations).not.toHaveBeenCalled()
  })

  test('falls back to geoPolylineDTO when metrics lack lat/lon', async () => {
    const detail: GarminActivityDetailResponse = {
      activityDetailMetrics: [{ metrics: [1700000001000, 120] }, { metrics: [1700000062000, 125] }],
      activityId: 55555,
      geoPolylineDTO: {
        polyline: [
          { lat: 57.65, lon: 12.62, timestampGMT: 1700000001000 },
          { lat: 57.66, lon: 12.63, timestampGMT: 1700000062000 },
        ],
      },
      metricDescriptors: [
        { key: 'directTimestamp', metricsIndex: 0, unit: { key: 'gmt' } },
        { key: 'directHeartRate', metricsIndex: 1, unit: { key: 'bpm' } },
      ],
    }

    await processActivityDetail(user, detail, { deps: mockDeps })

    expect(mockDeps.insertLocations).toHaveBeenCalledWith(user, [
      { lat: 57.65, lon: 12.62, source: 'garmin', time: new Date(1700000001000) },
      { lat: 57.66, lon: 12.63, source: 'garmin', time: new Date(1700000062000) },
    ])
  })

  test('prefers metric GPS over polyline when both present', async () => {
    const detail: GarminActivityDetailResponse = {
      activityDetailMetrics: [
        { metrics: [1700000001000, 57.65, 12.62] },
        { metrics: [1700000062000, 57.66, 12.63] },
      ],
      activityId: 66666,
      geoPolylineDTO: {
        polyline: [{ lat: 99.0, lon: 99.0, timestampGMT: 1700000001000 }],
      },
      metricDescriptors: [
        { key: 'directTimestamp', metricsIndex: 0, unit: { key: 'gmt' } },
        { key: 'directLatitude', metricsIndex: 1, unit: { key: 'dd' } },
        { key: 'directLongitude', metricsIndex: 2, unit: { key: 'dd' } },
      ],
    }

    await processActivityDetail(user, detail, { deps: mockDeps })

    // Should use metric GPS (57.65), not polyline (99.0)
    expect(mockDeps.insertLocations).toHaveBeenCalledWith(user, [
      { lat: 57.65, lon: 12.62, source: 'garmin', time: new Date(1700000001000) },
      { lat: 57.66, lon: 12.63, source: 'garmin', time: new Date(1700000062000) },
    ])
  })

  const gpsDetail: GarminActivityDetailResponse = {
    activityDetailMetrics: [
      { metrics: [1700000001000, 57.65, 12.62, 10.5] },
      { metrics: [1700000002000, 57.6501, 12.6201, { parsedValue: 11, source: 'x' }] },
      { metrics: [1700000003000, 0, 0, 12] },
    ],
    activityId: 33333,
    metricDescriptors: [
      { key: 'directTimestamp', metricsIndex: 0, unit: { key: 'gmt' } },
      { key: 'directLatitude', metricsIndex: 1, unit: { key: 'dd' } },
      { key: 'directLongitude', metricsIndex: 2, unit: { key: 'dd' } },
      { key: 'directElevation', metricsIndex: 3, unit: { key: 'meter' } },
    ],
  }

  test('writes a track with M from the activity start when given an activity id', async () => {
    const onTrackWritten = vi.fn()
    await processActivityDetail(user, gpsDetail, {
      activityId: 'act-1',
      activitySpan: { end: new Date(1700000600000), start: new Date(1700000000000) },
      activityStart: new Date(1700000000000),
      deps: mockDeps,
      onTrackWritten,
    })

    expect(mockDeps.upsertActivityTrack).toHaveBeenCalledWith(user, {
      activity_id: 'act-1',
      ewkt: 'SRID=4326;LINESTRING ZM(12.62 57.65 10.5 1, 12.6201 57.6501 11 2)',
      full_resolution: true,
      source: 'garmin',
    })
    expect(onTrackWritten).toHaveBeenCalledWith(user, 'act-1')
  })

  test('takes the M origin from the activity start, not the span', async () => {
    await processActivityDetail(user, gpsDetail, {
      activityId: 'act-1',
      activityStart: new Date(1700000000000),
      deps: mockDeps,
    })

    expect(vi.mocked(mockDeps.upsertActivityTrack).mock.calls[0]![1].ewkt).toBe(
      'SRID=4326;LINESTRING ZM(12.62 57.65 10.5 1, 12.6201 57.6501 11 2)',
    )
  })

  test('writes a track from the polyline when the detail has no metrics', async () => {
    const onTrackWritten = vi.fn()
    const detail: GarminActivityDetailResponse = {
      activityDetailMetrics: [],
      activityId: 77777,
      geoPolylineDTO: {
        polyline: [
          { lat: 57.65, lon: 12.62, timestampGMT: 1700000001000 },
          { lat: 57.66, lon: 12.63, timestampGMT: 1700000062000 },
        ],
      },
      metricDescriptors: [],
    }

    const points = await processActivityDetail(user, detail, {
      activityId: 'act-2',
      activityStart: new Date(1700000000000),
      deps: mockDeps,
      onTrackWritten,
    })

    expect(points).toBe(0)
    expect(mockDeps.insertRawRecord).not.toHaveBeenCalled()
    expect(mockDeps.upsertActivityTrack).toHaveBeenCalledWith(user, {
      activity_id: 'act-2',
      ewkt: 'SRID=4326;LINESTRING ZM(12.62 57.65 0 1, 12.63 57.66 0 62)',
      full_resolution: true,
      source: 'garmin',
    })
    expect(onTrackWritten).toHaveBeenCalledWith(user, 'act-2')
  })

  test('writes no track without an activity id', async () => {
    await processActivityDetail(user, gpsDetail, { deps: mockDeps })
    expect(mockDeps.upsertActivityTrack).not.toHaveBeenCalled()
  })
})

describe('processActivityFit', () => {
  const user = 'testuser'
  const semicircles = (degrees: number): number => Math.round((degrees * 2 ** 31) / 180)
  const start = new Date(1700000000000)

  beforeEach(() => {
    vi.clearAllMocks()
  })

  const fit: FitActivity = {
    exerciseTitles: [],
    fileIds: [{ manufacturer: 'garmin', type: 'activity' }],
    laps: [{ totalElapsedTime: 2 }],
    records: [
      {
        enhancedAltitude: 10.5,
        heartRate: 120,
        positionLat: semicircles(57.65),
        positionLong: semicircles(12.62),
        timestamp: new Date(1700000001000),
      },
      {
        enhancedAltitude: 11,
        enhancedRespirationRate: 21.5,
        heartRate: 121,
        positionLat: semicircles(57.6501),
        positionLong: semicircles(12.6201),
        timestamp: new Date(1700000002000),
      },
    ],
    sessions: [{ sport: 'cycling', totalElapsedTime: 2 }],
    sets: [],
  }

  test('writes the time series, GPS with precedence over the span, the track and the callback', async () => {
    const onTrackWritten = vi.fn()
    const activitySpan = { end: new Date(1700000600000), start }
    vi.mocked(mockDeps.softDeleteSupersededLocations).mockResolvedValueOnce(3)

    const count = await processActivityFit(
      user,
      { fit, garminActivityId: 4242 },
      { activityId: 'act-1', activitySpan, activityStart: start, deps: mockDeps, onTrackWritten },
    )

    expect(count).toBe(5)
    expect(mockDeps.insertTimeSeries).toHaveBeenCalledWith(user, [
      { metric: 'heart_rate', source: 'garmin', time: new Date(1700000001000), unit: 'bpm', value: 120 },
      { metric: 'elevation', source: 'garmin', time: new Date(1700000001000), unit: 'm', value: 10.5 },
      { metric: 'heart_rate', source: 'garmin', time: new Date(1700000002000), unit: 'bpm', value: 121 },
      {
        metric: 'respiratory_rate',
        source: 'garmin',
        time: new Date(1700000002000),
        unit: 'brpm',
        value: 21.5,
      },
      { metric: 'elevation', source: 'garmin', time: new Date(1700000002000), unit: 'm', value: 11 },
    ])
    expect(mockDeps.softDeleteSupersededLocations).toHaveBeenCalledWith(
      user,
      activityTrackSources,
      activitySpan.start,
      activitySpan.end,
    )
    const locations = vi.mocked(mockDeps.insertLocations).mock.calls[0]![1]
    expect(locations).toHaveLength(2)
    expect(locations[0]).toMatchObject({ source: 'garmin', time: new Date(1700000001000) })
    expect(locations[0]!.lat).toBeCloseTo(57.65, 6)
    expect(mockDeps.auditInfo).toHaveBeenCalledWith(
      user,
      'sync',
      expect.stringContaining('3 location point(s)'),
      expect.objectContaining({ garmin_activity_id: 4242 }),
    )
    expect(mockDeps.upsertActivityTrack).toHaveBeenCalledWith(user, {
      activity_id: 'act-1',
      ewkt: 'SRID=4326;LINESTRING ZM(12.62 57.65 10.5 1, 12.6201 57.6501 11 2)',
      full_resolution: true,
      source: 'garmin',
    })
    expect(onTrackWritten).toHaveBeenCalledWith(user, 'act-1')
  })

  test('the raw record holds only the summary, under its own type and id', async () => {
    await processActivityFit(user, { fit, garminActivityId: 4242 }, { activityStart: start, deps: mockDeps })

    expect(mockDeps.insertRawRecord).toHaveBeenCalledWith(user, {
      data: {
        file_id: [{ manufacturer: 'garmin', type: 'activity' }],
        exercise_titles: [],
        laps: [{ totalElapsedTime: 2 }],
        record_count: 2,
        sessions: [{ sport: 'cycling', totalElapsedTime: 2 }],
        sets: [],
      },
      external_id: 'garmin-activity-fit-4242',
      record_type: 'garmin_activity_fit',
      recorded_at: new Date(1700000001000),
      source: 'garmin',
    })
  })

  test('the raw record takes the id it is given instead', async () => {
    await processActivityFit(
      user,
      { fit, garminActivityId: 4242, rawExternalId: 'garmin-file-1-2' },
      { activityStart: start, deps: mockDeps },
    )

    expect(mockDeps.insertRawRecord).toHaveBeenCalledWith(
      user,
      expect.objectContaining({ external_id: 'garmin-file-1-2', record_type: 'garmin_activity_fit' }),
    )
  })

  test('writes no track without an activity id', async () => {
    await processActivityFit(user, { fit, garminActivityId: 4242 }, { activityStart: start, deps: mockDeps })

    expect(mockDeps.upsertActivityTrack).not.toHaveBeenCalled()
  })

  describe('strength sets', () => {
    const catalog = loadExerciseCatalog()
    const strengthFit: FitActivity = {
      ...fit,
      exerciseTitles: [{ messageIndex: 0, wktStepName: 'Star jumps' }],
      sets: [
        {
          category: ['benchPress'],
          categorySubtype: [1],
          repetitions: 8,
          setType: 'active',
          startTime: new Date(1700000010000),
          weight: 60,
        },
        { duration: 60, setType: 'rest', startTime: new Date(1700000040000) },
        {
          category: ['cardio'],
          categorySubtype: [60000],
          repetitions: 20,
          setType: 'active',
          startTime: new Date(1700000100000),
          wktStepIndex: 0,
        },
      ],
    }

    const setDeps = (overrides: Partial<GarminFitSetsDeps> = {}): GarminFitSetsDeps => ({
      aliasActivityData: vi.fn(async (_user, data) => data),
      applyItemValueKeysForWrite: vi.fn(async (_user, _type, data) => ({
        data: { data, mappings: [] },
        success: true as const,
      })),
      loadExerciseCatalog: () => catalog,
      setGarminActivityFitSets: vi.fn().mockResolvedValue(true),
      ...overrides,
    })

    const run = (fitSets: GarminFitSetsDeps, file: FitActivity = strengthFit) =>
      processActivityFit(
        user,
        { fit: file, garminActivityId: 4242 },
        { activityId: 'act-1', activityStart: start, deps: { ...mockDeps, fitSets } },
      )

    test('stores the named active sets on the row and audits the count', async () => {
      const fitSets = setDeps()

      expect(await run(fitSets)).toBe(5)

      expect(fitSets.applyItemValueKeysForWrite).toHaveBeenCalledWith(user, 'strength_training', {
        sets: [
          { exercise_key: 'barbell_bench_press', reps: 8, weight: 60 },
          { exercise: 'Star jumps', reps: 20 },
        ],
      })
      expect(fitSets.setGarminActivityFitSets).toHaveBeenCalledWith(user, 'act-1', [
        { exercise: 'Barbell Bench Press', reps: 8, weight: 60 },
        { exercise: 'Star jumps', reps: 20 },
      ])
      expect(mockDeps.auditInfo).toHaveBeenCalledWith(
        user,
        'sync',
        '🏋️ Synced 2 sets for Garmin activity 4242 from its FIT file',
      )
    })

    test('names the activity in its audits by the label given', async () => {
      const fitSets = setDeps()

      await processActivityFit(
        user,
        { fit: strengthFit, garminActivityId: 1_788_220_800, label: 'Garmin file garmin-file-123-456' },
        { activityId: 'act-1', activityStart: start, deps: { ...mockDeps, fitSets } },
      )

      expect(mockDeps.auditInfo).toHaveBeenCalledWith(
        user,
        'sync',
        '🏋️ Synced 2 sets for Garmin file garmin-file-123-456 from its FIT file',
      )
    })

    test('audits nothing when the row refused the sets', async () => {
      const fitSets = setDeps({ setGarminActivityFitSets: vi.fn().mockResolvedValue(false) })

      await run(fitSets)

      expect(fitSets.setGarminActivityFitSets).toHaveBeenCalled()
      expect(mockDeps.auditInfo).not.toHaveBeenCalledWith(user, 'sync', expect.stringContaining('sets'))
    })

    test('does nothing for a file without sets, or without an activity id', async () => {
      const fitSets = setDeps()

      await run(fitSets, fit)
      await processActivityFit(
        user,
        { fit: strengthFit, garminActivityId: 4242 },
        { activityStart: start, deps: { ...mockDeps, fitSets } },
      )

      expect(fitSets.applyItemValueKeysForWrite).not.toHaveBeenCalled()
      expect(fitSets.setGarminActivityFitSets).not.toHaveBeenCalled()
    })

    test('a naming failure is audited and the detail is still written', async () => {
      const fitSets = setDeps({
        applyItemValueKeysForWrite: vi.fn().mockResolvedValue({ error: 'no identity', success: false }),
      })

      expect(await run(fitSets)).toBe(5)

      expect(mockDeps.insertTimeSeries).toHaveBeenCalled()
      expect(fitSets.setGarminActivityFitSets).not.toHaveBeenCalled()
      expect(mockDeps.auditError).toHaveBeenCalledWith(
        user,
        'sync',
        'Could not name the FIT sets of Garmin activity 4242',
        { error: 'no identity' },
      )
    })

    test('a thrown error while storing is audited and does not fail the detail', async () => {
      const fitSets = setDeps({ setGarminActivityFitSets: vi.fn().mockRejectedValue(new Error('db down')) })

      expect(await run(fitSets)).toBe(5)

      expect(mockDeps.auditError).toHaveBeenCalledWith(
        user,
        'sync',
        'Failed to store the FIT sets of Garmin activity 4242',
        { error: 'db down' },
      )
    })
  })
})

describe('extractTrackPoints', () => {
  test('takes every sample with coordinates and elevation from the metrics', () => {
    const detail: GarminActivityDetailResponse = {
      activityDetailMetrics: [
        { metrics: [1700000001000, 57.65, 12.62, 10.5] },
        { metrics: [1700000002000, 57.66, 12.63, null] },
        { metrics: [1700000003000, null, 12.64, 12] },
      ],
      activityId: 1,
      metricDescriptors: [
        { key: 'directTimestamp', metricsIndex: 0, unit: { key: 'gmt' } },
        { key: 'directLatitude', metricsIndex: 1, unit: { key: 'dd' } },
        { key: 'directLongitude', metricsIndex: 2, unit: { key: 'dd' } },
        { key: 'directElevation', metricsIndex: 3, unit: { key: 'meter' } },
      ],
    }

    expect(extractTrackPoints(detail)).toEqual([
      { alt: 10.5, lat: 57.65, lon: 12.62, time: new Date(1700000001000) },
      { alt: null, lat: 57.66, lon: 12.63, time: new Date(1700000002000) },
    ])
  })

  test('falls back to geoPolylineDTO when the metrics carry no coordinates', () => {
    const detail: GarminActivityDetailResponse = {
      activityDetailMetrics: [{ metrics: [1700000001000, 72] }],
      activityId: 2,
      geoPolylineDTO: {
        polyline: [
          { altitude: 5, lat: 57.65, lon: 12.62, timestampGMT: 1700000001000 },
          { lat: 57.66, lon: 12.63, timestampGMT: 1700000002000 },
          { lat: 57.67, lon: 12.64, timestampGMT: null },
        ],
      },
      metricDescriptors: [
        { key: 'directTimestamp', metricsIndex: 0, unit: { key: 'gmt' } },
        { key: 'directHeartRate', metricsIndex: 1, unit: { key: 'bpm' } },
      ],
    }

    expect(extractTrackPoints(detail)).toEqual([
      { alt: 5, lat: 57.65, lon: 12.62, time: new Date(1700000001000) },
      { alt: null, lat: 57.66, lon: 12.63, time: new Date(1700000002000) },
    ])
  })
})

describe('extractNumericValue', () => {
  test('returns plain numbers as-is', () => {
    expect(extractNumericValue(42)).toBe(42)
    expect(extractNumericValue(0)).toBe(0)
    expect(extractNumericValue(-5.5)).toBe(-5.5)
  })

  test('extracts parsedValue from objects', () => {
    expect(extractNumericValue({ source: '77.0', parsedValue: 77 })).toBe(77)
    expect(extractNumericValue({ source: '0.0', parsedValue: 0 })).toBe(0)
  })

  test('returns null for null/undefined', () => {
    expect(extractNumericValue(null)).toBeNull()
    expect(extractNumericValue(undefined)).toBeNull()
  })

  test('returns null for non-numeric types', () => {
    expect(extractNumericValue('string')).toBeNull()
    expect(extractNumericValue({})).toBeNull()
  })
})

describe('garminSleepLevelsToStages', () => {
  test('maps Garmin activity levels to Health Connect stages, sorted by start', () => {
    expect(
      garminSleepLevelsToStages([
        { activityLevel: 3, endGMT: '2026-09-24T02:00:00Z', startGMT: '2026-09-24T01:50:00Z' },
        { activityLevel: 2, endGMT: '2026-09-24T01:50:00+02:00', startGMT: '2026-09-24T01:30:00+02:00' },
        { activityLevel: 0, endGMT: '2026-09-23T23:00:00.0', startGMT: '2026-09-23T22:00:00.0' },
        { activityLevel: 1, endGMT: '2026-09-23T22:00:00.0', startGMT: '2026-09-23T21:00:00.0' },
      ]),
    ).toEqual([
      { endTime: '2026-09-23T22:00:00.000Z', stage: 4, startTime: '2026-09-23T21:00:00.000Z' },
      { endTime: '2026-09-23T23:00:00.000Z', stage: 5, startTime: '2026-09-23T22:00:00.000Z' },
      { endTime: '2026-09-23T23:50:00.000Z', stage: 6, startTime: '2026-09-23T23:30:00.000Z' },
      { endTime: '2026-09-24T02:00:00.000Z', stage: 1, startTime: '2026-09-24T01:50:00.000Z' },
    ])
  })

  test('drops unknown levels and unparsable times', () => {
    expect(
      garminSleepLevelsToStages([
        { activityLevel: 7, endGMT: '2026-09-23T22:00:00.0', startGMT: '2026-09-23T21:00:00.0' },
        { activityLevel: 1, endGMT: 'nope', startGMT: '2026-09-23T21:00:00.0' },
        { activityLevel: 0, endGMT: '2026-09-23T23:00:00.0', startGMT: '2026-09-23T22:00:00.0' },
      ]),
    ).toEqual([{ endTime: '2026-09-23T23:00:00.000Z', stage: 5, startTime: '2026-09-23T22:00:00.000Z' }])
  })

  test('returns an empty array for missing levels', () => {
    expect(garminSleepLevelsToStages(null)).toEqual([])
    expect(garminSleepLevelsToStages(undefined)).toEqual([])
  })
})
