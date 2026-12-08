import { describe, expect, test, vi } from 'vitest'

import type { NamedLocation } from '../db/types.ts'
import type { PlaceFix, PlaceVisit } from './locations.ts'

import {
  type MaterializeDeps,
  materializeForRange,
  materializeFromVisits,
  visitsSafeToMaterialize,
  visitsToActivities,
} from './location-visit-activities.ts'

const nl = (overrides: Partial<NamedLocation>): NamedLocation => ({
  auto_create_activity: false,
  created_at: new Date(),
  id: 'nl-1',
  lat: 59.33,
  lon: 18.07,
  name: 'Office',
  radius: 200,
  updated_at: new Date(),
  ...overrides,
})

const visit = (overrides: Partial<PlaceVisit>): PlaceVisit => ({
  duration_minutes: 60,
  end_time: new Date('2026-04-19T11:00:00Z'),
  lat: 59.33,
  lon: 18.07,
  name: 'Office',
  source: 'named',
  start_time: new Date('2026-04-19T10:00:00Z'),
  ...overrides,
})

describe('visitsToActivities', () => {
  test('creates activity for visit to opted-in named location', () => {
    const named = [nl({ id: 'office-id', auto_create_activity: true })]
    const visits = [visit({ named_location_id: 'office-id' })]
    const activities = visitsToActivities(visits, named)
    expect(activities).toHaveLength(1)
    expect(activities[0]).toMatchObject({
      activity_type: 'location_visit',
      data: { location_name: 'Office', lat: 59.33, lon: 18.07 },
      source: 'location-detection',
    })
  })

  test('deterministic external_id based on location id and start time', () => {
    const named = [nl({ id: 'office-id', auto_create_activity: true })]
    const startTime = new Date('2026-04-19T10:00:00Z')
    const visits = [visit({ named_location_id: 'office-id', start_time: startTime })]
    const activities = visitsToActivities(visits, named)
    expect(activities[0].external_id).toBe(`locvisit_office-id_${startTime.getTime()}`)
  })

  test('skips visits to non-opted-in locations', () => {
    const named = [nl({ id: 'office-id', auto_create_activity: false })]
    const visits = [visit({ named_location_id: 'office-id' })]
    expect(visitsToActivities(visits, named)).toEqual([])
  })

  test('skips visits whose named_location_id is not in the opted-in set', () => {
    const named = [nl({ id: 'office-id', auto_create_activity: true })]
    // Visit to a different named location that isn't opted in
    const visits = [visit({ named_location_id: 'home-id', name: 'Home' })]
    expect(visitsToActivities(visits, named)).toEqual([])
  })

  test('skips visits shorter than 10 minutes', () => {
    const named = [nl({ id: 'office-id', auto_create_activity: true })]
    const visits = [visit({ named_location_id: 'office-id', duration_minutes: 5 })]
    expect(visitsToActivities(visits, named)).toEqual([])
  })

  test('includes visits of exactly 10 minutes (boundary)', () => {
    const named = [nl({ id: 'office-id', auto_create_activity: true })]
    const visits = [visit({ named_location_id: 'office-id', duration_minutes: 10 })]
    expect(visitsToActivities(visits, named)).toHaveLength(1)
  })

  test('skips detected / owntracks / unknown visits even if "near" an opted-in location', () => {
    const named = [nl({ id: 'office-id', auto_create_activity: true })]
    const visits = [
      visit({ source: 'detected', named_location_id: undefined }),
      visit({ source: 'owntracks', named_location_id: undefined }),
      visit({ source: 'unknown', named_location_id: undefined }),
    ]
    expect(visitsToActivities(visits, named)).toEqual([])
  })

  test('returns empty when no named locations are opted in', () => {
    const named = [nl({ auto_create_activity: false })]
    const visits = [visit({ named_location_id: 'nl-1' })]
    expect(visitsToActivities(visits, named)).toEqual([])
  })
})

