import { z } from 'zod'

import {
  addressNullableSchema,
  addressSchema,
  baseResponseSchema,
  createDataArrayResponseSchema,
  createDataResponseSchema,
  detectedLocationIdSchema,
  durationMinutesSchema,
  geocodeStatusSchema,
  iso8601DateTimeSchema,
  latSchema,
  latWithValidationSchema,
  lonSchema,
  lonWithValidationSchema,
  placeSourceSchema,
  radiusSchema,
  timeRangeQuerySchema,
} from './common.ts'
import { ianaTimezoneSchema } from './timezone.ts'

const locationNameSchema = z.string().meta({ description: 'Location name', example: 'Home' })

export const namedLocationSchema = z
  .object({
    auto_create_activity: z.boolean().optional().meta({
      description: 'If true, visits here create a location_visit activity',
    }),
    id: z.string().uuid().meta({ description: 'Location ID' }),
    lat: latSchema,
    lon: lonSchema,
    name: locationNameSchema,
    radius: radiusSchema,
  })
  .meta({ id: 'NamedLocation' })

export type NamedLocation = z.infer<typeof namedLocationSchema>

export const detectedLocationSchema = z
  .object({
    address: addressNullableSchema.optional(),
    first_visit: z.string().meta({ description: 'First visit time' }),
    geocode_status: geocodeStatusSchema.optional(),
    id: z.string().uuid().optional().meta({ description: 'Location ID' }),
    last_visit: z.string().meta({ description: 'Last visit time' }),
    lat: z.number().meta({ description: 'Latitude' }),
    lon: z.number().meta({ description: 'Longitude' }),
    radius: radiusSchema.optional(),
    suggested_radius: z.number().int().optional().meta({ description: 'Suggested radius in meters' }),
    total_minutes: z.number().meta({ description: 'Total time spent at location' }),
    visit_count: z.number().int().meta({ description: 'Number of visits' }),
  })
  .meta({ id: 'DetectedLocation' })

export type DetectedLocation = z.infer<typeof detectedLocationSchema>

export const placeVisitSchema = z
  .object({
    address: addressSchema.optional(),
    detected_location_id: detectedLocationIdSchema.optional(),
    duration: durationMinutesSchema,
    end_time: iso8601DateTimeSchema,
    inferred_from: iso8601DateTimeSchema.optional().meta({
      description:
        'Set when no GPS fix in the range placed the visit: the time of the last fix before the range, which it was carried forward from (see last_known_hours)',
    }),
    lat: latSchema.optional(),
    lon: lonSchema.optional(),
    name: z.string().meta({ description: 'Place name' }),
    source: placeSourceSchema,
    start_time: iso8601DateTimeSchema,
  })
  .meta({ id: 'PlaceVisit' })

export type PlaceVisit = z.infer<typeof placeVisitSchema>

export const rawLocationPointSchema = z
  .object({
    lat: latSchema,
    lon: lonSchema,
    time: iso8601DateTimeSchema,
  })
  .meta({ id: 'RawLocationPoint', description: 'Raw GPS location point' })

export type RawLocationPoint = z.infer<typeof rawLocationPointSchema>

export const rawLocationsResponseSchema = createDataArrayResponseSchema(rawLocationPointSchema).meta({
  id: 'RawLocationsResponse',
})

export type RawLocationsResponse = z.infer<typeof rawLocationsResponseSchema>

export const ownTracksResponseSchema = z.array(z.unknown()).meta({
  description: 'The messages the OwnTracks app gets back: always none',
  example: [],
  id: 'OwnTracksResponse',
})

export type OwnTracksResponse = z.infer<typeof ownTracksResponseSchema>

export const locationsQuerySchema = timeRangeQuerySchema
  .extend({
    last_known_hours: z.coerce.number().min(0).max(24).optional().meta({
      description:
        'When the range starts before its first GPS fix (a phone at rest reports nothing), carry the last fix from up to this many hours earlier forward to the start of the range. Off by default.',
    }),
  })
  .meta({ id: 'LocationsQuery' })

export type LocationsQuery = z.infer<typeof locationsQuerySchema>

export const rawLocationsQuerySchema = timeRangeQuerySchema
  .extend({
    limit: z.coerce.number().int().min(1).optional().meta({
      description: 'Return at most this many points, earliest first. All points in the range by default.',
    }),
    source: z.string().max(50).optional().meta({
      description:
        'Only points from this source, e.g. `owntracks`, `home_assistant` or `garmin`. Every source by default.',
      example: 'owntracks',
    }),
  })
  .meta({ id: 'RawLocationsQuery' })

