import type { EnergySource, UserSettingsResponse } from '@aurboda/api-spec'
import type { QueryClient } from '@tanstack/react-query'

export const energySourceLabels: Record<EnergySource, string> = {
  apple_health: 'Apple Health (Health Bridge)',
  aurboda: 'Aurboda’s calculation (from heart rate)',
  garmin: 'Garmin',
  health_connect: 'Health Connect',
}

export const energySourceOrder: EnergySource[] = ['aurboda', 'garmin', 'health_connect', 'apple_health']

export const isEnergySource = (value: string): value is EnergySource =>
  Object.hasOwn(energySourceLabels, value)

/**
 * Calories are shown on almost every page, from many queries: after the choice changes, the saved settings are
 * stored as they are and every other query is marked stale, so each reads the calories again when next shown.
 */
export const invalidateAfterEnergySourceChange = async (
  queryClient: QueryClient,
  savedSettings: UserSettingsResponse,
): Promise<void> => {
  queryClient.setQueryData(['userSettings'], savedSettings)
  await queryClient.invalidateQueries({ predicate: (query) => query.queryKey[0] !== 'userSettings' })
}
