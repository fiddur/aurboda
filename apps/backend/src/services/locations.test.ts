import { describe, expect, test } from 'vitest'

import {
  clusterStays,
  detectStays,
  fixContinuesVisit,
  groupFixesIntoVisits,
  type LocationPoint,
  mergeShortUnknownVisits,
  type PlaceFix,
  type PlaceVisit,
  type Stay,
  visitsWithLastKnown,
} from './locations.ts'

describe('detectStays', () => {
  const makePoint = (lat: number, lon: number, minutesOffset: number): LocationPoint => ({
    lat,
    lon,
    time: new Date(Date.UTC(2024, 0, 15, 10, minutesOffset, 0)),
  })

  test('returns empty array for empty input', () => {
    expect(detectStays([])).toEqual([])
  })

  test('returns empty array for single point', () => {
    const points = [makePoint(59.33, 18.07, 0)]
    expect(detectStays(points)).toEqual([])
  })

  test('detects a stay when points are within radius for 60+ minutes', () => {
    // Points within ~100m of each other over 90 minutes
    const points = [
      makePoint(59.33, 18.07, 0),
      makePoint(59.33005, 18.07005, 15),
      makePoint(59.3301, 18.0701, 30),
      makePoint(59.33005, 18.07005, 45),
      makePoint(59.33, 18.07, 60),
      makePoint(59.33005, 18.07005, 90),
    ]

    const stays = detectStays(points, 200, 60)

    expect(stays).toHaveLength(1)
    expect(stays[0].duration_minutes).toBe(90)
    expect(stays[0].lat).toBeCloseTo(59.33, 2)
    expect(stays[0].lon).toBeCloseTo(18.07, 2)
  })

  test('does not detect stay if duration is less than minimum', () => {
    // Points within radius but only 45 minutes
    const points = [
      makePoint(59.33, 18.07, 0),
      makePoint(59.33005, 18.07005, 15),
      makePoint(59.3301, 18.0701, 30),
      makePoint(59.33005, 18.07005, 45),
    ]

    const stays = detectStays(points, 200, 60)
    expect(stays).toHaveLength(0)
  })

  test('detects multiple stays', () => {
    // First stay: 0-90 minutes at location A
    // Movement: 100 minutes
    // Second stay: 110-200 minutes at location B (far away)
    const points = [
      // Stay 1 (59.33, 18.07)
      makePoint(59.33, 18.07, 0),
      makePoint(59.33005, 18.07005, 30),
      makePoint(59.33, 18.07, 60),
      makePoint(59.33005, 18.07005, 90),
      // Movement
      makePoint(59.35, 18.1, 100),
      // Stay 2 (59.40, 18.15) - ~10km away
      makePoint(59.4, 18.15, 110),
      makePoint(59.40005, 18.15005, 140),
      makePoint(59.4, 18.15, 170),
      makePoint(59.40005, 18.15005, 200),
    ]

    const stays = detectStays(points, 200, 60)

    expect(stays).toHaveLength(2)
    expect(stays[0].duration_minutes).toBe(90)
    expect(stays[0].lat).toBeCloseTo(59.33, 2)
    expect(stays[1].duration_minutes).toBe(90)
    expect(stays[1].lat).toBeCloseTo(59.4, 2)
  })

  test('respects custom radius', () => {
    // Points are ~150m apart - should be one stay with 200m radius, two with 100m
    const points = [
      makePoint(59.33, 18.07, 0),
      makePoint(59.331, 18.071, 30), // ~140m away
      makePoint(59.33, 18.07, 60),
      makePoint(59.331, 18.071, 90),
    ]

    const staysLargeRadius = detectStays(points, 200, 60)
    expect(staysLargeRadius).toHaveLength(1)

    const staysSmallRadius = detectStays(points, 100, 60)
    expect(staysSmallRadius).toHaveLength(0) // Can't form valid stay with small radius
  })
})

