/**
 * Runs processGarminData against a real PostgreSQL instance so the
 * activities → activity_type_definitions foreign key is actually enforced:
 * an unmapped Garmin typeKey must degrade to a defined type instead of
 * failing the insert and taking the rest of the batch with it.
 */
import { afterAll, beforeAll, beforeEach, describe, expect, test } from 'vitest'

import type { AddMealInput } from '../../services/meals.ts'

import { query } from '../../db/connection.ts'
import {
  activityTypeExists,
  adoptLegacyActivity,
  deleteGarminActivityWithWrongType,
  getDailyAggregateValue,
  insertActivity,
  insertLocations,
  insertRawRecord,
  insertTimeSeries,
  writeDailyTotals,
} from '../../db/index.ts'
import { softDeleteSupersededLocations } from '../../db/locations.ts'
import { getUserSettings, upsertUserSettings } from '../../db/settings.ts'
import { upsertActivityTrack } from '../../db/tracks.ts'
import { auditError, auditInfo, auditWarn } from '../../services/audit-log.ts'
import { cleanTestDb, getTestUser, startTestDb, stopTestDb } from '../../test/db-test-helper.ts'
import { defaultGarminProcessDeps, processGarminData } from './process.ts'

const CONTAINER_TIMEOUT = 120_000

const { addMeal, deleteMeal, getUserTimezone, landCatalogActivityType, storeGarminHrZones } =
  defaultGarminProcessDeps

const realDeps = {
  activityTypeExists,
  addMeal,
  adoptLegacyActivity,
  auditError,
  auditInfo,
  auditWarn,
  deleteGarminActivityWithWrongType,
  deleteMeal,
  getUserTimezone,
  insertActivity,
  insertLocations,
  insertRawRecord,
  insertTimeSeries,
  landCatalogActivityType,
  softDeleteSupersededLocations,
  storeGarminHrZones,
  upsertActivityTrack,
  writeDailyTotals,
}

const makeActivity = (overrides: Record<string, unknown> = {}) => ({
  activityId: 12345,
  activityName: 'Morning Row',
  activityType: { typeKey: 'rowing_v2' },
  averageHR: 145,
  beginTimestamp: 1736924400000,
  calories: 350,
  distance: 5000,
  duration: 1800,
  elapsedDuration: 1800,
  elevationGain: 0,
  maxHR: 175,
  startTimeGMT: '2025-01-15T07:00:00.000',
  steps: 0,
  vO2MaxValue: 0,
  ...overrides,
})

const getStoredActivities = async (user: string) => {
  const result = await query(
    user,
    `SELECT activity_type, title, data FROM activities WHERE source = 'garmin' ORDER BY start_time, title`,
    [],
  )
  return result.rows as { activity_type: string; data: Record<string, unknown>; title: string }[]
}

