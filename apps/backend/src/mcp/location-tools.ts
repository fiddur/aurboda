import {
  addNamedLocationBodySchema,
  getDetectedLocationsToolSchema,
  promoteDetectedLocationBodySchema,
  rawLocationsQuerySchema,
  tzSchema,
  updateNamedLocationBodySchema,
} from '@aurboda/api-spec'
import { z } from 'zod'

import { getDetectedLocations as getStoredDetectedLocations } from '../db/index.ts'
import {
  deleteNamedLocation,
  getDetectedLocations,
  getNamedLocations,
  getRawLocationPoints,
  insertNamedLocation,
  type NamedLocationsChanged,
  updateNamedLocation,
} from '../services/locations.ts'
import { errorResponse, jsonResponse, type McpServer, parameterError, tzJsonResponse } from './helpers.ts'

export const registerLocationTools = (
  server: McpServer,
  user: string,
  onNamedLocationsChanged?: NamedLocationsChanged,
) => {
  server.tool(
    'get_named_locations',
    'List all named locations. These are user-defined places with names and coordinates.',
    {},
    async () => {
      const locations = await getNamedLocations(user)
      return jsonResponse({ data: locations, success: true })
    },
  )

  server.tool(
    'get_detected_locations',
    `Get frequently visited locations that are not yet named, found in a time range or stored from before.
- detect (default): finds the places where the user spent 60+ minutes from start to end. Returns coordinates, visit count, and total time spent.
- stored: the locations previously detected and stored in the database, with geocoded addresses, in UTC whatever tz is.`,
    { ...getDetectedLocationsToolSchema.shape, tz: tzSchema },
    async ({ tz, view = 'detect', ...given }) => {
      const problem = parameterError(
        `view "${view}"`,
        given,
        view === 'detect' ? { needs: ['start', 'end'], takes: ['min_duration'] } : {},
      )
      if (problem) return errorResponse(problem)
      if (view === 'stored') {
        return jsonResponse({ data: await getStoredDetectedLocations(user), success: true })
      }
      const detected = await getDetectedLocations(user, {
        end: new Date(given.end!),
        minDurationMinutes: given.min_duration,
        start: new Date(given.start!),
      })
      return tzJsonResponse({ data: detected, success: true }, tz)
    },
  )

  server.tool(
    'get_raw_locations',
    'Get the raw GPS points recorded in a time range, earliest first: lat, lon and time of each, from every source or only `source` (e.g. owntracks, home_assistant, garmin). Set `limit` on a long range: every point is answered by default.',
    { ...rawLocationsQuerySchema.shape, tz: tzSchema },
    async ({ end, limit, source, start, tz }) => {
      const points = await getRawLocationPoints(user, new Date(start), new Date(end), { limit, source })
      return tzJsonResponse({ data: points, success: true }, tz)
    },
  )

  server.tool(
    'add_named_location',
    'Create a named location. Use this to save a frequently visited place with a name.',
    { ...addNamedLocationBodySchema.shape },
    async ({ lat, lon, name, radius }) => {
      const location = await insertNamedLocation(user, { lat, lon, name, radius })
      onNamedLocationsChanged?.(user)
      return jsonResponse({ data: location, success: true })
    },
  )

  server.tool(
    'update_named_location',
    'Update an existing named location. Can change name, coordinates, or radius.',
    {
      id: z.string().describe('The ID of the named location to update'),
      ...updateNamedLocationBodySchema.shape,
    },
    async ({ id, lat, lon, name, radius }) => {
      if ((lat !== undefined && lon === undefined) || (lon !== undefined && lat === undefined)) {
        return errorResponse('lat and lon must be provided together.')
      }

      if (lat !== undefined && (lat < -90 || lat > 90)) {
        return errorResponse('Invalid latitude. Must be between -90 and 90.')
      }
      if (lon !== undefined && (lon < -180 || lon > 180)) {
        return errorResponse('Invalid longitude. Must be between -180 and 180.')
      }

      const location = await updateNamedLocation(user, id, { lat, lon, name, radius })
      if (!location) {
        return jsonResponse({ error: 'Named location not found', success: false })
      }
      onNamedLocationsChanged?.(user)
      return jsonResponse({ data: location, success: true })
    },
  )

  server.tool(
    'delete_named_location',
    'Delete a named location by its ID.',
    {
      id: z.string().describe('The ID of the named location to delete'),
    },
    async ({ id }) => {
      const deleted = await deleteNamedLocation(user, id)
      if (!deleted) {
        return jsonResponse({ error: 'Named location not found', success: false })
      }
      onNamedLocationsChanged?.(user)
      return jsonResponse({ success: true })
    },
  )

  server.tool(
    'promote_detected_location',
    'Create a named location from detected coordinates. Use after get_detected_locations to save a frequently visited place.',
    { ...promoteDetectedLocationBodySchema.shape },
    async ({ lat, lon, name, radius }) => {
      const location = await insertNamedLocation(user, { lat, lon, name, radius })
      onNamedLocationsChanged?.(user)
      return jsonResponse({ data: location, success: true })
    },
  )
}