describe('clusterStays', () => {
  const makeStay = (lat: number, lon: number, durationMinutes: number, dayOffset: number): Stay => ({
    duration_minutes: durationMinutes,
    end_time: new Date(Date.UTC(2024, 0, 15 + dayOffset, 12, 0, 0)),
    lat,
    lon,
    points: [{ lat, lon, time: new Date(Date.UTC(2024, 0, 15 + dayOffset, 10, 0, 0)) }],
    start_time: new Date(Date.UTC(2024, 0, 15 + dayOffset, 10, 0, 0)),
  })

  test('returns empty array for empty input', () => {
    expect(clusterStays([])).toEqual([])
  })

  test('returns single cluster for single stay', () => {
    const stays = [makeStay(59.33, 18.07, 120, 0)]

    const clusters = clusterStays(stays)

    expect(clusters).toHaveLength(1)
    expect(clusters[0].lat).toBeCloseTo(59.33, 2)
    expect(clusters[0].lon).toBeCloseTo(18.07, 2)
    expect(clusters[0].totalMinutes).toBe(120)
    expect(clusters[0].visitCount).toBe(1)
  })

  test('clusters nearby stays together', () => {
    // Two stays at the same location on different days
    const stays = [
      makeStay(59.33, 18.07, 120, 0),
      makeStay(59.3305, 18.0705, 90, 1), // ~70m away
    ]

    const clusters = clusterStays(stays, 200)

    expect(clusters).toHaveLength(1)
    expect(clusters[0].totalMinutes).toBe(210)
    expect(clusters[0].visitCount).toBe(2)
  })

  test('keeps distant stays as separate clusters', () => {
    // Two stays at different locations
    const stays = [
      makeStay(59.33, 18.07, 120, 0),
      makeStay(59.4, 18.15, 90, 1), // ~10km away
    ]

    const clusters = clusterStays(stays, 200)

    expect(clusters).toHaveLength(2)
    expect(clusters[0].totalMinutes).toBe(120)
    expect(clusters[1].totalMinutes).toBe(90)
  })

  test('tracks first and last visit times', () => {
    const stays = [
      makeStay(59.33, 18.07, 60, 0),
      makeStay(59.33, 18.07, 60, 5),
      makeStay(59.33, 18.07, 60, 10),
    ]

    const clusters = clusterStays(stays)

    expect(clusters).toHaveLength(1)
    expect(clusters[0].visitCount).toBe(3)
    expect(clusters[0].firstVisit).toContain('2024-01-15')
    expect(clusters[0].lastVisit).toContain('2024-01-25')
  })
})