describe('Garmin activity type resolution (integration)', () => {
  beforeAll(async () => {
    await startTestDb()
  }, CONTAINER_TIMEOUT)

  afterAll(async () => {
    await stopTestDb()
  })

  beforeEach(async () => {
    await cleanTestDb()
  })

  test('stores a versioned typeKey under its unversioned activity type', async () => {
    const user = getTestUser()

    const count = await processGarminData(user, 'activities', [makeActivity()], realDeps)

    expect(count).toBe(1)
    const stored = await getStoredActivities(user)
    expect(stored).toHaveLength(1)
    expect(stored[0].activity_type).toBe('rowing')
    expect(stored[0].data.garmin_type_key).toBeUndefined()
  })

  test('stores an unknown typeKey as other_workout instead of violating the foreign key', async () => {
    const user = getTestUser()

    const count = await processGarminData(
      user,
      'activities',
      [makeActivity({ activityName: 'Kite Day', activityType: { typeKey: 'kitesurfing' } })],
      realDeps,
    )

    expect(count).toBe(1)
    const stored = await getStoredActivities(user)
    expect(stored).toHaveLength(1)
    expect(stored[0].activity_type).toBe('other_workout')
    expect(stored[0].data.garmin_type_key).toBe('kitesurfing')
  })

  test('a failing activity does not stop the rest of the batch', async () => {
    const user = getTestUser()

    // title is VARCHAR(255) — an over-long one fails at the DB, standing in for
    // any per-activity error Garmin might hand us. The second activity needs a
    // distinct start time: same type + same start collides on
    // idx_activities_type_time (Garmin activities carry no external_id), so it
    // would upsert over the first one and the assertions below could not tell a
    // survived batch from a silently overwritten one.
    const data = [
      makeActivity({ activityId: 1, activityName: 'x'.repeat(300) }),
      makeActivity({
        activityId: 2,
        activityName: 'Evening Row',
        startTimeGMT: '2025-01-15T18:00:00.000',
      }),
    ]

    const count = await processGarminData(user, 'activities', data, realDeps)

    expect(count).toBe(1)
    const stored = await getStoredActivities(user)
    expect(stored).toHaveLength(1)
    expect(stored[0].title).toBe('Evening Row')

    // Scoped to this activity id — cleanTestDb does not truncate audit_log, so an
    // unscoped count would depend on what earlier tests in this file logged.
    const audit = await query(
      user,
      `SELECT message, details FROM audit_log
       WHERE level = 'error' AND message LIKE '%Garmin activity 1'`,
      [],
    )
    expect(audit.rows).toHaveLength(1)
    expect(audit.rows[0].message).toContain('Failed to process Garmin activity 1')
    expect(audit.rows[0].details.error).toContain('too long')
  })
})

describe('Garmin training readiness (integration)', () => {
  beforeAll(async () => {
    await startTestDb()
  }, CONTAINER_TIMEOUT)

  afterAll(async () => {
    await stopTestDb()
  })

  beforeEach(async () => {
    await cleanTestDb()
  })

  test('an array answer lands in raw_records as JSON and its score as a metric', async () => {
    const user = getTestUser()
    const data = [
      { calendarDate: '2025-01-15', level: 'HIGH', score: 70, timestamp: '2025-01-15T05:40:00.0' },
    ]

    expect(await processGarminData(user, 'trainingReadiness', data, realDeps, '2025-01-15')).toBe(1)

    const raw = await query(
      user,
      `SELECT data FROM raw_records WHERE source = 'garmin' AND record_type = 'garmin_training_readiness'`,
      [],
    )
    expect(raw.rows).toEqual([{ data: { entries: data } }])
    const points = await query(user, `SELECT value FROM time_series WHERE metric = 'training_readiness'`, [])
    expect(points.rows.map((row) => Number(row.value))).toEqual([70])
  })
})

