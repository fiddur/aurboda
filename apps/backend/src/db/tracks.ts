import type { GarminActivityDetailResponse } from '../integrations/garmin/client.ts'
import type { Queryable } from './pool.ts'

import { UUID_RE } from '../utils.ts'
import { query, withUserTransaction } from './connection.ts'
import { getLocationsBySource } from './locations.ts'

export interface ActivityTrackInput {
  activity_id: string
  source: string
  ewkt: string
  full_resolution: boolean
}

export interface ActivityTrackPoint {
  lat: number
  lon: number
  alt: number
  t: number
}

export interface ActivityTrackRecord {
  activity_id: string
  /** The activity's start_time: the origin of each point's `t`. */
  start_time: Date
  source: string
  length_m: number
  point_count: number
  full_resolution: boolean
  points: ActivityTrackPoint[]
}

const writeActivityTrack = async (db: Queryable | string, input: ActivityTrackInput): Promise<void> => {
  await query(
    db,
    `INSERT INTO activity_tracks (activity_id, source, geom, simplified, length_m, point_count, full_resolution)
     SELECT $1, $2, g, ST_SimplifyPreserveTopology(ST_Force2D(g), 0.00008),
            ST_Length(ST_Force2D(g)::geography), ST_NPoints(g), $4
     FROM (SELECT ST_GeomFromEWKT($3) AS g) s
     ON CONFLICT (activity_id, source) DO UPDATE SET
       geom = EXCLUDED.geom,
       simplified = EXCLUDED.simplified,
       length_m = EXCLUDED.length_m,
       point_count = EXCLUDED.point_count,
       full_resolution = EXCLUDED.full_resolution,
       route_matched_at = NULL,
       segments_suggested_at = NULL,
       updated_at = NOW()`,
    [input.activity_id, input.source, input.ewkt, input.full_resolution],
  )
}

/** Derived columns are computed in SQL so the stored geometry is the single source for them. */
export const upsertActivityTrack = (user: string, input: ActivityTrackInput): Promise<void> =>
  writeActivityTrack(user, input)

export interface TrackFix {
  time: Date
  lat: number
  lon: number
  altitude: number | null
}

/**
 * Writes the activity's full-resolution track of `source` from that source's live locations in [start, end], as
 * `build` turns them into EWKT (null: nothing to write). Rebuilds run one at a time per user, so of two rebuilds of
 * one track from locations stored together, the later one reads them all. Answers whether a track was written.
 */
export const rebuildActivityTrackFromLocations = (
  user: string,
  track: { activity_id: string; source: string; start: Date; end: Date },
  build: (fixes: TrackFix[]) => string | null,
): Promise<boolean> =>
  withUserTransaction(user, async (tx) => {
    await query(tx, `SELECT pg_advisory_xact_lock(hashtext('activity_track_rebuild'))`)
    const ewkt = build(await getLocationsBySource(tx, track.source, track.start, track.end))
    if (!ewkt) return false
    await writeActivityTrack(tx, {
      activity_id: track.activity_id,
      ewkt,
      full_resolution: true,
      source: track.source,
    })
    return true
  })

/** An activity starting longer than this before the range is not looked for, so the scan on start_time stays short. */
const LONGEST_ACTIVITY = '2 days'

/**
 * The live activities of `source`, of one of `types`, overlapping [start, end], whose own track of `source` has
 * fewer points than the source has live locations in their span (at least two), leaving out those with a
 * full-resolution track of another source. By start, at most `limit`.
 */
