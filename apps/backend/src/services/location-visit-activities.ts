/**
 * Convert place visits to `location_visit` activities, for named locations
 * the user has opted into with `auto_create_activity=true`.
 *
 * Place visits are computed on-demand from raw GPS data via getPlaceVisits;
 * they are not persisted. This module turns the ephemeral visits into
 * first-class activities so they show up in charts, daily summaries, and
 * deduction-rule queries that read from the unified activities table.
 *
 * Idempotent: external_id is `locvisit_${named_location_id}_${startEpochMs}`,
 * so re-running for the same range upserts cleanly via the
 * (source, external_id) unique index.
 */

import type { CoveringActivityKey } from '../db/index.ts'
import type { Activity, NamedLocation } from '../db/types.ts'

import { fixContinuesVisit, type PlaceFix, type PlaceVisit } from './locations.ts'

/** Minimum visit duration before we materialize an activity. */
const MIN_VISIT_MINUTES = 10

const SOURCE = 'location-detection'

/**
 * How far before a window to look for the fix its first visit may continue from. Visit grouping
 * joins the fixes at a named location whatever the gap between them, so this is no grouping rule:
 * it keeps a fix from before a phone went silent for days from hiding the stay a window observed.
 */
const CONTINUED_STAY_LOOKBACK_MS = 7 * 24 * 3_600_000

const externalIdPrefix = (namedLocationId: string): string => `locvisit_${namedLocationId}_`

const coveringKey = (external_id: string): CoveringActivityKey => ({
  external_id,
  external_id_prefix: external_id.replace(/\d+$/, ''),
})

export const visitsToActivities = (visits: PlaceVisit[], namedLocations: NamedLocation[]): Activity[] => {
  const optedInById = new Map<string, NamedLocation>()
  for (const nl of namedLocations) {
    if (nl.auto_create_activity) optedInById.set(nl.id, nl)
  }
  if (optedInById.size === 0) return []

  const activities: Activity[] = []
  for (const visit of visits) {
    if (visit.source !== 'named' || !visit.named_location_id) continue
    const named = optedInById.get(visit.named_location_id)
    if (!named) continue
    if (visit.duration_minutes < MIN_VISIT_MINUTES) continue
    activities.push({
      activity_type: 'location_visit',
      data: {
        lat: visit.lat,
        location_name: visit.name,
        lon: visit.lon,
      },
      end_time: visit.end_time,
      external_id: `${externalIdPrefix(visit.named_location_id)}${visit.start_time.getTime()}`,
      source: SOURCE,
      start_time: visit.start_time,
    })
  }
  return activities
}

/**
 * A window that opens in the middle of a stay sees the stay begin at its first fix, so its first
 * visit would be keyed on a start of its own, next to the whole stay's (#2177). It is left out
 * when the fix before the window belongs to it. A visit the window cuts at its end has the
 * stay's start, and a later window that sees more of it upserts it to its full length.
 */
export const visitsSafeToMaterialize = (
  visits: PlaceVisit[],
  fixBeforeStart: PlaceFix | undefined,
  namedLocations: NamedLocation[],
): PlaceVisit[] => {
  const [first, ...rest] = visits
  if (!first || !fixBeforeStart || first.source !== 'named') return visits
  // A named location wins over a detected one, so detected locations cannot change whether a
  // fix continues a named visit.
  return fixContinuesVisit(fixBeforeStart, first, namedLocations, []) ? rest : visits
}

/**
 * Dependencies for the materialize helpers, kept narrow so callers can
 * inject mocks in tests.
 */
export interface MaterializeDeps {
  getNamedLocations: (user: string) => Promise<NamedLocation[]>
  getLastFixBefore: (user: string, before: Date, notBefore: Date) => Promise<PlaceFix | undefined>
  insertActivities: (user: string, activities: Activity[]) => Promise<unknown>
  softDeleteActivitiesCoveredBy: (
    user: string,
    source: string,
    covering: CoveringActivityKey[],
  ) => Promise<number>
}

/**
 * Upsert `location_visit` activities for the visits of the window starting at `start` to
 * opted-in named locations, and remove the activities that earlier windows made of parts of
 * them. Caller supplies the already-computed visits (typically from a preceding
 * `getPlaceVisits` call for that window).
 */
export const materializeFromVisits = async (
  user: string,
  start: Date,
  visits: PlaceVisit[],
  deps: MaterializeDeps,
): Promise<{ upserted: number }> => {
  if (!visits.some((v) => v.source === 'named')) return { upserted: 0 }

  const namedLocations = await deps.getNamedLocations(user)
  const optedIn = namedLocations.filter((nl) => nl.auto_create_activity)
  if (optedIn.length === 0) return { upserted: 0 }

  const fixBeforeStart =
    visitsToActivities(visits.slice(0, 1), optedIn).length > 0
      ? await deps.getLastFixBefore(user, start, new Date(start.getTime() - CONTINUED_STAY_LOOKBACK_MS))
      : undefined
  const activities = visitsToActivities(
    visitsSafeToMaterialize(visits, fixBeforeStart, namedLocations),
    optedIn,
  )
  if (activities.length === 0) return { upserted: 0 }

  await deps.insertActivities(user, activities)
  await deps.softDeleteActivitiesCoveredBy(
    user,
    SOURCE,
    activities.flatMap(({ external_id }) => (external_id ? [coveringKey(external_id)] : [])),
  )
  return { upserted: activities.length }
}

/**
 * Convenience wrapper for the proactive-materialization path: fetch visits
 * for [start, end] then materialize. Use `materializeFromVisits` directly
 * when the caller already has the visits in hand.
 */
export const materializeForRange = async (
  user: string,
  start: Date,
  end: Date,
  deps: MaterializeDeps & {
    getPlaceVisits: (user: string, start: Date, end: Date) => Promise<PlaceVisit[]>
  },
): Promise<{ upserted: number }> => {
  const visits = await deps.getPlaceVisits(user, start, end)
  return materializeFromVisits(user, start, visits, deps)
}
