import { metricUnits, sameUnit } from '@aurboda/api-spec'
import { describe, expect, test } from 'vitest'

import { getCatalogMetric, loadMetricCatalog } from '../../services/metric-catalog.ts'
import {
  catalogPointOf,
  dailyEnergyOf,
  dailyTotalEnergy,
  dailyTotalOf,
  healthBridgeMetricMappings,
  healthKitWorkoutName,
  installationIdOf,
  isDailyTotal,
  mappedValue,
  mappingOf,
  parseResetEpoch,
  sleepPeriodOf,
  storedDailyEnergyOf,
} from './mapping.ts'
import { dailyEnergy, dailyMinutes, dailySteps, sample, sleepSession } from './test-fixtures.ts'

describe('the metric mapping', () => {
  test.each([
    ['heart_rate', 'bpm', 72, 'heart_rate', 72],
    ['resting_heart_rate', 'bpm', 50, 'resting_heart_rate', 50],
    ['heart_rate_variability_sdnn', 'ms', 45.5, 'hrv_sdnn', 45.5],
    ['oxygen_saturation', '%', 97, 'spo2', 97],
    ['respiratory_rate', 'brpm', 14, 'respiratory_rate', 14],
    ['height', 'cm', 180, 'height', 1.8],
    ['weight', 'kg', 75.25, 'weight', 75.25],
    ['body_mass', 'kg', 75.25, 'weight', 75.25],
    ['lean_body_mass', 'kg', 60, 'lean_body_mass', 60],
    ['body_fat_percentage', '%', 18.5, 'body_fat', 18.5],
    ['body_temperature', '°C', 36.8, 'body_temperature', 36.8],
    ['blood_pressure_systolic', 'mmHg', 120, 'blood_pressure_systolic', 120],
    ['blood_pressure_diastolic', 'mmHg', 80, 'blood_pressure_diastolic', 80],
    ['blood_glucose', 'mg/dL', 90.08, 'blood_glucose', 5],
    ['vo2_max', 'mL/kg/min', 48.2, 'vo2_max', 48.2],
    ['hydration', 'mL', 250, 'hydration', 250],
    ['running_power', 'watts', 250, 'power', 250],
    ['running_speed', 'm/s', 3.2, 'speed', 3.2],
    ['running_stride_length', 'cm', 120, 'stride_length', 1.2],
    ['running_ground_contact_time', 'ms', 240, 'ground_contact_time', 240],
    ['running_vertical_oscillation', 'cm', 8.5, 'vertical_oscillation', 8.5],
    ['steps', 'count', 100, 'steps', 100],
    ['distance_walking_running', 'm', 80.5, 'distance', 80.5],
    ['flights_climbed', 'count', 2, 'floors_climbed', 2],
  ])('%s in %s → %s', (type_code, unit, value, metric, stored) => {
    const found = mappingOf({ type_code, unit })
    expect(found?.metric).toBe(metric)
    expect(mappedValue(found!, value)).toBe(stored)
  })

  test.each([
    ['body_mass_index', 'kg/m²', 23.4, 'bmi', 'kg/m²', true],
    ['waist_circumference', 'cm', 86.5, 'waist_circumference', 'cm', true],
    ['skin_temperature', '°C', 34.12, 'skin_temperature', '°C', true],
    ['walking_speed', 'm/s', 1.31, 'walking_speed', 'm/s', false],
    ['walking_step_length', 'cm', 71, 'walking_step_length', 'cm', false],
    ['walking_asymmetry_percentage', '%', 2.5, 'walking_asymmetry', '%', false],
    ['walking_double_support_percentage', '%', 28.4, 'walking_double_support', '%', false],
    ['walking_steadiness', '%', 95, 'walking_steadiness', '%', false],
    ['environmental_audio_exposure', 'dBASPL', 62.3, 'ambient_sound_level', 'dB', false],
    ['headphone_audio_exposure', 'dBASPL', 71.8, 'headphone_sound_level', 'dB', false],
  ])('%s in %s → the catalogue metric %s', (type_code, unit, value, metric, catalogUnit, keepRaw) => {
    const found = mappingOf({ type_code, unit })
    expect(found).toMatchObject({
      catalog: { daily_total: false, unit: catalogUnit },
      keep_raw: keepRaw,
      metric,
    })
    expect(mappedValue(found!, value)).toBe(value)
  })

  test('stand and exercise time, in minutes, are catalogue metrics taken as daily totals only', () => {
    for (const [type_code, metric] of [
      ['stand_time', 'stand_time'],
      ['exercise_time', 'exercise_time'],
    ]) {
      expect(mappingOf({ type_code, unit: 'minutes' })).toMatchObject({
        catalog: { daily_total: true, unit: 'min' },
        keep_raw: false,
        metric,
      })
      expect(mappingOf({ type_code, unit: 'min' })).toBeNull()
    }
  })

  test('every catalogue metric is in the catalogue, in the unit its mapping converts into', () => {
    const catalog = loadMetricCatalog()
    for (const m of Object.values(healthBridgeMetricMappings)) {
      if (!m.catalog) continue
      const entry = getCatalogMetric(catalog, m.metric)
      expect(entry, m.metric).toBeDefined()
      expect(sameUnit(entry!.unit, m.catalog.unit), m.metric).toBe(true)
    }
  })

  test('a sample in another unit than the expected one is not mapped', () => {
    expect(mappingOf({ type_code: 'heart_rate', unit: 'count/min' })).toBeNull()
    expect(mappingOf({ type_code: 'blood_glucose', unit: 'mmol/L' })).toBeNull()
    expect(mappingOf({ type_code: 'height', unit: 'm' })).toBeNull()
  })

  test('the energy types and other unmapped types are not mapped, nor a prototype key', () => {
    for (const type_code of ['energy', 'active_energy', 'basal_energy', 'dietary_water', 'constructor']) {
      expect(mappingOf({ type_code, unit: 'kcal' })).toBeNull()
    }
  })

  test('only the cumulative types are cumulative, and every metric not of the catalogue is a built-in one', () => {
    const cumulative = Object.entries(healthBridgeMetricMappings)
      .filter(([, m]) => m.cumulative)
      .map(([type]) => type)
    expect(cumulative.toSorted()).toEqual(['distance_walking_running', 'flights_climbed', 'steps'])
    for (const m of Object.values(healthBridgeMetricMappings)) {
      if (!m.catalog) expect(metricUnits[m.metric]).toBeDefined()
    }
  })
})

