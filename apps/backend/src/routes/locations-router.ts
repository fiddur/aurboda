import {
  type AddNamedLocationBody,
  addNamedLocationBodySchema,
  type AddNamedLocationResponse,
  type DetectedLocationsQuery,
  detectedLocationsQuerySchema,
  type DetectedLocationsResponse,
  type LocationsQuery,
  locationsQuerySchema,
  type LocationsResponse,
  type LocationSummaryQuery,
  locationSummaryQuerySchema,
  type LocationSummaryResponse,
  type NamedLocationsResponse,
  type OvernightStaysQuery,
  overnightStaysQuerySchema,
  type OvernightStaysResponse,
  type PlacesSummaryQuery,
  placesSummaryQuerySchema,
  type PlacesSummaryResponse,
  type RawLocationsQuery,
  rawLocationsQuerySchema,
  type RawLocationsResponse,
  type PromoteDetectedLocationBody,
  promoteDetectedLocationBodySchema,
  type UpdateNamedLocationBody,
  updateNamedLocationBodySchema,
} from '@aurboda/api-spec'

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
import {
  getLocationSummary,
  getPlacesSummary,
  queryLocations,
  queryOvernightStays,
} from '../services/queries/index.ts'
import { type AnyMiddleware, type TypedRouter, typedRouter } from '../typed-router.ts'
import { validateBody, validateQuery } from '../validation.ts'

