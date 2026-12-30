import { getPlacesSummaryToolSchema, locationsQuerySchema, tzSchema } from '@aurboda/api-spec'

import {
  getLocationSummary,
  getPlacesSummary,
  queryLocations,
  queryOvernightStays,
} from '../services/queries/index.ts'
import { errorResponse, type McpServer, parameterError, tzJsonResponse } from './helpers.ts'

export const registerPlaceTools = (
  server: McpServer,
  user: string,
  isReadOnly: (user: string) => Promise<boolean>,
) => {
  server.tool(
    'query_locations',
    'Query location/place visits for a time range. Returns places visited with names, coordinates, duration, and source (named, detected, owntracks or home_assistant region, or unknown). With last_known_hours, a range that starts before its first GPS fix gets the place of the last earlier fix, marked inferred_from.',
    { ...locationsQuerySchema.shape, tz: tzSchema },
    async ({ end, last_known_hours, start, tz }) => {
      const options = { lastKnownHours: last_known_hours }
      const places = await queryLocations(user, new Date(start), new Date(end), options, isReadOnly)
      return tzJsonResponse({ data: places, success: true }, tz)
    },
  )

  server.tool(
    'get_places_summary',
    `Summary of the time and nights spent at places in a time range: all places, one named place, or each night at that place.
- Without location_name: where the nights were spent and the named places visited. Each night (by its evening date in tz) goes to the place the user was at 03:00 the next morning, a phone at rest included: nights per named place, nights elsewhere (not a named location), nights without location data, and nights at home (home_location, default "Home", case-insensitive) and away. Also the number of distinct named places, the visits to them (fragments of one stay count once) and the five named places with the most nights, with their nights, visits and hours.
- With location_name: total visits, total nights and total hours at that place, and with group_by a breakdown per day, week, month or year.
- With location_name and view overnight_stays: each night at that place. A night between day D and day D+1 counts when a visit overlaps both the evening window (>=17:00 of D, configurable via departure_after) and the morning window (<=10:00 of D+1, configurable via arrival_before), with both moments interpreted in tz. Multi-night visits yield one entry per crossed night, all sharing the same arrival/departure timestamps but with distinct overnight_date values.`,
    { ...getPlacesSummaryToolSchema.shape },
    async ({ end, start, tz, view = 'summary', ...given }) => {
      const { arrival_before, departure_after, group_by, home_location, location_name } = given
      const range = { end: new Date(end), start: new Date(start), tz }

      if (view === 'overnight_stays') {
        const problem = parameterError('view "overnight_stays"', given, {
          needs: ['location_name'],
          takes: ['arrival_before', 'departure_after'],
        })
        if (problem) return errorResponse(problem)
        const result = await queryOvernightStays(user, {
          ...range,
          arrivalBefore: arrival_before,
          departureAfter: departure_after,
          locationName: location_name!,
        })
        return tzJsonResponse({ data: result.data, success: true, total_nights: result.total_nights }, tz)
      }

      if (location_name !== undefined) {
        const problem = parameterError('A summary of one place', given, {
          takes: ['group_by', 'location_name'],
        })
        if (problem) return errorResponse(problem)
        const summary = await getLocationSummary(user, {
          ...range,
          groupBy: group_by,
          locationName: location_name,
        })
        return tzJsonResponse({ data: summary, success: true }, tz)
      }

      const problem = parameterError('A summary of all places', given, { takes: ['home_location'] })
      if (problem) return errorResponse(problem)
      const summary = await getPlacesSummary(user, { ...range, homeName: home_location })
      return tzJsonResponse({ data: summary, success: true }, tz)
    },
  )
}