const fix = (overrides: Partial<PlaceFix>): PlaceFix => ({
  lat: 59.33,
  lon: 18.07,
  regions: [],
  time: new Date('2026-04-19T09:00:00Z'),
  ...overrides,
})

const OFFICE = nl({ auto_create_activity: true, id: 'office-id', lat: 59.33, lon: 18.07, name: 'Office' })
const GYM = nl({ auto_create_activity: true, id: 'gym-id', lat: 59.35, lon: 18.1, name: 'Gym' })

describe('visitsSafeToMaterialize', () => {
  const office = visit({ named_location_id: 'office-id' })
  const gym = visit({
    end_time: new Date('2026-04-19T13:00:00Z'),
    lat: 59.35,
    lon: 18.1,
    name: 'Gym',
    named_location_id: 'gym-id',
    start_time: new Date('2026-04-19T12:00:00Z'),
  })

  test('drops the first visit when the fix before the window is at the same place', () => {
    expect(visitsSafeToMaterialize([office, gym], fix({}), [OFFICE, GYM])).toEqual([gym])
  })

  test('keeps the first visit when the fix before the window is at another named place', () => {
    expect(visitsSafeToMaterialize([office, gym], fix({ lat: 59.35, lon: 18.1 }), [OFFICE, GYM])).toEqual([
      office,
      gym,
    ])
  })

  test('keeps the first visit when the fix before the window is at no named place', () => {
    expect(visitsSafeToMaterialize([office], fix({ lat: 59.5, lon: 18.5 }), [OFFICE, GYM])).toEqual([office])
  })

  test('keeps every visit when there is no fix before the window', () => {
    expect(visitsSafeToMaterialize([office, gym], undefined, [OFFICE, GYM])).toEqual([office, gym])
  })

  test('keeps a visit the window cuts only at its end', () => {
    const ongoing = visit({ end_time: new Date('2026-04-19T12:00:00Z'), named_location_id: 'office-id' })
    expect(visitsSafeToMaterialize([ongoing], fix({ lat: 59.35, lon: 18.1 }), [OFFICE, GYM])).toEqual([
      ongoing,
    ])
  })

  test('only the first visit can continue from before the window', () => {
    const later = visit({ named_location_id: 'office-id', start_time: new Date('2026-04-19T14:00:00Z') })
    expect(visitsSafeToMaterialize([gym, later], fix({}), [OFFICE, GYM])).toEqual([gym, later])
  })

  test('keeps a first visit that is not to a named place', () => {
    const somewhere = visit({ lat: 59.5, lon: 18.5, name: 'Somewhere', source: 'unknown' })
    expect(visitsSafeToMaterialize([somewhere, gym], fix({}), [OFFICE, GYM])).toEqual([somewhere, gym])
  })
})

const deps = (named: NamedLocation[], fixBefore?: PlaceFix): MaterializeDeps => ({
  getLastFixBefore: vi.fn().mockResolvedValue(fixBefore),
  getNamedLocations: vi.fn().mockResolvedValue(named),
  insertActivities: vi.fn().mockResolvedValue(undefined),
  softDeleteActivitiesCoveredBy: vi.fn().mockResolvedValue(0),
})

const windowStart = new Date('2026-04-19T10:00:00Z')