export const findActivitiesMissingTrackPoints = async (
  user: string,
  source: string,
  range: { start: Date; end: Date },
  options: { types: readonly string[]; limit: number },
): Promise<{ id: string; start_time: Date; end_time: Date }[]> => {
  const result = await query<{ id: string; start_time: Date; end_time: Date }>(
    user,
    `SELECT a.id, a.start_time, a.end_time
       FROM activities a
       LEFT JOIN activity_tracks own ON own.activity_id = a.id AND own.source = a.source
      CROSS JOIN LATERAL (
        SELECT count(*) AS n FROM locations l
         WHERE l.source = a.source AND l.time >= a.start_time AND l.time <= a.end_time AND l.deleted_at IS NULL
      ) fixes
      WHERE a.source = $1 AND a.deleted_at IS NULL AND a.end_time IS NOT NULL
        AND a.start_time <= $3 AND a.end_time >= $2
        AND a.start_time >= $2::timestamptz - interval '${LONGEST_ACTIVITY}'
        AND a.activity_type = ANY($4::text[])
        AND fixes.n >= 2 AND fixes.n > COALESCE(own.point_count, 0)
        AND NOT EXISTS (
          SELECT 1 FROM activity_tracks other
           WHERE other.activity_id = a.id AND other.source <> a.source AND other.full_resolution
        )
      ORDER BY a.start_time, a.id
      LIMIT $5`,
    [source, range.start, range.end, options.types, options.limit],
  )
  return result.rows.map((row) => ({
    end_time: new Date(row.end_time),
    id: row.id,
    start_time: new Date(row.start_time),
  }))
}

const uuidsOf = (activityIds: string | string[]): string[] =>
  (Array.isArray(activityIds) ? activityIds : [activityIds]).filter((id) => UUID_RE.test(id))

/**
 * The track of the first of `activityIds` that has one (non-uuids skipped), keeping the
 * `activity_id` of the row that owns it; when several sources have one, prefer full_resolution,
 * then the longest point_count. ST_AsGeoJSON drops M, so points are dumped.
 */
export const getActivityTrack = async (
  user: string,
  activityIds: string | string[],
): Promise<ActivityTrackRecord | null> => {
  const ids = uuidsOf(activityIds)
  if (ids.length === 0) return null
  const result = await query(
    user,
    `SELECT t.activity_id, a.start_time, t.source, t.length_m, t.point_count, t.full_resolution,
            (SELECT json_agg(json_build_array(ST_Y(d.geom), ST_X(d.geom), ST_Z(d.geom), ST_M(d.geom)) ORDER BY d.path)
               FROM ST_DumpPoints(t.geom) d) AS coords
     FROM activity_tracks t
     JOIN activities a ON a.id = t.activity_id AND a.deleted_at IS NULL
     WHERE t.activity_id = ANY($1::uuid[])
     ORDER BY array_position($1::uuid[], t.activity_id), t.full_resolution DESC, t.point_count DESC, t.source
     LIMIT 1`,
    [ids],
  )
  const row = result.rows[0]
  if (!row) return null
  const coords = (row.coords ?? []) as [number, number, number, number][]
  return {
    activity_id: row.activity_id as string,
    full_resolution: row.full_resolution as boolean,
    length_m: Number(row.length_m),
    point_count: Number(row.point_count),
    points: coords.map(([lat, lon, alt, t]) => ({ alt, lat, lon, t })),
    source: row.source as string,
    start_time: row.start_time as Date,
  }
}

/** Whether `getActivityTrack` would answer a track for these ids. */
export const activityHasTrack = async (user: string, activityIds: string | string[]): Promise<boolean> => {
  const ids = uuidsOf(activityIds)
  if (ids.length === 0) return false
  const result = await query(
    user,
    `SELECT 1 FROM activity_tracks t
     JOIN activities a ON a.id = t.activity_id AND a.deleted_at IS NULL
     WHERE t.activity_id = ANY($1::uuid[])
     LIMIT 1`,
    [ids],
  )
  return result.rows.length > 0
}

/** The first of `activityIds` that is a live row with a track, in `getActivityTrack`'s order. */
export const findTrackOwnerId = async (user: string, activityIds: string[]): Promise<string | null> => {
  const ids = uuidsOf(activityIds)
  if (ids.length === 0) return null
  const result = await query<{ activity_id: string }>(
    user,
    `SELECT t.activity_id FROM activity_tracks t
     JOIN activities a ON a.id = t.activity_id AND a.deleted_at IS NULL
     WHERE t.activity_id = ANY($1::uuid[])
     ORDER BY array_position($1::uuid[], t.activity_id)
     LIMIT 1`,
    [ids],
  )
  return result.rows[0]?.activity_id ?? null
}

