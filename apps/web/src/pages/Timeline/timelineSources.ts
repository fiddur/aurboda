import { fetchActivities, fetchPlaces } from '../../state/api'

/**
 * The Location lane draws every place visit from `/locations`, the source the Places page reads, not
 * `location_visit` activities: those exist only for named locations opted in with `auto_create_activity`, so a
 * user who never ticked it saw an empty lane.
 */
export const TIMELINE_EXCLUDED_ACTIVITY_TYPES: readonly string[] = ['location_visit']

export const fetchTimelineActivities = (start: Date, end: Date) =>
  fetchActivities(start, end, undefined, [...TIMELINE_EXCLUDED_ACTIVITY_TYPES])

export const fetchLocationLane = (start: Date, end: Date) => fetchPlaces(start, end)
