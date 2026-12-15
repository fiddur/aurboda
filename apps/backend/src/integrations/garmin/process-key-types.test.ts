import type { HrZoneThresholds } from '@aurboda/api-spec'

import { describe, expect, test, vi } from 'vitest'

import type { TimeSeriesPoint } from '../../db/types.ts'
import type { AddMealInput } from '../../services/meals.ts'
import type { GarminProcessDeps } from './process.ts'

import { garminMealId } from './process-key-types.ts'
import { processGarminData } from './process.ts'

const user = 'alice'

const fakeDeps = (tz = 'Europe/Stockholm') => {
  const deps = {
    activityTypeExists: vi.fn(async () => true),
    addMeal: vi.fn(async (_user: string, _input: AddMealInput) => ({ success: true })),
    adoptLegacyActivity: vi.fn(async () => null),
    auditError: vi.fn(),
    auditInfo: vi.fn(),
    auditWarn: vi.fn(),
    deleteGarminActivityWithWrongType: vi.fn(),
    deleteMeal: vi.fn(async () => ({ success: true })),
    getUserTimezone: vi.fn(async () => tz),
    insertActivity: vi.fn(),
    insertLocations: vi.fn(),
    insertRawRecord: vi.fn(),
    insertTimeSeries: vi.fn(),
    landCatalogActivityType: vi.fn(async (_user: string, name: string): Promise<string | null> => name),
    softDeleteSupersededLocations: vi.fn(async () => 0),
    storeGarminHrZones: vi.fn(async (_user: string, _zones: HrZoneThresholds) => {}),
    upsertActivityTrack: vi.fn(),
  }
  return deps as typeof deps & GarminProcessDeps
}

const pointsOf = (deps: ReturnType<typeof fakeDeps>): TimeSeriesPoint[] =>
  deps.insertTimeSeries.mock.calls.flatMap((call) => call[1] as TimeSeriesPoint[])

const rawOf = (deps: ReturnType<typeof fakeDeps>) => deps.insertRawRecord.mock.calls.map((call) => call[1])

const pick = (points: TimeSeriesPoint[]) =>
  points.map(({ metric, time, value }) => [metric, time.toISOString(), value])

describe('weight', () => {
  test('stores the answer and reads weight, body fat, bone mass and body water', async () => {
    const deps = fakeDeps()
    const entries = [
      {
        bmi: 23.1,
        bodyFat: 18.5,
        bodyWater: 55,
        boneMass: 3.2,
        calendarDate: '2025-01-15',
        muscleMass: 35,
        timestampGMT: '2025-01-15T06:30:00.0',
        weight: 80,
      },
    ]

    expect(await processGarminData(user, 'weight', entries, deps, '2025-01-15')).toBe(1)

    expect(rawOf(deps)).toEqual([
      expect.objectContaining({
        data: { entries },
        external_id: 'garmin-weight-2025-01-15',
        record_type: 'garmin_weight',
      }),
    ])
    expect(pick(pointsOf(deps))).toEqual([
      ['weight', '2025-01-15T06:30:00.000Z', 80],
      ['body_fat', '2025-01-15T06:30:00.000Z', 18.5],
      ['bone_mass', '2025-01-15T06:30:00.000Z', 3.2],
      ['body_water_mass', '2025-01-15T06:30:00.000Z', 44],
    ])
  })

  test('reads grams as grams, and times from date or the calendar date', async () => {
    const deps = fakeDeps()
    const entries = [
      { boneMass: 3200, date: Date.parse('2025-01-15T07:00:00Z'), weight: 80500 },
      { calendarDate: '2025-01-15', weight: 81 },
      { calendarDate: '2025-01-15', weight: 0 },
    ]

    expect(await processGarminData(user, 'weight', entries, deps, '2025-01-15')).toBe(2)

    expect(pick(pointsOf(deps))).toEqual([
      ['weight', '2025-01-15T07:00:00.000Z', 80.5],
      ['bone_mass', '2025-01-15T07:00:00.000Z', 3.2],
      ['weight', '2025-01-15T12:00:00.000Z', 81],
    ])
  })

  test('an empty day stores nothing', async () => {
    const deps = fakeDeps()
    expect(await processGarminData(user, 'weight', [], deps, '2025-01-15')).toBe(0)
    expect(deps.insertRawRecord).not.toHaveBeenCalled()
    expect(deps.auditWarn).not.toHaveBeenCalled()
  })

  test('an unrecognised shape is kept and warned about', async () => {
    const deps = fakeDeps()
    expect(await processGarminData(user, 'weight', { dateWeightList: [{ x: 1 }] }, deps, '2025-01-15')).toBe(
      0,
    )
    expect(rawOf(deps)).toEqual([expect.objectContaining({ external_id: 'garmin-weight-2025-01-15' })])
    expect(deps.auditWarn).toHaveBeenCalledWith(
      user,
      'sync',
      expect.stringContaining('weight'),
      expect.objectContaining({ keys: ['dateWeightList'] }),
    )
    expect(deps.insertTimeSeries).not.toHaveBeenCalled()
  })
})