describe('Garmin daily summary (integration)', () => {
  beforeAll(async () => {
    await startTestDb()
  }, CONTAINER_TIMEOUT)

  afterAll(async () => {
    await stopTestDb()
  })

  beforeEach(async () => {
    await cleanTestDb()
  })

  test("a synced day moves its totals from noon UTC to Garmin's start of the day, counted once", async () => {
    const user = getTestUser()
    await upsertUserSettings(user, { energy_source: 'garmin' })
    const noon = new Date('2025-01-15T12:00:00Z')
    await insertTimeSeries(user, [
      { metric: 'calories_total', source: 'garmin', time: noon, value: 2000 },
      { metric: 'resting_heart_rate', source: 'garmin', time: noon, value: 50 },
    ])
    const summary = {
      calendarDate: '2025-01-15',
      restingHeartRate: 52,
      totalKilocalories: 2100,
      wellnessStartTimeGmt: '2025-01-14T11:00:00.0',
    }

    expect(await processGarminData(user, 'dailySummary', summary, realDeps)).toBe(1)
    expect(await processGarminData(user, 'dailySummary', summary, realDeps)).toBe(1)

    const rows = await query(
      user,
      `SELECT metric, time, value FROM time_series WHERE source = 'garmin' ORDER BY metric, time`,
      [],
    )
    expect(rows.rows).toEqual([
      { metric: 'calories_total', time: new Date('2025-01-14T11:00:00Z'), value: 2100 },
      { metric: 'resting_heart_rate', time: new Date('2025-01-14T11:00:00Z'), value: 52 },
    ])
    const auckland15th = new Date('2025-01-15T00:00:00Z')
    expect(await getDailyAggregateValue(user, 'calories_total', auckland15th, 'Pacific/Auckland')).toBe(2100)
  })

  test("sleep's resting heart rate replaces the daily summary's, one row for the day", async () => {
    const user = getTestUser()
    await upsertUserSettings(user, { device_timezone: 'Europe/Stockholm' })
    await insertTimeSeries(user, [
      { metric: 'resting_heart_rate', source: 'garmin', time: new Date('2025-01-15T12:00:00Z'), value: 50 },
    ])
    const summary = { calendarDate: '2025-01-15', restingHeartRate: 52 }
    const sleep = { dailySleepDTO: { calendarDate: '2025-01-15' }, restingHeartRate: 53 }

    expect(await processGarminData(user, 'dailySummary', summary, realDeps)).toBe(1)
    expect(await processGarminData(user, 'sleep', sleep, realDeps)).toBe(1)

    const rows = await query(
      user,
      `SELECT metric, time, value FROM time_series WHERE source = 'garmin' ORDER BY metric, time`,
      [],
    )
    expect(rows.rows).toEqual([
      { metric: 'resting_heart_rate', time: new Date('2025-01-14T23:00:00Z'), value: 53 },
    ])
  })

  test("a sleep after a summary with Garmin's start of the day keeps the row at Garmin's start", async () => {
    const user = getTestUser()
    await upsertUserSettings(user, { device_timezone: 'Europe/Stockholm' })
    const summary = {
      calendarDate: '2025-01-15',
      restingHeartRate: 52,
      wellnessStartTimeGmt: '2025-01-14T22:00:00.0',
    }
    const sleep = { dailySleepDTO: { calendarDate: '2025-01-15' }, restingHeartRate: 53 }

    expect(await processGarminData(user, 'dailySummary', summary, realDeps)).toBe(1)
    expect(await processGarminData(user, 'sleep', sleep, realDeps)).toBe(1)

    const rows = await query(
      user,
      `SELECT metric, time, value FROM time_series WHERE source = 'garmin' ORDER BY metric, time`,
      [],
    )
    expect(rows.rows).toEqual([
      { metric: 'resting_heart_rate', time: new Date('2025-01-14T22:00:00Z'), value: 53 },
    ])
  })

  test('a stress or SpO2 sample at noon UTC survives the day figures written after it', async () => {
    const user = getTestUser()
    await upsertUserSettings(user, { device_timezone: 'Europe/Stockholm' })
    const noon = Date.parse('2025-01-15T12:00:00Z')
    const stress = { calendarDate: '2025-01-15', stressValuesArray: [[noon, 40]] }
    const spo2 = {
      averageSpO2: 96,
      calendarDate: '2025-01-15',
      spO2SingleValues: [[95, noon]],
      spO2ValueDescriptorsDTOList: [
        { spo2ValueDescriptorIndex: 0, spo2ValueDescriptorKey: 'spo2Reading' },
        { spo2ValueDescriptorIndex: 1, spo2ValueDescriptorKey: 'timestamp' },
      ],
    }
    const summary = { averageSpo2: 97, averageStressLevel: 32, calendarDate: '2025-01-15' }

    expect(await processGarminData(user, 'stress', stress, realDeps)).toBe(1)
    expect(await processGarminData(user, 'spo2', spo2, realDeps)).toBe(1)
    expect(await processGarminData(user, 'dailySummary', summary, realDeps)).toBe(1)

    const rows = await query(
      user,
      `SELECT metric, time, value FROM time_series WHERE source = 'garmin' ORDER BY metric, time`,
      [],
    )
    expect(rows.rows).toEqual([
      { metric: 'spo2', time: new Date('2025-01-14T23:00:00Z'), value: 97 },
      { metric: 'spo2', time: new Date(noon), value: 95 },
      { metric: 'stress_level', time: new Date('2025-01-14T23:00:00Z'), value: 32 },
      { metric: 'stress_level', time: new Date(noon), value: 40 },
    ])
  })
})