export const hasActivityTrack = async (
  user: string,
  activityId: string,
  source: string,
): Promise<boolean> => {
  const result = await query(user, `SELECT 1 FROM activity_tracks WHERE activity_id = $1 AND source = $2`, [
    activityId,
    source,
  ])
  return result.rows.length > 0
}

export interface TrackBackfillPage {
  after?: Date
  limit: number
}

export interface GarminBackfillCandidate {
  activity_id: string
  start_time: Date
  end_time: Date | null
  detail: GarminActivityDetailResponse
}

/**
 * Garmin activities with a stored detail raw record and no Garmin track, oldest
 * first. A detail without coordinates (an indoor session) never yields a track
 * and would stay a candidate forever, so the JSONB filter keeps the backfill
 * from re-reading those details on every run.
 */
export const getGarminTrackBackfillCandidates = async (
  user: string,
  { after, limit }: TrackBackfillPage,
): Promise<GarminBackfillCandidate[]> => {
  const result = await query(
    user,
    `SELECT a.id, a.start_time, a.end_time, r.data
     FROM activities a
     JOIN raw_records r
       ON r.source = 'garmin'
      AND r.record_type = 'garmin_activity_detail'
      AND r.external_id = 'garmin-activity-detail-' || (a.data->>'garmin_activity_id')
     LEFT JOIN activity_tracks t ON t.activity_id = a.id AND t.source = 'garmin'
     WHERE a.source = 'garmin'
       AND a.deleted_at IS NULL
       AND a.data->>'garmin_activity_id' IS NOT NULL
       AND t.activity_id IS NULL
       AND (r.data->'metricDescriptors' @> '[{"key":"directLatitude"}]'::jsonb
            OR (jsonb_typeof(r.data->'geoPolylineDTO'->'polyline') = 'array'
                AND jsonb_array_length(r.data->'geoPolylineDTO'->'polyline') > 0))
       AND ($1::timestamptz IS NULL OR a.start_time > $1)
     ORDER BY a.start_time
     LIMIT $2`,
    [after ?? null, limit],
  )
  return result.rows.map((row) => ({
    activity_id: row.id as string,
    detail: row.data as GarminActivityDetailResponse,
    end_time: (row.end_time as Date | null) ?? null,
    start_time: row.start_time as Date,
  }))
}

export interface StravaBackfillCandidate {
  activity_id: string
  start_time: Date
  elapsed_seconds: number
  polyline: string
}

/** Strava activities whose stored detail carries a map polyline and that have no Strava track, oldest first. */
export const getStravaTrackBackfillCandidates = async (
  user: string,
  { after, limit }: TrackBackfillPage,
): Promise<StravaBackfillCandidate[]> => {
  const result = await query(
    user,
    `SELECT a.id, a.start_time,
            (r.data->>'elapsed_time')::int AS elapsed_seconds,
            COALESCE(NULLIF(r.data->'map'->>'polyline', ''), r.data->'map'->>'summary_polyline') AS polyline
     FROM activities a
     JOIN raw_records r
       ON r.source = 'strava'
      AND r.record_type = 'strava_activity'
      AND r.external_id = a.external_id
     LEFT JOIN activity_tracks t ON t.activity_id = a.id AND t.source = 'strava'
     WHERE a.source = 'strava'
       AND a.deleted_at IS NULL
       AND t.activity_id IS NULL
       AND COALESCE(NULLIF(r.data->'map'->>'polyline', ''), r.data->'map'->>'summary_polyline', '') <> ''
       AND r.data->>'elapsed_time' IS NOT NULL
       AND ($1::timestamptz IS NULL OR a.start_time > $1)
     ORDER BY a.start_time
     LIMIT $2`,
    [after ?? null, limit],
  )
  return result.rows.map((row) => ({
    activity_id: row.id as string,
    elapsed_seconds: Number(row.elapsed_seconds),
    polyline: row.polyline as string,
    start_time: row.start_time as Date,
  }))
}