describe('hydration', () => {
  test('writes what was drunk at noon of the day and keeps the rest raw', async () => {
    const deps = fakeDeps()
    const entry = { calendarDate: '2025-01-15', goalInML: 2500, sweatLossInML: 300, valueInML: 1750 }

    expect(await processGarminData(user, 'hydration', [entry], deps, '2025-01-15')).toBe(1)

    expect(rawOf(deps)).toEqual([
      expect.objectContaining({
        data: entry,
        external_id: 'garmin-hydration-2025-01-15',
        record_type: 'garmin_hydration',
      }),
    ])
    expect(pointsOf(deps)).toEqual([
      {
        metric: 'hydration',
        source: 'garmin',
        time: new Date('2025-01-15T12:00:00Z'),
        unit: 'mL',
        value: 1750,
      },
    ])
  })

  test('an empty day stores nothing', async () => {
    const deps = fakeDeps()
    expect(await processGarminData(user, 'hydration', [], deps, '2025-01-15')).toBe(0)
    expect(
      await processGarminData(
        user,
        'hydration',
        [{ calendarDate: '2025-01-15', goalInML: 2500 }],
        deps,
        '2025-01-15',
      ),
    ).toBe(0)
    expect(deps.insertRawRecord).not.toHaveBeenCalled()
    expect(deps.auditWarn).not.toHaveBeenCalled()
  })

  test('an unrecognised shape is kept and warned about', async () => {
    const deps = fakeDeps()
    expect(await processGarminData(user, 'hydration', [{ intake: 500 }], deps, '2025-01-15')).toBe(0)
    expect(rawOf(deps)).toEqual([expect.objectContaining({ external_id: 'garmin-hydration-2025-01-15' })])
    expect(deps.auditWarn).toHaveBeenCalledOnce()
  })
})

describe('fitnessAge', () => {
  test('writes the fitness age at noon of the day Garmin last updated it', async () => {
    const deps = fakeDeps()
    const answer = [{ chronologicalAge: 45, fitnessAge: 38.5, lastUpdated: '2025-01-10T08:00:00.0' }]

    expect(await processGarminData(user, 'fitnessAge', answer, deps, '2025-01-15')).toBe(1)

    expect(rawOf(deps)).toEqual([
      expect.objectContaining({
        data: { entries: answer },
        external_id: 'garmin-fitness-age-2025-01-15',
        record_type: 'garmin_fitness_age',
      }),
    ])
    expect(pick(pointsOf(deps))).toEqual([['fitness_age', '2025-01-10T12:00:00.000Z', 38.5]])
  })

  test('takes a bare object, at the requested day when lastUpdated does not parse', async () => {
    const deps = fakeDeps()
    await processGarminData(user, 'fitnessAge', { fitnessAge: 40, lastUpdated: 'soon' }, deps, '2025-01-15')
    expect(pick(pointsOf(deps))).toEqual([['fitness_age', '2025-01-15T12:00:00.000Z', 40]])
  })

  test('skips an entry Garmin marks invalid', async () => {
    const deps = fakeDeps()
    const answer = [{ fitnessAge: 30, invalidReason: 'USER_PREGNANT' }]
    expect(await processGarminData(user, 'fitnessAge', answer, deps, '2025-01-15')).toBe(1)
    expect(deps.insertRawRecord).toHaveBeenCalledOnce()
    expect(deps.insertTimeSeries).not.toHaveBeenCalled()
  })

  test('an empty day stores nothing; an unrecognised shape is kept and warned about', async () => {
    const deps = fakeDeps()
    expect(await processGarminData(user, 'fitnessAge', [], deps, '2025-01-15')).toBe(0)
    expect(deps.insertRawRecord).not.toHaveBeenCalled()

    expect(await processGarminData(user, 'fitnessAge', [{ age: 40 }], deps, '2025-01-15')).toBe(1)
    expect(deps.insertRawRecord).toHaveBeenCalledOnce()
    expect(deps.auditWarn).toHaveBeenCalledOnce()
    expect(deps.insertTimeSeries).not.toHaveBeenCalled()
  })
})