describe('mergeShortUnknownVisits', () => {
  const makeVisit = (
    name: string,
    source: PlaceVisit['source'],
    startMinutes: number,
    durationMinutes: number,
  ): PlaceVisit => {
    const startTime = new Date(Date.UTC(2024, 0, 15, 10, startMinutes, 0))
    const endTime = new Date(startTime.getTime() + durationMinutes * 60 * 1000)
    return {
      duration_minutes: durationMinutes,
      end_time: endTime,
      lat: 59.33,
      lon: 18.07,
      name,
      source,
      start_time: startTime,
    }
  }

  test('returns empty array for empty input', () => {
    expect(mergeShortUnknownVisits([])).toEqual([])
  })

  test('keeps all visits when none are short unknown', () => {
    const visits = [makeVisit('Home', 'named', 0, 60), makeVisit('Office', 'named', 70, 120)]

    const result = mergeShortUnknownVisits(visits)

    expect(result).toHaveLength(2)
    expect(result[0].name).toBe('Home')
    expect(result[1].name).toBe('Office')
  })

  test('keeps unknown visits that are >= 5 minutes', () => {
    const visits = [
      makeVisit('Home', 'named', 0, 60),
      makeVisit('Somewhere', 'unknown', 60, 10),
      makeVisit('Office', 'named', 70, 120),
    ]

    const result = mergeShortUnknownVisits(visits)

    expect(result).toHaveLength(3)
    expect(result[1].name).toBe('Somewhere')
  })

  test('merges short unknown visit into previous visit', () => {
    const visits = [
      makeVisit('Home', 'named', 0, 60),
      makeVisit('Somewhere', 'unknown', 60, 3), // short GPS jump
      makeVisit('Office', 'named', 63, 120),
    ]

    const result = mergeShortUnknownVisits(visits)

    expect(result).toHaveLength(2)
    expect(result[0].name).toBe('Home')
    expect(result[0].duration_minutes).toBe(63) // extended to cover the gap
    expect(result[1].name).toBe('Office')
  })

  test('extends next visit backwards when no previous visit exists', () => {
    const visits = [
      makeVisit('Somewhere', 'unknown', 0, 2), // short GPS jump at start
      makeVisit('Home', 'named', 2, 60),
    ]

    const result = mergeShortUnknownVisits(visits)

    expect(result).toHaveLength(1)
    expect(result[0].name).toBe('Home')
    expect(result[0].duration_minutes).toBe(62) // extended backwards
  })

  test('drops short unknown visit if it is the only visit', () => {
    const visits = [makeVisit('Somewhere', 'unknown', 0, 2)]

    const result = mergeShortUnknownVisits(visits)

    expect(result).toHaveLength(0)
  })

  test('handles multiple short unknown visits in sequence', () => {
    const visits = [
      makeVisit('Home', 'named', 0, 60),
      makeVisit('Somewhere', 'unknown', 60, 2),
      makeVisit('Somewhere', 'unknown', 62, 1),
      makeVisit('Office', 'named', 63, 120),
    ]

    const result = mergeShortUnknownVisits(visits)

    expect(result).toHaveLength(2)
    expect(result[0].name).toBe('Home')
    expect(result[0].duration_minutes).toBe(63) // extended through both gaps
    expect(result[1].name).toBe('Office')
  })

  test('respects custom minDurationMinutes', () => {
    const visits = [
      makeVisit('Home', 'named', 0, 60),
      makeVisit('Somewhere', 'unknown', 60, 8), // 8 min, below 10 min threshold
      makeVisit('Office', 'named', 68, 120),
    ]

    const result = mergeShortUnknownVisits(visits, 10)

    expect(result).toHaveLength(2)
    expect(result[0].name).toBe('Home')
    expect(result[0].duration_minutes).toBe(68) // extended
  })

  // Space/time gating (issue #811): a short unknown must be genuinely
  // contiguous with a neighbour to be absorbed, otherwise it is dropped —
  // so travel fragments can't keep extending a real stay.
  const makeVisitAt = (
    name: string,
    source: PlaceVisit['source'],
    startMinutes: number,
    durationMinutes: number,
    lat: number,
    lon: number,
  ): PlaceVisit => {
    const startTime = new Date(Date.UTC(2024, 0, 15, 10, startMinutes, 0))
    return {
      duration_minutes: durationMinutes,
      end_time: new Date(startTime.getTime() + durationMinutes * 60 * 1000),
      lat,
      lon,
      name,
      source,
      start_time: startTime,
    }
  }

  test('drops a short unknown that is spatially far from both neighbours (travel)', () => {
    // ~30 km east of the stays — a travel fix, not a glitch at the stay.
    const visits = [
      makeVisitAt('Home', 'named', 0, 60, 57.66, 12.6),
      makeVisitAt('Somewhere', 'unknown', 60, 2, 57.72, 12.92),
      makeVisitAt('Home', 'named', 62, 60, 57.66, 12.6),
    ]

    const result = mergeShortUnknownVisits(visits)

    // The travel fragment is dropped; neither Home is stretched over it.
    expect(result).toHaveLength(2)
    expect(result[0].duration_minutes).toBe(60)
    expect(result[1].duration_minutes).toBe(60)
  })

  test('does not bridge a stay across a long time gap', () => {
    // Same coordinate, but the unknown blip is ~3h after the stay ended.
    const visits = [
      makeVisitAt('Home', 'named', 0, 60, 57.66, 12.6),
      makeVisitAt('Somewhere', 'unknown', 240, 2, 57.66, 12.6),
      makeVisitAt('Office', 'named', 300, 60, 59.33, 18.07),
    ]

    const result = mergeShortUnknownVisits(visits)

    expect(result).toHaveLength(2)
    expect(result[0].name).toBe('Home')
    expect(result[0].duration_minutes).toBe(60) // NOT stretched to 242
    expect(result[1].name).toBe('Office')
  })
})

describe('visitsWithLastKnown', () => {
  const HOME = { lat: 57.5768, lon: 12.6182 }
  const named = [
    {
      auto_create_activity: false,
      created_at: new Date(0),
      id: 'home-id',
      lat: HOME.lat,
      lon: HOME.lon,
      name: 'Hökås',
      radius: 200,
      updated_at: new Date(0),
    },
  ]
  const at = (h: number, m: number) => new Date(Date.UTC(2026, 9, 7, h, m))
  const fix = (h: number, m: number, lat = HOME.lat, lon = HOME.lon): PlaceFix => ({
    lat,
    lon,
    regions: [],
    time: at(h, m),
  })
  const start = at(10, 5)
  const end = at(10, 25)

  test('no fix in the range: the last known place spans the whole range, marked inferred', () => {
    const visits = visitsWithLastKnown([], fix(9, 16), start, end, named, [])

    expect(visits).toHaveLength(1)
    expect(visits[0]).toMatchObject({
      duration_minutes: 20,
      end_time: end,
      inferred_from: at(9, 16),
      name: 'Hökås',
      named_location_id: 'home-id',
      start_time: start,
    })
  })

  test('a fix in the range at the same place extends the visit, which is then observed', () => {
    const visits = visitsWithLastKnown([fix(10, 20)], fix(9, 16), start, end, named, [])

    expect(visits).toHaveLength(1)
    expect(visits[0]).toMatchObject({ end_time: at(10, 20), start_time: start })
    expect(visits[0]!.inferred_from).toBeUndefined()
  })

  test('a fix in the range elsewhere ends the carried visit at that fix', () => {
    const visits = visitsWithLastKnown([fix(10, 15, 57.7, 12.9)], fix(9, 16), start, end, named, [])

    expect(visits.map((v) => [v.name, v.inferred_from, v.duration_minutes])).toEqual([
      ['Hökås', at(9, 16), 10],
      ['Somewhere', undefined, 0],
    ])
    expect(visits[0]!.end_time).toEqual(at(10, 15))
  })
})