export const createLocationsRouter = (
  authMiddleware: AnyMiddleware,
  isReadOnly: (user: string) => Promise<boolean>,
  onNamedLocationsChanged?: NamedLocationsChanged,
): TypedRouter => {
  const router = typedRouter()

  router.get<Record<string, never>, LocationsResponse, unknown, LocationsQuery>(
    '/',
    authMiddleware,
    validateQuery(locationsQuerySchema),
    async (req, res) => {
      const { start, end, last_known_hours } = req.query
      const user = req.user!

      const options = { lastKnownHours: last_known_hours }
      const places = await queryLocations(user, new Date(start), new Date(end), options, isReadOnly)
      res.json({ data: places, success: true })
    },
  )

  router.get<Record<string, never>, OvernightStaysResponse, unknown, OvernightStaysQuery>(
    '/overnight-stays',
    authMiddleware,
    validateQuery(overnightStaysQuerySchema),
    async (req, res) => {
      const { arrival_before, departure_after, end, location_name, start, tz } = req.query
      const result = await queryOvernightStays(req.user!, {
        arrivalBefore: arrival_before,
        departureAfter: departure_after,
        end: new Date(end),
        locationName: location_name,
        start: new Date(start),
        tz,
      })
      res.json({ data: result.data, success: true, total_nights: result.total_nights })
    },
  )

  router.get<Record<string, never>, LocationSummaryResponse, unknown, LocationSummaryQuery>(
    '/summary',
    authMiddleware,
    validateQuery(locationSummaryQuerySchema),
    async (req, res) => {
      const { end, group_by, location_name, start, tz } = req.query
      const summary = await getLocationSummary(req.user!, {
        end: new Date(end),
        groupBy: group_by,
        locationName: location_name,
        start: new Date(start),
        tz,
      })
      res.json({ data: summary, success: true })
    },
  )

  router.get<Record<string, never>, PlacesSummaryResponse, unknown, PlacesSummaryQuery>(
    '/places-summary',
    authMiddleware,
    validateQuery(placesSummaryQuerySchema),
    async (req, res) => {
      const { end, home_location, start, tz } = req.query
      const summary = await getPlacesSummary(req.user!, {
        end: new Date(end),
        homeName: home_location,
        start: new Date(start),
        tz,
      })
      res.json({ data: summary, success: true })
    },
  )

  router.get<Record<string, never>, RawLocationsResponse, unknown, RawLocationsQuery>(
    '/raw',
    authMiddleware,
    validateQuery(rawLocationsQuerySchema),
    async (req, res) => {
      const { end, limit, source, start } = req.query
      const points = await getRawLocationPoints(req.user!, new Date(start), new Date(end), { limit, source })
      res.json({
        data: points.map((p) => ({ lat: p.lat, lon: p.lon, time: p.time.toISOString() })),
        success: true,
      })
    },
  )

  router.get<Record<string, never>, NamedLocationsResponse>('/named', authMiddleware, async (req, res) => {
    const locations = await getNamedLocations(req.user!)
    res.json({ data: locations, success: true })
  })

  router.post<Record<string, never>, AddNamedLocationResponse, AddNamedLocationBody>(
    '/named',
    authMiddleware,
    validateBody(addNamedLocationBodySchema),
    async (req, res) => {
      const { auto_create_activity, lat, lon, name, radius } = req.body
      const user = req.user!

      const location = await insertNamedLocation(user, {
        auto_create_activity,
        lat,
        lon,
        name,
        radius,
      })
      onNamedLocationsChanged?.(user)
      res.json({ data: location, success: true })
    },
  )

  router.patch<{ id: string }, AddNamedLocationResponse, UpdateNamedLocationBody>(
    '/named/:id',
    authMiddleware,
    validateBody(updateNamedLocationBodySchema),
    async (req, res) => {
      const { id } = req.params
      const { auto_create_activity, lat, lon, name, radius } = req.body
      const user = req.user!

      // lat and lon must be updated together
      if ((lat !== undefined) !== (lon !== undefined)) {
        return res.status(400).json({ error: 'lat and lon must be updated together', success: false })
      }

      const location = await updateNamedLocation(user, id, {
        auto_create_activity,
        lat,
        lon,
        name,
        radius,
      })
      if (!location) {
        return res.status(404).json({ error: 'Named location not found', success: false })
      }
      onNamedLocationsChanged?.(user)
      res.json({ data: location, success: true })
    },
  )

  router.delete<{ id: string }, { success: boolean; error?: string }>(
    '/named/:id',
    authMiddleware,
    async (req, res) => {
      const { id } = req.params
      const user = req.user!
      const deleted = await deleteNamedLocation(user, id)
      if (!deleted) {
        return res.status(404).json({ error: 'Named location not found', success: false })
      }
      onNamedLocationsChanged?.(user)
      res.json({ success: true })
    },
  )

  router.get<Record<string, never>, DetectedLocationsResponse, unknown, DetectedLocationsQuery>(
    '/detected',
    authMiddleware,
    validateQuery(detectedLocationsQuerySchema),
    async (req, res) => {
      const { start, end, min_duration } = req.query
      const user = req.user!

      const detected = await getDetectedLocations(user, {
        end: new Date(end),
        minDurationMinutes: min_duration ? parseInt(min_duration, 10) : undefined,
        start: new Date(start),
      })
      const serialized = detected.map((d) => ({
        first_visit: d.firstVisit,
        last_visit: d.lastVisit,
        lat: d.lat,
        lon: d.lon,
        suggested_radius: d.suggestedRadius,
        total_minutes: d.totalMinutes,
        visit_count: d.visitCount,
      }))
      res.json({ data: serialized, success: true })
    },
  )

  router.get<Record<string, never>, DetectedLocationsResponse>(
    '/detected/stored',
    authMiddleware,
    async (req, res) => {
      const user = req.user!
      const detected = await getStoredDetectedLocations(user)
      const serialized = detected.map((d) => ({
        ...d,
        first_visit: d.first_visit.toISOString(),
        last_visit: d.last_visit.toISOString(),
      }))
      res.json({ data: serialized, success: true })
    },
  )

  router.post<Record<string, never>, AddNamedLocationResponse, PromoteDetectedLocationBody>(
    '/detected/promote',
    authMiddleware,
    validateBody(promoteDetectedLocationBodySchema),
    async (req, res) => {
      const { lat, lon, name, radius } = req.body
      const user = req.user!

      const location = await insertNamedLocation(user, { lat, lon, name, radius })
      onNamedLocationsChanged?.(user)
      res.json({ data: location, success: true })
    },
  )

  return router
}