describe('heartRateZones', () => {
  test('keeps the zones in one raw record', async () => {
    const deps = fakeDeps()
    const zones = [{ sport: 'DEFAULT', trainingMethod: 'HR_MAX', zone1Floor: 100, zone2Floor: 120 }]

    expect(await processGarminData(user, 'heartRateZones', zones, deps, '2025-01-15')).toBe(1)

    expect(rawOf(deps)).toEqual([
      expect.objectContaining({
        data: { entries: zones },
        external_id: 'garmin-hr-zones',
        record_type: 'garmin_heart_rate_zones',
      }),
    ])
    expect(deps.insertTimeSeries).not.toHaveBeenCalled()
  })

  test('stores readable zones as the Garmin zones of the account', async () => {
    const deps = fakeDeps()
    const zones = [
      {
        sport: 'RUNNING',
        trainingMethod: 'HR_MAX',
        zone1Floor: 100,
        zone2Floor: 120,
        zone3Floor: 140,
        zone4Floor: 160,
        zone5Floor: 180,
      },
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

    expect(await processGarminData(user, 'heartRateZones', zones, deps)).toBe(1)

    expect(deps.storeGarminHrZones).toHaveBeenCalledWith(user, { 1: 98, 2: 117, 3: 137, 4: 156, 5: 176 })
    expect(deps.insertRawRecord).toHaveBeenCalledTimes(1)
  })

  test('unreadable zones store none, and the raw record is still kept', async () => {
    const deps = fakeDeps()
    const zones = [{ sport: 'DEFAULT', trainingMethod: 'HR_MAX', zone1Floor: 100, zone2Floor: 120 }]

    expect(await processGarminData(user, 'heartRateZones', zones, deps)).toBe(1)

    expect(deps.storeGarminHrZones).not.toHaveBeenCalled()
    expect(rawOf(deps)).toEqual([expect.objectContaining({ record_type: 'garmin_heart_rate_zones' })])
  })

  test('an empty answer stores nothing', async () => {
    const deps = fakeDeps()
    expect(await processGarminData(user, 'heartRateZones', [], deps)).toBe(0)
    expect(deps.insertRawRecord).not.toHaveBeenCalled()
    expect(deps.storeGarminHrZones).not.toHaveBeenCalled()
  })
})

const food = (
  name: string,
  nutrition: Record<string, unknown>,
  servingQty = 1,
  extra: Record<string, unknown> = {},
) => ({
  foodMetaData: { foodName: name },
  nutritionContent: { servingUnit: 'g', ...nutrition },
  servingQty,
  ...extra,
})

describe('nutrition', () => {
  test('stores each Garmin meal as a meal with its foods, macros and micronutrients', async () => {
    const deps = fakeDeps()
    const answer = {
      mealDate: '2025-01-15',
      mealDetails: [
        {
          loggedFoods: [
            food(
              'Oats',
              { calories: 150, carbs: 27, fat: 3, fiber: 4, protein: 5, sodium: 2, vitaminD: 1 },
              1,
              {
                foodMetaData: { brandName: 'Acme', foodName: 'Oats' },
                mealDateTimeWithOffset: '2025-01-15T07:30:00+01:00',
              },
            ),
            food('Milk', { calories: 100, carbs: 10, fat: 4, protein: 7, saturatedFat: 2.5, sugar: 10 }),
          ],
          meal: { defaultMealName: 'Breakfast', mealId: 11 },
          mealNutritionContent: { calories: 250, carbs: 37, fat: 7, protein: 12 },
        },
      ],
    }

    expect(await processGarminData(user, 'nutrition', answer, deps, '2025-01-15')).toBe(1)

    expect(rawOf(deps)).toEqual([
      expect.objectContaining({
        external_id: 'garmin-nutrition-2025-01-15',
        record_type: 'garmin_nutrition',
      }),
    ])
    expect(deps.addMeal).toHaveBeenCalledWith(user, {
      calories: 250,
      carbs: 37,
      fat: 7,
      fiber: 4,
      food_items: [
        { name: 'Acme Oats', quantity: 1, unit: 'g' },
        { name: 'Milk', quantity: 1, unit: 'g' },
      ],
      id: garminMealId('2025-01-15', 11),
      meal_type: 'breakfast',
      micros: {
        saturated: { unit: 'g', value: 2.5 },
        sodium: { unit: 'mg', value: 2 },
        sugars: { unit: 'g', value: 10 },
        vitamin_d: { unit: 'iu', value: 40 },
      },
      name: 'Acme Oats, Milk',
      protein: 12,
      source: 'garmin',
      time: '2025-01-15T06:30:00.000Z',
    })
  })

  test('multiplies the foods by their servings when that lands nearer the meal total', async () => {
    const deps = fakeDeps()
    const answer = {
      mealDate: '2025-01-15',
      mealDetails: [
        {
          loggedFoods: [food('Egg', { calories: 70, fiber: 1, iron: 1 }, 3)],
          meal: { mealId: 1, mealName: 'Snacks', startTime: { hour: 15, minute: 30 } },
          mealNutritionContent: { calories: 210 },
        },
      ],
    }

    await processGarminData(user, 'nutrition', answer, deps, '2025-01-15')

    const input = deps.addMeal.mock.calls[0][1]
    expect(input).toMatchObject({
      calories: 210,
      fiber: 3,
      meal_type: 'snack',
      micros: { iron: { unit: 'mg', value: 3 } },
      time: '2025-01-15T14:30:00.000Z',
    })
  })

  test('takes the foods as given when that lands nearer the meal total, summing missing macros', async () => {
    const deps = fakeDeps('UTC')
    const answer = {
      mealDetails: [
        {
          loggedFoods: [food('Rice', { calories: 300, protein: 6 }, 2)],
          mealNutritionContent: { calories: 300 },
        },
      ],
    }

    await processGarminData(user, 'nutrition', answer, deps, '2025-01-15')

    const input = deps.addMeal.mock.calls[0][1]
    expect(input).toMatchObject({ calories: 300, id: garminMealId('2025-01-15', 0), protein: 6 })
    expect(input.time).toBe('2025-01-15T12:00:00.000Z')
  })

  test('removes the meal whose foods were all removed in Garmin, storing no raw record for an empty day', async () => {
    const deps = fakeDeps()
    const answer = { mealDate: '2025-01-15', mealDetails: [{ loggedFoods: [], meal: { mealId: 11 } }] }

    expect(await processGarminData(user, 'nutrition', answer, deps, '2025-01-15')).toBe(0)

    expect(deps.deleteMeal).toHaveBeenCalledWith(user, garminMealId('2025-01-15', 11))
    expect(deps.addMeal).not.toHaveBeenCalled()
    expect(deps.insertRawRecord).not.toHaveBeenCalled()
  })

  test('an empty day stores nothing; an unrecognised shape is kept and warned about', async () => {
    const deps = fakeDeps()
    expect(await processGarminData(user, 'nutrition', { mealDate: '2025-01-15' }, deps, '2025-01-15')).toBe(0)
    expect(deps.insertRawRecord).not.toHaveBeenCalled()

    expect(await processGarminData(user, 'nutrition', { foods: [1] }, deps, '2025-01-15')).toBe(0)
    expect(rawOf(deps)).toEqual([expect.objectContaining({ external_id: 'garmin-nutrition-2025-01-15' })])
    expect(deps.auditWarn).toHaveBeenCalledOnce()
  })

  test('the same Garmin meal always maps to the same id', () => {
    expect(garminMealId('2025-01-15', 11)).toBe(garminMealId('2025-01-15', 11))
    expect(garminMealId('2025-01-15', 11)).not.toBe(garminMealId('2025-01-16', 11))
    expect(garminMealId('2025-01-15', 11)).toMatch(
      /^[0-9a-f]{8}-[0-9a-f]{4}-8[0-9a-f]{3}-[89ab][0-9a-f]{3}-[0-9a-f]{12}$/,
    )
  })
})

describe('menstrualCycle', () => {
  const summary = (overrides: Record<string, unknown> = {}) => ({
    cycleType: 'REGULAR',
    periodLength: 5,
    predictedCycle: false,
    predictedCycleLength: 28,
    pregnancyCycle: false,
    startDate: '2025-01-13',
    ...overrides,
  })

  test('stores the day and upserts the logged period as a menstruation activity', async () => {
    const deps = fakeDeps('Europe/Stockholm')

    expect(
      await processGarminData(
        user,
        'menstrualCycle',
        { dayLog: { flow: 'MEDIUM' }, daySummary: summary() },
        deps,
        '2025-01-15',
      ),
    ).toBe(1)

    expect(rawOf(deps)).toEqual([
      expect.objectContaining({
        external_id: 'garmin-menstrual-2025-01-15',
        record_type: 'garmin_menstrual_cycle',
      }),
    ])
    expect(deps.landCatalogActivityType).toHaveBeenCalledWith(user, 'menstruation')
    expect(deps.insertActivity).toHaveBeenCalledWith(user, {
      activity_type: 'menstruation',
      data: { cycle_type: 'REGULAR', period_length_days: 5, predicted_cycle_length_days: 28 },
      end_time: new Date('2025-01-17T23:00:00Z'),
      external_id: 'garmin-period-2025-01-13',
      source: 'garmin',
      start_time: new Date('2025-01-12T23:00:00Z'),
      title: 'Menstruation',
    })
  })

  test('reads startDate as a ConnectDate object', async () => {
    const deps = fakeDeps('UTC')
    await processGarminData(
      user,
      'menstrualCycle',
      { daySummary: summary({ startDate: { date: '2025-01-13T00:00:00.0', localDate: '2025-01-14' } }) },
      deps,
      '2025-01-15',
    )
    expect(deps.insertActivity).toHaveBeenCalledWith(
      user,
      expect.objectContaining({
        external_id: 'garmin-period-2025-01-14',
        start_time: new Date('2025-01-14T00:00:00Z'),
      }),
    )

    await processGarminData(
      user,
      'menstrualCycle',
      { daySummary: summary({ startDate: { date: '2025-01-10T00:00:00.0' } }) },
      deps,
      '2025-01-15',
    )
    expect(deps.insertActivity).toHaveBeenLastCalledWith(
      user,
      expect.objectContaining({ external_id: 'garmin-period-2025-01-10' }),
    )
  })

  test('the period lands on the type the resolver names, and is dropped when there is none', async () => {
    const deps = fakeDeps('UTC')
    deps.landCatalogActivityType.mockResolvedValueOnce('period')
    await processGarminData(user, 'menstrualCycle', { daySummary: summary() }, deps, '2025-01-15')
    expect(deps.insertActivity).toHaveBeenCalledWith(
      user,
      expect.objectContaining({ activity_type: 'period' }),
    )

    deps.landCatalogActivityType.mockResolvedValueOnce(null)
    await processGarminData(user, 'menstrualCycle', { daySummary: summary() }, deps, '2025-01-15')
    expect(deps.insertActivity).toHaveBeenCalledTimes(1)
  })

  test('a predicted cycle or a pregnancy is not a period', async () => {
    const deps = fakeDeps()
    await processGarminData(
      user,
      'menstrualCycle',
      { daySummary: summary({ predictedCycle: true }) },
      deps,
      '2025-01-15',
    )
    await processGarminData(
      user,
      'menstrualCycle',
      { daySummary: summary({ pregnancyCycle: true }) },
      deps,
      '2025-01-15',
    )
    expect(deps.insertRawRecord).toHaveBeenCalledTimes(2)
    expect(deps.insertActivity).not.toHaveBeenCalled()
  })

  test('an empty day stores nothing; an unrecognised shape is kept and warned about', async () => {
    const deps = fakeDeps()
    expect(
      await processGarminData(user, 'menstrualCycle', { dayLog: null, daySummary: {} }, deps, '2025-01-15'),
    ).toBe(0)
    expect(deps.insertRawRecord).not.toHaveBeenCalled()

    expect(await processGarminData(user, 'menstrualCycle', { cycle: 1 }, deps, '2025-01-15')).toBe(0)
    expect(rawOf(deps)).toEqual([expect.objectContaining({ external_id: 'garmin-menstrual-2025-01-15' })])
    expect(deps.auditWarn).toHaveBeenCalledOnce()
  })
})