export type RawLocationsQuery = z.infer<typeof rawLocationsQuerySchema>

export const locationsResponseSchema = createDataArrayResponseSchema(placeVisitSchema).meta({
  id: 'LocationsResponse',
})

export type LocationsResponse = z.infer<typeof locationsResponseSchema>

export const namedLocationsResponseSchema = createDataArrayResponseSchema(namedLocationSchema).meta({
  id: 'NamedLocationsResponse',
})

export type NamedLocationsResponse = z.infer<typeof namedLocationsResponseSchema>

export const detectedLocationsResponseSchema = createDataArrayResponseSchema(detectedLocationSchema).meta({
  id: 'DetectedLocationsResponse',
})

export type DetectedLocationsResponse = z.infer<typeof detectedLocationsResponseSchema>

/** min_duration stays a string for Express ParsedQs compatibility. */
export const detectedLocationsQuerySchema = timeRangeQuerySchema
  .extend({
    min_duration: z.string().regex(/^\d+$/, 'Must be a positive integer').optional().meta({
      description: 'Minimum stay duration in minutes',
      example: '60',
    }),
  })
  .meta({ id: 'DetectedLocationsQuery' })

export type DetectedLocationsQuery = z.infer<typeof detectedLocationsQuerySchema>

export const detectedLocationViews = ['detect', 'stored'] as const

export const getDetectedLocationsToolSchema = z
  .object({
    end: timeRangeQuerySchema.shape.end.optional().meta({
      description: 'Only for detect, which needs it: end date/time',
    }),
    min_duration: z.number().optional().meta({
      description: 'Only for detect: minimum stay duration in minutes. Defaults to 60.',
    }),
    start: timeRangeQuerySchema.shape.start.optional().meta({
      description: 'Only for detect, which needs it: start date/time',
    }),
    view: z.enum(detectedLocationViews).optional().meta({
      description: 'detect (default): find them in a time range; stored: those found before, with addresses',
    }),
  })
  .meta({ description: 'Input for reading detected locations over MCP', id: 'GetDetectedLocationsToolInput' })

export const addNamedLocationBodySchema = z
  .object({
    auto_create_activity: z.boolean().optional().meta({
      description: 'If true, visits create a location_visit activity (defaults to false)',
    }),
    lat: latWithValidationSchema,
    lon: lonWithValidationSchema,
    name: z.string().min(1).meta({ description: 'Location name', example: 'Office' }),
    radius: z.number().int().positive().optional().meta({
      description: 'Radius in meters (defaults to 200)',
    }),
  })
  .meta({ id: 'AddNamedLocationBody' })

export type AddNamedLocationBody = z.infer<typeof addNamedLocationBodySchema>

export const addNamedLocationResponseSchema = createDataResponseSchema(namedLocationSchema).meta({
  id: 'AddNamedLocationResponse',
})

export type AddNamedLocationResponse = z.infer<typeof addNamedLocationResponseSchema>

export const updateNamedLocationBodySchema = z
  .object({
    auto_create_activity: z.boolean().optional().meta({
      description: 'Toggle auto-creation of location_visit activities on visits here',
    }),
    lat: latWithValidationSchema.optional().meta({ description: 'New latitude' }),
    lon: lonWithValidationSchema.optional().meta({ description: 'New longitude' }),
    name: z.string().min(1).optional().meta({ description: 'New location name' }),
    radius: z.number().int().positive().optional().meta({ description: 'New radius in meters' }),
  })
  .meta({ id: 'UpdateNamedLocationBody' })

export type UpdateNamedLocationBody = z.infer<typeof updateNamedLocationBodySchema>

export const overnightStaySchema = z
  .object({
    arrival: iso8601DateTimeSchema.meta({
      description: 'Arrival time of the visit covering this night',
    }),
    departure: iso8601DateTimeSchema.meta({
      description: 'Departure time of the visit covering this night',
    }),
    duration_hours: z.number().meta({
      description: 'Total duration of the underlying visit, in hours',
    }),
    overnight_date: z
      .string()
      .regex(/^\d{4}-\d{2}-\d{2}$/)
      .meta({
        description: 'Date the overnight stay belongs to (the evening day, YYYY-MM-DD in tz)',
      }),
  })
  .meta({ id: 'OvernightStay' })

