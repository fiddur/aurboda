import type { EnergySource } from '@aurboda/api-spec'

import { beforeEach, describe, expect, test, vi } from 'vitest'

import * as dbIndex from '../db/index.ts'
import * as timeSeries from '../db/time-series.ts'
import { computeAndStoreCalories } from './calorie-computation.ts'

vi.mock('../db/index.ts', () => ({
  enqueueOutboundSyncInsertsIfChanged: vi.fn(),
  getUserSettings: vi.fn(),
  mutateTrainingLoadSettings: vi.fn(),
  upsertUserSettings: vi.fn(),
}))

vi.mock('../db/time-series.ts', () => ({
  deleteTimeSeriesBySource: vi.fn(),
  getMetricTimeRange: vi.fn(),
  getTimeSeries: vi.fn(),
  insertTimeSeries: vi.fn(),
}))

vi.mock('./training-load/dirty.ts', () => ({ markImpulsesDirty: vi.fn() }))

const hrStart = Date.parse('2026-05-19T10:00:00Z')
const heartRate: [Date, number][] = Array.from({ length: 10 }, (_, i) => [
  new Date(hrStart + i * 60_000),
  130,
])

const withEnergySource = (energySource?: EnergySource) =>
  vi.mocked(dbIndex.getUserSettings).mockResolvedValue({
    birth_date: '1985-01-01',
    device_timezone: 'UTC',
    sex: 'male',
    ...(energySource === undefined ? {} : { energy_source: energySource }),
  })

const compute = () =>
  computeAndStoreCalories('user', new Date('2026-05-19T10:00:00Z'), new Date('2026-05-19T10:10:00Z'))

describe('computeAndStoreCalories — Health Connect write-back', () => {
  beforeEach(() => {
    vi.clearAllMocks()
    vi.mocked(dbIndex.enqueueOutboundSyncInsertsIfChanged).mockResolvedValue(0)
    vi.mocked(timeSeries.getTimeSeries).mockImplementation((_user, metric) => {
      const at = new Date('2026-05-19T09:00:00Z')
      if (metric === 'weight') return Promise.resolve([[at, 80]])
      if (metric === 'height') return Promise.resolve([[at, 1.8]])
      if (metric === 'heart_rate') return Promise.resolve(heartRate)
      return Promise.resolve([])
    })
    vi.mocked(timeSeries.deleteTimeSeriesBySource).mockResolvedValue(0)
    vi.mocked(timeSeries.insertTimeSeries).mockResolvedValue(undefined)
  })

  test.each([undefined, 'aurboda'] as const)(
    'queues the minutes when calories come from Aurboda (%s)',
    async (choice) => {
      withEnergySource(choice)
      await compute()
      expect(dbIndex.enqueueOutboundSyncInsertsIfChanged).toHaveBeenCalledTimes(1)
    },
  )

  test.each(['garmin', 'health_connect', 'apple_health'] as const)(
    'computes and stores, but queues nothing, when calories come from %s',
    async (choice) => {
      withEnergySource(choice)
      const result = await compute()
      expect(result.points_computed).toBeGreaterThan(0)
      expect(timeSeries.insertTimeSeries).toHaveBeenCalled()
      expect(dbIndex.enqueueOutboundSyncInsertsIfChanged).not.toHaveBeenCalled()
    },
  )
})
