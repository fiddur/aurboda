import { beforeEach, describe, expect, test, vi } from 'vitest'

import * as db from '../../db/index.ts'
import * as visitActivities from '../location-visit-activities.ts'
import * as locations from '../locations.ts'
import { queryLocations } from './locations.ts'

vi.mock('../../db/index.ts', () => ({
  getNamedLocations: vi.fn(),
  insertActivities: vi.fn(),
  softDeleteActivitiesCoveredBy: vi.fn(),
}))
vi.mock('../locations.ts', () => ({ getLastFixBefore: vi.fn(), getPlaceVisits: vi.fn() }))
vi.mock('../location-visit-activities.ts', () => ({ materializeFromVisits: vi.fn() }))

const start = new Date('2026-10-07T10:05:00Z')
const end = new Date('2026-10-07T10:25:00Z')

const writable = async () => false

describe('queryLocations', () => {
  beforeEach(() => {
    vi.clearAllMocks()
    vi.mocked(visitActivities.materializeFromVisits).mockResolvedValue({ upserted: 0 })
    vi.mocked(locations.getPlaceVisits).mockResolvedValue([
      {
        duration_minutes: 15,
        end_time: new Date('2026-10-07T10:20:00Z'),
        lat: 57.57,
        lon: 12.61,
        name: 'Home',
        named_location_id: 'home',
        source: 'named',
        start_time: start,
      },
    ])
  })

  test('materializes location_visit activities from the visits of the window', async () => {
    const places = await queryLocations('u', start, end, {}, writable)

    expect(places.map((p) => p.name)).toEqual(['Home'])
    await vi.waitFor(() => expect(visitActivities.materializeFromVisits).toHaveBeenCalledTimes(1))
    expect(visitActivities.materializeFromVisits).toHaveBeenCalledWith(
      'u',
      start,
      await vi.mocked(locations.getPlaceVisits).mock.results[0].value,
      {
        getLastFixBefore: locations.getLastFixBefore,
        getNamedLocations: db.getNamedLocations,
        insertActivities: db.insertActivities,
        softDeleteActivitiesCoveredBy: db.softDeleteActivitiesCoveredBy,
      },
    )
  })

  test('answers a read-only account and stores nothing for it', async () => {
    const isReadOnly = vi.fn(async (_user: string) => true)
    const places = await queryLocations('u', start, end, {}, isReadOnly)

    expect(places.map((p) => p.name)).toEqual(['Home'])
    expect(isReadOnly).toHaveBeenCalledExactlyOnceWith('u')
    await new Promise((resolve) => setTimeout(resolve))
    expect(visitActivities.materializeFromVisits).not.toHaveBeenCalled()
  })

  test('does not wait to learn whether the account is read-only', async () => {
    const places = await queryLocations('u', start, end, {}, () => new Promise<boolean>(() => {}))
    expect(places.map((p) => p.name)).toEqual(['Home'])
  })

  test('never materializes when the last known place is asked for, extended visits included', async () => {
    const places = await queryLocations('u', start, end, { lastKnownHours: 6 }, writable)

    expect(locations.getPlaceVisits).toHaveBeenCalledWith('u', start, end, { lastKnownHours: 6 })
    expect(places.map((p) => [p.name, p.start_time])).toEqual([['Home', start.toISOString()]])
    expect(visitActivities.materializeFromVisits).not.toHaveBeenCalled()
  })
})