describe('daily totals', () => {
  test('a daily aggregate, or a daily sum with or without a calendar day, is a daily total', () => {
    expect(isDailyTotal(dailySteps('2026-01-01', 9000))).toBe(true)
    expect(isDailyTotal(sample({ metadata: { aggregation: 'daily_sum', calendar_day: '2026-01-01' } }))).toBe(
      true,
    )
    expect(isDailyTotal(sample({ metadata: { aggregation: 'daily_sum' } }))).toBe(true)
    expect(
      dailyTotalOf(sample({ metadata: { aggregation: 'daily_sum' }, type_code: 'steps', unit: 'count' })),
    ).toBeNull()
    expect(isDailyTotal(sample())).toBe(false)
  })

  test('a valid daily total of a cumulative type is the day’s total, a zero included', () => {
    expect(dailyTotalOf(dailySteps('2026-01-01', 9000))).toEqual({
      date: '2026-01-01',
      metric: 'steps',
      timezone: 'Europe/Stockholm',
      value: 9000,
    })
    expect(dailyTotalOf(dailySteps('2026-01-01', 0))?.value).toBe(0)
  })

  test('an invalid day or time zone, or a non-cumulative type, makes no total', () => {
    expect(dailyTotalOf(dailySteps('2026-02-30', 9000))).toBeNull()
    expect(dailyTotalOf(dailySteps('2026-01-01', 9000, 'Mars/Olympus'))).toBeNull()
    const heartRate = { ...dailySteps('2026-01-01', 60), type_code: 'heart_rate', unit: 'bpm' }
    expect(dailyTotalOf(heartRate)).toBeNull()
  })
})