describe('Garmin data only the Personal API key serves (integration)', () => {
  beforeAll(async () => {
    await startTestDb()
  }, CONTAINER_TIMEOUT)

  afterAll(async () => {
    await stopTestDb()
  })

  beforeEach(async () => {
    await cleanTestDb()
  })

  const nutritionDay = (loggedFoods: unknown[]) => ({
    mealDate: '2025-01-15',
    mealDetails: [
      {
        loggedFoods,
        meal: { defaultMealName: 'Breakfast', mealId: 11 },
        mealNutritionContent: { calories: 250, carbs: 37, fat: 7, protein: 12 },
      },
    ],
  })
  const foods = [
    {
      foodMetaData: { foodName: 'Oats' },
      mealDateTimeWithOffset: '2025-01-15T07:30:00+01:00',
      nutritionContent: { calories: 250, fiber: 4, servingUnit: 'g', sodium: 3 },
      servingQty: 1,
    },
  ]

  /** Naming a food looks it up in the central database, which this suite does not have, so the meal goes without its foods. */
  const mealDeps = {
    ...realDeps,
    addMeal: (user: string, input: AddMealInput) => addMeal(user, { ...input, food_items: undefined }),
  }

  const storedMeals = async (user: string) =>
    (
      await query(
        user,
        `SELECT name, meal_type, source, calories::float AS calories, time FROM meals ORDER BY time`,
        [],
      )
    ).rows

  test('a nutrition day becomes a meal, the same day again leaves one meal, and emptied it goes', async () => {
    const user = getTestUser()

    expect(await processGarminData(user, 'nutrition', nutritionDay(foods), mealDeps, '2025-01-15')).toBe(1)
    expect(await processGarminData(user, 'nutrition', nutritionDay(foods), mealDeps, '2025-01-15')).toBe(1)

    expect(await storedMeals(user)).toEqual([
      {
        calories: 250,
        meal_type: 'breakfast',
        name: 'Oats',
        source: 'garmin',
        time: new Date('2025-01-15T06:30:00Z'),
      },
    ])

    expect(await processGarminData(user, 'nutrition', nutritionDay([]), mealDeps, '2025-01-15')).toBe(0)
    expect(await storedMeals(user)).toEqual([])
  })

  test('a logged period becomes a menstruation activity, adopting the type from the catalogue', async () => {
    const user = getTestUser()
    const day = {
      daySummary: { periodLength: 5, predictedCycle: false, startDate: '2025-01-13' },
    }

    expect(await processGarminData(user, 'menstrualCycle', day, realDeps, '2025-01-15')).toBe(1)
    expect(await processGarminData(user, 'menstrualCycle', day, realDeps, '2025-01-16')).toBe(1)

    const stored = await query(
      user,
      `SELECT activity_type, external_id FROM activities WHERE source = 'garmin'`,
      [],
    )
    expect(stored.rows).toEqual([{ activity_type: 'menstruation', external_id: 'garmin-period-2025-01-13' }])
  })
  test("Garmin's zones are stored next to the custom ones, and the same zones again write nothing", async () => {
    const user = getTestUser()
    const custom = { 1: 86, 2: 103, 3: 121, 4: 138, 5: 155 }
    await upsertUserSettings(user, { hr_zone_start: custom })
    const answer = [
      {
        sport: 'DEFAULT',
        trainingMethod: 'HR_MAX',
        zone1Floor: 98,
        zone2Floor: 117,
        zone3Floor: 137,
        zone4Floor: 156,
        zone5Floor: 176,
      },
    ]
    const updatedAt = async () =>
      (await query(user, `SELECT updated_at FROM user_settings`, [])).rows[0].updated_at as Date

    expect(await processGarminData(user, 'heartRateZones', answer, realDeps)).toBe(1)
    const written = await updatedAt()
    expect(await getUserSettings(user)).toMatchObject({
      garmin_hr_zones: { 1: 98, 2: 117, 3: 137, 4: 156, 5: 176 },
      hr_zone_start: custom,
    })

    expect(await processGarminData(user, 'heartRateZones', answer, realDeps)).toBe(1)
    expect(await updatedAt()).toEqual(written)
  })
})