export type OvernightStay = z.infer<typeof overnightStaySchema>

export const overnightStaysQuerySchema = timeRangeQuerySchema
  .extend({
    arrival_before: z
      .string()
      .regex(/^([01]?\d|2[0-3]):[0-5]\d$/, 'Must be HH:MM')
      .optional()
      .meta({
        description:
          'Latest arrival time on the morning side (default 10:00). Visit must include this time on day N+1.',
        example: '10:00',
      }),
    departure_after: z
      .string()
      .regex(/^([01]?\d|2[0-3]):[0-5]\d$/, 'Must be HH:MM')
      .optional()
      .meta({
        description:
          'Earliest presence time on the evening side (default 17:00). Visit must include this time on day N.',
        example: '17:00',
      }),
    location_name: z.string().min(1).meta({
      description: 'Name of a named location to detect overnight stays at',
      example: 'Home',
    }),
    tz: ianaTimezoneSchema,
  })
  .meta({ id: 'OvernightStaysQuery' })

export type OvernightStaysQuery = z.infer<typeof overnightStaysQuerySchema>

export const overnightStaysResponseSchema = baseResponseSchema
  .extend({
    data: z.array(overnightStaySchema).optional(),
    total_nights: z.number().int().optional().meta({
      description: 'Total number of overnight stays detected',
    }),
  })
  .meta({ id: 'OvernightStaysResponse' })

export type OvernightStaysResponse = z.infer<typeof overnightStaysResponseSchema>

export const locationSummaryGroupBySchema = z.enum(['day', 'week', 'month', 'year']).meta({
  description: 'Group breakdown by period',
  id: 'LocationSummaryGroupBy',
})

export type LocationSummaryGroupBy = z.infer<typeof locationSummaryGroupBySchema>

export const locationSummaryBucketSchema = z
  .object({
    hours: z.number().meta({ description: 'Total hours spent at the location in this period' }),
    nights: z.number().int().meta({ description: 'Overnight stays in this period' }),
    period: z.string().meta({
      description: 'Period label (YYYY-MM-DD for day, YYYY-Www for week, YYYY-MM for month, YYYY for year)',
    }),
    visits: z.number().int().meta({ description: 'Number of visits in this period' }),
  })
  .meta({ id: 'LocationSummaryBucket' })

export type LocationSummaryBucket = z.infer<typeof locationSummaryBucketSchema>

export const locationSummarySchema = z
  .object({
    breakdown: z.array(locationSummaryBucketSchema).optional().meta({
      description: 'Per-period breakdown when group_by is provided',
    }),
    total_hours: z.number().meta({ description: 'Total hours across all visits' }),
    total_nights: z.number().int().meta({ description: 'Total overnight stays' }),
    total_visits: z.number().int().meta({ description: 'Total number of visits' }),
  })
  .meta({ id: 'LocationSummary' })

export type LocationSummary = z.infer<typeof locationSummarySchema>

export const locationSummaryQuerySchema = timeRangeQuerySchema
  .extend({
    group_by: locationSummaryGroupBySchema.optional(),
    location_name: z.string().min(1).meta({
      description: 'Name of a named location to summarize',
      example: 'Home',
    }),
    tz: ianaTimezoneSchema,
  })
  .meta({ id: 'LocationSummaryQuery' })

export type LocationSummaryQuery = z.infer<typeof locationSummaryQuerySchema>

export const locationSummaryResponseSchema = createDataResponseSchema(locationSummarySchema).meta({
  id: 'LocationSummaryResponse',
})

export type LocationSummaryResponse = z.infer<typeof locationSummaryResponseSchema>

export const promoteDetectedLocationBodySchema = z
  .object({
    lat: latWithValidationSchema.meta({ description: 'Latitude from detected location' }),
    lon: lonWithValidationSchema.meta({ description: 'Longitude from detected location' }),
    name: z.string().min(1).meta({ description: 'Name for the location' }),
    radius: z.number().int().positive().optional().meta({
      description: 'Radius in meters (uses suggested radius if not provided)',
    }),
  })
  .meta({ id: 'PromoteDetectedLocationBody' })

export type PromoteDetectedLocationBody = z.infer<typeof promoteDetectedLocationBodySchema>