describe('catalogue points', () => {
  test('a single sample is a point at its start, in the entry unit, a zero included', () => {
    const at = new Date('2026-01-01T07:00:00Z')
    expect(catalogPointOf(sample({ type_code: 'walking_speed', unit: 'm/s', value: 1.3104 }))).toEqual({
      daily_total: false,
      metric: 'walking_speed',
      time: at,
      type_code: 'walking_speed',
      unit: 'm/s',
      value: 1.31,
    })
    expect(
      catalogPointOf(sample({ type_code: 'environmental_audio_exposure', unit: 'dBASPL', value: 55 })),
    ).toMatchObject({ metric: 'ambient_sound_level', unit: 'dB', value: 55 })
    expect(
      catalogPointOf(sample({ type_code: 'walking_asymmetry_percentage', unit: '%', value: 0 }))?.value,
    ).toBe(0)
  })

  test('a negative value, another unit, a built-in metric or a daily total of a sample type makes none', () => {
    expect(catalogPointOf(sample({ type_code: 'walking_speed', unit: 'm/s', value: -1 }))).toBeNull()
    expect(catalogPointOf(sample({ type_code: 'walking_speed', unit: 'km/h' }))).toBeNull()
    expect(catalogPointOf(sample())).toBeNull()
    expect(
      catalogPointOf({ ...dailySteps('2026-01-01', 1.2), type_code: 'walking_speed', unit: 'm/s' }),
    ).toBeNull()
  })

  test("a day's stand or exercise time total is a point at the local midnight of its day, a zero included", () => {
    expect(catalogPointOf(dailyMinutes('stand_time', '2026-07-01', 540))).toEqual({
      daily_total: true,
      metric: 'stand_time',
      time: new Date('2026-06-30T22:00:00Z'),
      type_code: 'stand_time',
      unit: 'min',
      value: 540,
    })
    expect(catalogPointOf(dailyMinutes('exercise_time', '2026-01-15', 0, 'America/New_York'))).toMatchObject({
      metric: 'exercise_time',
      time: new Date('2026-01-15T05:00:00Z'),
      value: 0,
    })
  })

  test('a single stand or exercise time sample, or a total with no real day or time zone, makes none', () => {
    expect(catalogPointOf(sample({ type_code: 'stand_time', unit: 'minutes', value: 1 }))).toBeNull()
    expect(catalogPointOf(dailyMinutes('stand_time', '2026-02-30', 540))).toBeNull()
    expect(catalogPointOf(dailyMinutes('exercise_time', '2026-01-01', 30, 'Mars/Olympus'))).toBeNull()
  })
})

