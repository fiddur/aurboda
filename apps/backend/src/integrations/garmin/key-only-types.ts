import type { GarminDataType } from './process.ts'

/** The data types only the Personal API key serves: the login sync never fetched them. */
export const garminKeyOnlyDataTypes = [
  'weight',
  'hydration',
  'fitnessAge',
  'heartRateZones',
  'nutrition',
  'menstrualCycle',
] as const

export type GarminKeyOnlyDataType = (typeof garminKeyOnlyDataTypes)[number]

export const isGarminKeyOnlyDataType = (dataType: GarminDataType): dataType is GarminKeyOnlyDataType =>
  (garminKeyOnlyDataTypes as readonly string[]).includes(dataType)
