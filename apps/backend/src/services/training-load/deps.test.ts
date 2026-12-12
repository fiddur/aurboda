import { aurbodaOnlySources } from '@aurboda/api-spec'
import { beforeEach, describe, expect, test, vi } from 'vitest'

import * as db from '../../db/index.ts'
import { createTrainingLoadDeps } from './deps.ts'

vi.mock('../../db/index.ts', async (importOriginal) => ({
  ...(await importOriginal<typeof db>()),
  getTimeSeries: vi.fn(),
  getTimeSeriesBucketed: vi.fn(),
}))

const start = new Date('2026-05-01T00:00:00Z')
const end = new Date('2026-05-02T00:00:00Z')

describe("training load reads Aurboda's per-minute calories whatever the energy choice", () => {
  beforeEach(() => {
    vi.clearAllMocks()
    vi.mocked(db.getTimeSeries).mockResolvedValue([])
    vi.mocked(db.getTimeSeriesBucketed).mockResolvedValue([])
  })

  test('getActiveCalories', async () => {
    await createTrainingLoadDeps().getActiveCalories('u', start, end)
    expect(db.getTimeSeries).toHaveBeenCalledWith('u', 'calories_active', start, end, aurbodaOnlySources)
  })

  test('getHourlyCalorieSums', async () => {
    await createTrainingLoadDeps().getHourlyCalorieSums('u', start, end)
    expect(db.getTimeSeriesBucketed).toHaveBeenCalledWith(
      'u',
      ['calories_active'],
      start,
      end,
      '60 minutes',
      'UTC',
      [],
      aurbodaOnlySources,
    )
  })
})
