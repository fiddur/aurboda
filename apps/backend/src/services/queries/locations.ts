import type { PlaceSummary } from './types.ts'

import { getNamedLocations, insertActivities, softDeleteActivitiesCoveredBy } from '../../db/index.ts'
import { materializeFromVisits } from '../location-visit-activities.ts'
import { getLastFixBefore, getPlaceVisits, type PlaceVisit, type PlaceVisitOptions } from '../locations.ts'

const materializeUnlessReadOnly = async (
  user: string,
  start: Date,
  visits: PlaceVisit[],
  isReadOnly: (user: string) => Promise<boolean>,
): Promise<void> => {
  if (visits.length === 0 || (await isReadOnly(user))) return
  await materializeFromVisits(user, start, visits, {
    getLastFixBefore,
    getNamedLocations,
    insertActivities,
    softDeleteActivitiesCoveredBy,
  })
}

/**
 * Query locations/places for a time range.
 *
 * Side effect: visits to named locations with auto_create_activity=true are
 * fire-and-forget materialized as location_visit activities. This is a
 * backstop — the proactive path runs after each GPS ingestion (see
 * detection-trigger). Idempotent via (source, external_id) upsert, so the
 * two paths can't double-insert. Nothing is stored for a read-only account.
 */
export async function queryLocations(
  user: string,
  start: Date,
  end: Date,
  options: PlaceVisitOptions,
  isReadOnly: (user: string) => Promise<boolean>,
): Promise<PlaceSummary[]> {
  const visits = await getPlaceVisits(user, start, end, options)

  // A visit the last known fix starts or extends begins at the queried range, not at a fix, so
  // materializing it would mint a location_visit for every range asked about.
  if (!options.lastKnownHours) {
    // Fire-and-forget. Don't let materialization failures surface to the user —
    // the /locations response is still valid GPS data either way.
    void materializeUnlessReadOnly(user, start, visits, isReadOnly).catch((err) => {
      console.error('location_visit activity materialization failed:', err)
    })
  }

  return visits.map((p) => ({
    address: p.address,
    detected_location_id: p.detected_location_id,
    duration: p.duration_minutes,
    end_time: p.end_time.toISOString(),
    inferred_from: p.inferred_from?.toISOString(),
    lat: p.lat,
    lon: p.lon,
    name: p.name,
    source: p.source,
    start_time: p.start_time.toISOString(),
  }))
}