describe('daily energy', () => {
  test('a daily total of energy or active_energy is active, of basal_energy basal, in kcal only', () => {
    expect(dailyEnergyOf(dailyEnergy('energy', '2026-01-01', 512.1234))).toEqual({
      date: '2026-01-01',
      kind: 'active',
      timezone: 'Europe/Stockholm',
      value: 512.123,
    })
    expect(dailyEnergyOf(dailyEnergy('active_energy', '2026-01-01', 500))?.kind).toBe('active')
    expect(dailyEnergyOf(dailyEnergy('basal_energy', '2026-01-01', 1700))?.kind).toBe('basal')
    expect(dailyEnergyOf({ ...dailyEnergy('energy', '2026-01-01', 500), unit: 'kJ' })).toBeNull()
    expect(dailyEnergyOf(sample({ type_code: 'energy', unit: 'kcal' }))).toBeNull()
    expect(dailyEnergyOf(dailyEnergy('energy', '2026-02-30', 500))).toBeNull()
    expect(dailyEnergyOf(dailySteps('2026-01-01', 9000))).toBeNull()
  })

  test('only an active energy total is a daily total of its own, as calories_active', () => {
    expect(dailyTotalOf(dailyEnergy('energy', '2026-01-01', 500))).toEqual({
      date: '2026-01-01',
      metric: 'calories_active',
      timezone: 'Europe/Stockholm',
      value: 500,
    })
    expect(dailyTotalOf(dailyEnergy('basal_energy', '2026-01-01', 1700))).toBeNull()
  })

  test('a stored raw record reads back as the same daily energy; anything else as none', () => {
    const received = dailyEnergy('basal_energy', '2026-01-01', 1700)
    expect(storedDailyEnergyOf({ ...received })).toEqual(dailyEnergyOf(received))
    expect(storedDailyEnergyOf({ ...received, metadata: null })).toBeNull()
    expect(storedDailyEnergyOf({ ...received, value: '1700' })).toBeNull()
  })

  test("a day's total energy is its active plus its basal energy, the batch's over the stored", () => {
    const active = dailyEnergyOf(dailyEnergy('energy', '2026-01-01', 500.5))!
    const basal = dailyEnergyOf(dailyEnergy('basal_energy', '2026-01-01', 1700.25))!
    const total = { date: '2026-01-01', metric: 'calories_total', timezone: 'Europe/Stockholm' }
    expect(dailyTotalEnergy([active, basal], [])).toEqual([{ ...total, value: 2200.75 }])
    expect(dailyTotalEnergy([basal], [{ ...active, value: 300 }, active])).toEqual([
      { ...total, value: 2000.25 },
    ])
    expect(dailyTotalEnergy([active, basal], [{ ...basal, value: 1 }])).toEqual([
      { ...total, value: 2200.75 },
    ])
  })

  test('no total without both, nor from another time zone, nor for a day only stored', () => {
    const active = dailyEnergyOf(dailyEnergy('energy', '2026-01-01', 500))!
    const basal = dailyEnergyOf(dailyEnergy('basal_energy', '2026-01-01', 1700))!
    expect(dailyTotalEnergy([active], [])).toEqual([])
    expect(dailyTotalEnergy([active], [{ ...basal, timezone: 'UTC' }])).toEqual([])
    expect(
      dailyTotalEnergy(
        [active],
        [
          { ...basal, date: '2026-01-02' },
          { ...active, date: '2026-01-02' },
        ],
      ),
    ).toEqual([])
  })
})

describe('workout types', () => {
  test.each([
    ['running', 'HKWorkoutActivityTypeRunning'],
    ['traditional_strength_training', 'HKWorkoutActivityTypeTraditionalStrengthTraining'],
    ['hiit', 'HKWorkoutActivityTypeHighIntensityIntervalTraining'],
    ['healthkit_activity_77', 'HKWorkoutActivityTypeHealthkitActivity77'],
    ['constructor', 'HKWorkoutActivityTypeConstructor'],
    ['to_string', 'HKWorkoutActivityTypeToString'],
  ])('%s → %s', (type, name) => expect(healthKitWorkoutName(type)).toBe(name))
})

describe('sleep stages', () => {
  test('awake, core, deep and REM become stages 1, 4, 5 and 6; in bed is left out', () => {
    const period = sleepPeriodOf(sleepSession())
    expect(period.source_name).toBe('Health Bridge')
    expect(period.stages.map((s) => s.stage)).toEqual([4, 1, 5, 6])
    expect(period.stages[0]).toEqual({
      endTime: '2026-01-01T01:00:00.000Z',
      stage: 4,
      startTime: '2025-12-31T22:30:00.000Z',
    })
  })
})

describe('source keys and cursors', () => {
  test('the installation id of a phone sleep source, in either case', () => {
    expect(installationIdOf('apple_health.phone.6F1C2A4B-9D3E-4F5A-8B7C-1D2E3F4A5B6C')).toBe(
      '6F1C2A4B-9D3E-4F5A-8B7C-1D2E3F4A5B6C',
    )
    expect(installationIdOf('apple_health.phone')).toBeNull()
    expect(installationIdOf('apple_health.watch.6f1c2a4b-9d3e-4f5a-8b7c-1d2e3f4a5b6c')).toBeNull()
    expect(installationIdOf('apple_health.phone.not-a-uuid')).toBeNull()
  })

  test.each([
    ['v2:1', 1],
    ['v2:1765382400000', 1765382400000],
    ['v2:9007199254740991', 9007199254740991],
    ['v2:0', null],
    ['v2:9007199254740993', null],
    ['v2:18446744073709551615', null],
    ['v1:5', null],
    ['v2:', null],
    ['v2:5x', null],
  ])('reset cursor %s → %s', (value, epoch) => expect(parseResetEpoch(value)).toBe(epoch))
})