describe('mergeShortUnknownVisits with a carried-forward visit', () => {
  test('keeps a short unknown visit that was carried forward', () => {
    const visit: PlaceVisit = {
      duration_minutes: 2,
      end_time: new Date(Date.UTC(2026, 0, 1, 10, 2)),
      inferred_from: new Date(Date.UTC(2026, 0, 1, 8, 0)),
      lat: 57.7,
      lon: 12.9,
      name: 'Somewhere',
      source: 'unknown',
      start_time: new Date(Date.UTC(2026, 0, 1, 10, 0)),
    }
    expect(mergeShortUnknownVisits([visit])).toEqual([visit])
  })
})

describe('groupFixesIntoVisits region sources', () => {
  const fixAt = (m: number, source: string, regions = ['Work']): PlaceFix => ({
    lat: 59.3,
    lon: 18.1,
    regions,
    source,
    time: new Date(Date.UTC(2026, 10, 10, 9, m)),
  })

  test('a Home Assistant zone away from named and detected places is a home_assistant visit', () => {
    const visits = groupFixesIntoVisits([fixAt(0, 'home_assistant'), fixAt(30, 'home_assistant')], [], [])
    expect(visits).toHaveLength(1)
    expect(visits[0]).toMatchObject({ duration_minutes: 30, name: 'Work', source: 'home_assistant' })
  })

  test('an OwnTracks region keeps the owntracks source', () => {
    expect(groupFixesIntoVisits([fixAt(0, 'owntracks')], [], [])[0]).toMatchObject({
      name: 'Work',
      source: 'owntracks',
    })
  })

  test('a named location still wins over a Home Assistant zone', () => {
    const named = [
      {
        auto_create_activity: false,
        created_at: new Date(0),
        id: 'office',
        lat: 59.3,
        lon: 18.1,
        name: 'Office',
        radius: 100,
        updated_at: new Date(0),
      },
    ]
    expect(groupFixesIntoVisits([fixAt(0, 'home_assistant')], named, [])[0]).toMatchObject({
      name: 'Office',
      source: 'named',
    })
  })
})

describe('fixContinuesVisit', () => {
  const office = {
    auto_create_activity: true,
    created_at: new Date(0),
    id: 'office',
    lat: 59.3,
    lon: 18.1,
    name: 'Office',
    radius: 100,
    updated_at: new Date(0),
  }
  const fixAt = (hour: number, lat = 59.3, lon = 18.1): PlaceFix => ({
    lat,
    lon,
    regions: [],
    time: new Date(Date.UTC(2026, 10, 10, hour)),
  })
  const visitFrom = (fixes: PlaceFix[]): PlaceVisit => groupFixesIntoVisits(fixes, [office], [])[0]

  test('agrees with the grouping on a named visit, whatever the gap', () => {
    const visit = visitFrom([fixAt(20), fixAt(21)])
    expect(groupFixesIntoVisits([fixAt(2), fixAt(20), fixAt(21)], [office], [])).toHaveLength(1)
    expect(fixContinuesVisit(fixAt(2), visit, [office], [])).toBe(true)
  })

  test('a fix at another place does not continue a named visit', () => {
    expect(fixContinuesVisit(fixAt(9, 59.5, 18.5), visitFrom([fixAt(10), fixAt(11)]), [office], [])).toBe(
      false,
    )
  })

  test('agrees with the grouping on an unknown visit after a long gap', () => {
    const visit = visitFrom([fixAt(20, 59.5, 18.5), fixAt(21, 59.5, 18.5)])
    expect(groupFixesIntoVisits([fixAt(2, 59.5, 18.5), fixAt(20, 59.5, 18.5)], [office], [])).toHaveLength(2)
    expect(fixContinuesVisit(fixAt(2, 59.5, 18.5), visit, [office], [])).toBe(false)
    expect(fixContinuesVisit(fixAt(19, 59.5, 18.5), visit, [office], [])).toBe(true)
  })
})
