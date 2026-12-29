import { QueryClient } from '@tanstack/react-query'
import { describe, expect, it, vi } from 'vitest'

import { invalidateMeasurements } from './metricQueries'

vi.mock('../state/api', () => ({
  fetchCustomMetrics: vi.fn(),
  fetchMetricCatalog: vi.fn(),
  fetchMetricList: vi.fn(),
}))

describe('invalidateMeasurements', () => {
  it('has the lists, the goals and the dashboard cards read again, and nothing else', async () => {
    const queryClient = new QueryClient()
    const shownIn = [
      ['measurements', 'steps'],
      ['goalsProgress'],
      ['periodSummary', 'steps'],
      ['sparkline', 'steps'],
    ]
    for (const key of [...shownIn, ['userSettings']]) queryClient.setQueryData(key, {})

    await invalidateMeasurements(queryClient)

    const isStale = (key: string[]) => queryClient.getQueryState(key)?.isInvalidated
    expect(shownIn.map(isStale)).toEqual(shownIn.map(() => true))
    expect(isStale(['userSettings'])).toBe(false)
  })
})
