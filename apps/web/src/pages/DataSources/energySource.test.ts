import { energySources, type UserSettingsResponse } from '@aurboda/api-spec'
import { QueryClient } from '@tanstack/react-query'
import { describe, expect, it } from 'vitest'

import {
  energySourceLabels,
  energySourceOrder,
  invalidateAfterEnergySourceChange,
  isEnergySource,
} from './energySource'

describe('energy source choices', () => {
  it('offers every choice the API knows, once', () => {
    expect(energySourceOrder.toSorted()).toEqual([...energySources].toSorted())
    expect(Object.keys(energySourceLabels).toSorted()).toEqual([...energySources].toSorted())
  })

  it('knows a choice from anything else', () => {
    expect(isEnergySource('garmin')).toBe(true)
    expect(isEnergySource('oura')).toBe(false)
    expect(isEnergySource('constructor')).toBe(false)
  })
})

describe('invalidateAfterEnergySourceChange', () => {
  it('stores the saved settings and marks every other query stale', async () => {
    const queryClient = new QueryClient()
    const keys = [['userSettings'], ['chartData', 'calories_total'], ['dashboardData'], ['metric', 'steps']]
    for (const key of keys) queryClient.setQueryData(key, { value: 1 })
    const settings = { energy_source: 'garmin' } as UserSettingsResponse

    await invalidateAfterEnergySourceChange(queryClient, settings)

    expect(queryClient.getQueryData(['userSettings'])).toEqual(settings)
    expect(keys.map((key) => queryClient.getQueryState(key)?.isInvalidated)).toEqual([
      false,
      true,
      true,
      true,
    ])
  })
})
