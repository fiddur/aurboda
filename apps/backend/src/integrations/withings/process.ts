import type { MetricType } from '@aurboda/api-spec'

import type { TimeSeriesPoint } from '../../db/index.ts'
import type { WithingsMeasureGroup } from './types.ts'

/**
 * Withings measure types read, and the metric each is stored as. Every one is already in the unit Aurboda stores
 * (kg, m, %, mmHg, bpm, °C, mL/kg/min), the unit the Withings export import writes too, so none is converted.
 */
export const WITHINGS_MEASURE_TYPES: Readonly<Record<number, MetricType>> = {
  1: 'weight',
  4: 'height',
  5: 'lean_body_mass',
  6: 'body_fat',
  9: 'blood_pressure_diastolic',
  10: 'blood_pressure_systolic',
  11: 'heart_rate',
  12: 'body_temperature',
  54: 'spo2',
  71: 'body_temperature',
  77: 'body_water_mass',
  88: 'bone_mass',
  123: 'vo2_max',
}

export const WITHINGS_MEASURE_TYPE_IDS: readonly number[] = Object.keys(WITHINGS_MEASURE_TYPES).map(Number)

/** Percentages above 100 are not readings, as the export import holds too. */
const MAX_VALUE: Partial<Record<MetricType, number>> = { body_fat: 99.99, spo2: 100 }

/** `value * 10^unit`, rounded to the digits the unit gives so the float noise of the power goes. */
export const scaledValue = (value: number, unit: number): number => {
  const scaled = value * 10 ** unit
  return unit < 0 ? Number(scaled.toFixed(-unit)) : scaled
}

/** The points of real measurements (category 1), at each group's `date`; other types and categories are left out. */
export const withingsMeasurePoints = (groups: WithingsMeasureGroup[]): TimeSeriesPoint[] =>
  groups
    .filter((group) => group.category === 1 && Number.isFinite(group.date))
    .flatMap((group) =>
      (group.measures ?? []).flatMap((measure): TimeSeriesPoint[] => {
        const metric = WITHINGS_MEASURE_TYPES[measure.type]
        if (!metric || !Number.isFinite(measure.value) || !Number.isFinite(measure.unit)) return []
        const value = scaledValue(measure.value, measure.unit)
        if (value <= 0 || value > (MAX_VALUE[metric] ?? Infinity)) return []
        return [{ metric, source: 'withings', time: new Date(group.date * 1000), value }]
      }),
    )
