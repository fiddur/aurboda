import { beforeEach, describe, expect, test, vi } from 'vitest'

import { fetchActivities, fetchPlaces } from '../../state/api'
import { fetchLocationLane, fetchTimelineActivities } from './timelineSources'

vi.mock('../../state/api', () => ({
  fetchActivities: vi.fn(async () => []),
  fetchPlaces: vi.fn(async () => []),
}))

const start = new Date('2026-12-01T00:00:00Z')
const end = new Date('2026-12-02T00:00:00Z')

beforeEach(() => vi.clearAllMocks())

describe('timeline sources', () => {
  test('the activities fetch leaves location_visit out', async () => {
    await fetchTimelineActivities(start, end)
    expect(fetchActivities).toHaveBeenCalledWith(start, end, undefined, ['location_visit'])
  })

  test('the Location lane reads the place visits of /locations', async () => {
    await fetchLocationLane(start, end)
    expect(fetchPlaces).toHaveBeenCalledWith(start, end)
    expect(fetchActivities).not.toHaveBeenCalled()
  })
})