describe('materializeFromVisits', () => {
  test('upserts activities for opted-in named visits', async () => {
    const named = [nl({ id: 'nl-1', auto_create_activity: true })]
    const visits = [visit({ named_location_id: 'nl-1' })]
    const d = deps(named)

    const result = await materializeFromVisits('user', windowStart, visits, d)

    expect(result).toEqual({ upserted: 1 })
    expect(d.insertActivities).toHaveBeenCalledWith(
      'user',
      expect.arrayContaining([expect.objectContaining({ activity_type: 'location_visit' })]),
    )
  })

  test('looks for the fix before the window up to a week back and leaves out a visit it continues', async () => {
    const d = deps([OFFICE, GYM], fix({}))
    const gym = visit({
      lat: 59.35,
      lon: 18.1,
      name: 'Gym',
      named_location_id: 'gym-id',
      start_time: new Date('2026-04-19T12:00:00Z'),
      end_time: new Date('2026-04-19T13:00:00Z'),
    })

    const result = await materializeFromVisits(
      'user',
      windowStart,
      [visit({ named_location_id: 'office-id', start_time: windowStart }), gym],
      d,
    )

    expect(result).toEqual({ upserted: 1 })
    expect(d.getLastFixBefore).toHaveBeenCalledWith('user', windowStart, new Date('2026-04-12T10:00:00Z'))
    expect(d.insertActivities).toHaveBeenCalledWith('user', [
      expect.objectContaining({ external_id: `locvisit_gym-id_${gym.start_time.getTime()}` }),
    ])
  })

  test('removes what earlier windows made of parts of the visits it upserts', async () => {
    const d = deps([OFFICE])
    const start = new Date('2026-04-19T08:00:00Z')

    await materializeFromVisits(
      'user',
      windowStart,
      [visit({ named_location_id: 'office-id', start_time: start })],
      d,
    )

    expect(d.softDeleteActivitiesCoveredBy).toHaveBeenCalledWith('user', 'location-detection', [
      { external_id: `locvisit_office-id_${start.getTime()}`, external_id_prefix: 'locvisit_office-id_' },
    ])
  })

  test('does not look for the fix before the window when the first visit makes no activity', async () => {
    const d = deps([OFFICE])
    const visits = [
      visit({ named_location_id: 'office-id', duration_minutes: 5 }),
      visit({ named_location_id: 'office-id', start_time: new Date('2026-04-19T12:00:00Z') }),
    ]

    const result = await materializeFromVisits('user', windowStart, visits, d)

    expect(result).toEqual({ upserted: 1 })
    expect(d.getLastFixBefore).not.toHaveBeenCalled()
  })

  test('writes and removes nothing when the only visit continues from before the window', async () => {
    const d = deps([OFFICE], fix({}))

    const result = await materializeFromVisits(
      'user',
      windowStart,
      [visit({ named_location_id: 'office-id' })],
      d,
    )

    expect(result).toEqual({ upserted: 0 })
    expect(d.insertActivities).not.toHaveBeenCalled()
    expect(d.softDeleteActivitiesCoveredBy).not.toHaveBeenCalled()
  })

  test('short-circuits without fetching named locations when no named visits present', async () => {
    const visits = [visit({ source: 'detected', named_location_id: undefined })]
    const d = deps([])

    const result = await materializeFromVisits('user', windowStart, visits, d)

    expect(result).toEqual({ upserted: 0 })
    expect(d.getNamedLocations).not.toHaveBeenCalled()
    expect(d.insertActivities).not.toHaveBeenCalled()
  })

  test('returns 0 when named locations exist but none are opted in', async () => {
    const named = [nl({ id: 'nl-1', auto_create_activity: false })]
    const visits = [visit({ named_location_id: 'nl-1' })]
    const d = deps(named)

    const result = await materializeFromVisits('user', windowStart, visits, d)

    expect(result).toEqual({ upserted: 0 })
    expect(d.insertActivities).not.toHaveBeenCalled()
  })
})

describe('materializeForRange', () => {
  test('fetches visits then materializes them for the window start', async () => {
    const named = [nl({ id: 'nl-1', auto_create_activity: true })]
    const visits = [visit({ named_location_id: 'nl-1' })]
    const start = new Date('2026-04-19T00:00:00Z')
    const end = new Date('2026-04-20T00:00:00Z')
    const getPlaceVisits = vi.fn().mockResolvedValue(visits)
    const d = deps(named)

    const result = await materializeForRange('user', start, end, { ...d, getPlaceVisits })

    expect(getPlaceVisits).toHaveBeenCalledWith('user', start, end)
    expect(d.getLastFixBefore).toHaveBeenCalledWith('user', start, new Date('2026-04-12T00:00:00Z'))
    expect(result).toEqual({ upserted: 1 })
  })
})