export const placesSummaryQuerySchema = timeRangeQuerySchema
  .extend({
    home_location: z.string().min(1).optional().meta({
      description: 'Name of the place that counts as home, matched case-insensitively (default "Home")',
      example: 'Home',
    }),
    tz: ianaTimezoneSchema,
  })
  .meta({ id: 'PlacesSummaryQuery' })

export type PlacesSummaryQuery = z.infer<typeof placesSummaryQuerySchema>

export const placesSummaryViews = ['summary', 'overnight_stays'] as const

export const getPlacesSummaryToolSchema = timeRangeQuerySchema
  .extend({
    arrival_before: overnightStaysQuerySchema.shape.arrival_before.meta({
      description:
        'Only for overnight_stays: latest arrival time on the morning side (default 10:00). The visit must include this time on day N+1.',
      example: '10:00',
    }),
    departure_after: overnightStaysQuerySchema.shape.departure_after.meta({
      description:
        'Only for overnight_stays: earliest presence time on the evening side (default 17:00). The visit must include this time on day N.',
      example: '17:00',
    }),
    group_by: locationSummaryGroupBySchema.optional().meta({
      description: 'Only for the summary of one place: a breakdown per day, week, month or year',
    }),
    home_location: placesSummaryQuerySchema.shape.home_location.meta({
      description:
        'Only without location_name: the name of the place that counts as home, matched case-insensitively (default "Home")',
      example: 'Home',
    }),
    location_name: locationSummaryQuerySchema.shape.location_name.optional().meta({
      description: 'Only this named location; all places when left out',
      example: 'Home',
    }),
    tz: ianaTimezoneSchema,
    view: z.enum(placesSummaryViews).optional().meta({
      description: 'summary (default); overnight_stays: each night at the place, which needs location_name',
    }),
  })
  .meta({ description: 'Input for summarizing places over MCP', id: 'GetPlacesSummaryToolInput' })

export const placesSummaryPlaceSchema = z
  .object({
    hours: z.number().meta({ description: 'Hours spent there in the window, one decimal' }),
    name: z.string().meta({ description: 'Named place' }),
    nights: z.number().int().meta({ description: 'Nights attributed to this place' }),
    visits: z.number().int().meta({
      description: 'Visits in the window, consecutive fragments of one stay counted as one visit',
    }),
  })
  .meta({ id: 'PlacesSummaryPlace' })

export type PlacesSummaryPlace = z.infer<typeof placesSummaryPlaceSchema>

export const placesSummaryNightsSchema = z
  .object({
    name: z.string().meta({ description: 'Named place' }),
    nights: z.number().int().meta({ description: 'Nights attributed to this place' }),
  })
  .meta({ id: 'PlacesSummaryNights' })

export type PlacesSummaryNights = z.infer<typeof placesSummaryNightsSchema>

export const placesSummarySchema = z
  .object({
    distinct_places: z.number().int().meta({ description: 'Distinct named places visited' }),
    nights_away: z.number().int().meta({
      description: 'Nights attributed to a place other than home, named or not',
    }),
    nights_by_place: z.array(placesSummaryNightsSchema).meta({
      description: 'Every named place with at least one night, most nights first',
    }),
    nights_elsewhere: z.number().int().meta({
      description: 'Nights attributed to a place that is not a named location',
    }),
    nights_home: z.number().int().meta({ description: 'Nights attributed to the home place' }),
    nights_no_data: z.number().int().meta({
      description: 'Nights without location data to attribute them to a place',
    }),
    places: z.array(placesSummaryPlaceSchema).meta({
      description: 'The five named places with the most nights, then the most hours',
    }),
    visits: z.number().int().meta({ description: 'Visits to named places' }),
  })
  .meta({
    description:
      'Where the nights of a window were spent and the named places visited. Each night (by its evening date in tz) goes to the place the user was at 03:00 the next morning: the place covering that moment, else the place of the last visit when the next visit is to the same place within 36 hours, else the place of the last visit when it ended at most 18 hours before; otherwise the night has no data. OwnTracks regions with the name of a named location count as that named location, and consecutive fragments of a stay at one place count as one visit',
    id: 'PlacesSummary',
  })

export type PlacesSummary = z.infer<typeof placesSummarySchema>

export const placesSummaryResponseSchema = createDataResponseSchema(placesSummarySchema).meta({
  id: 'PlacesSummaryResponse',
})

export type PlacesSummaryResponse = z.infer<typeof placesSummaryResponseSchema>
