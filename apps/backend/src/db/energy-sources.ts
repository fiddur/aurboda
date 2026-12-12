import {
  aurbodaOnlyMetrics,
  aurbodaOnlySources,
  type DataSource,
  energySourceOptions,
  type MetricType,
} from '@aurboda/api-spec'

import { getUserSettings } from './settings.ts'

export const readsEnergy = (metrics: readonly string[]): boolean =>
  metrics.some((m) => aurbodaOnlyMetrics.includes(m as MetricType))

/**
 * The sources the user's calories are read from, by their `energy_source` setting. The settings are read only
 * when `metrics` holds a calorie metric; any other read gets the default without a query.
 */
export const energySourcesFor = async (user: string, metrics: readonly string[]): Promise<DataSource[]> => {
  if (!readsEnergy(metrics)) return aurbodaOnlySources
  const choice = (await getUserSettings(user))?.energy_source ?? 'aurboda'
  return Object.hasOwn(energySourceOptions, choice) ? energySourceOptions[choice] : aurbodaOnlySources
}
