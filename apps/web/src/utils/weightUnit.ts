import type { StrengthWeightUnit } from '@aurboda/api-spec'

export type WeightUnit = StrengthWeightUnit

export const KG_PER_LB = 0.45359237

const round = (n: number, decimals: number): number => {
  const factor = 10 ** decimals
  return Math.round(n * factor) / factor
}

export const kgToUnit = (kg: number, unit: WeightUnit): number => (unit === 'lb' ? kg / KG_PER_LB : kg)

/** A weight typed in the unit, as the kg it is stored in: rounded to 4 decimals from lb. */
export const unitToKg = (value: number, unit: WeightUnit): number =>
  unit === 'lb' ? round(value * KG_PER_LB, 4) : value

/**
 * A stored kg weight as the number a set shows and its form field holds: 1 decimal in lb, 2 in kg, so a
 * weight typed in lb does not show its conversion's tail in kg.
 */
export const weightInUnit = (kg: number, unit: WeightUnit): number =>
  unit === 'lb' ? round(kgToUnit(kg, unit), 1) : round(kg, 2)

export const unitLabel = (unit: WeightUnit): string => unit

/** `80 kg`, `176.4 lb`: one decimal, `.0` dropped. */
export const formatWeight = (kg: number, unit: WeightUnit = 'kg'): string =>
  `${round(kgToUnit(kg, unit), 1)} ${unitLabel(unit)}`
