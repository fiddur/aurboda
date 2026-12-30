import type { StaleAlertSourceId } from '@aurboda/api-spec'

import { query } from './connection.ts'

export interface RecentSourceActivity {
  location_sources: string[]
  productivity: { source: string; is_mobile: boolean }[]
  health_connect: boolean
  media_plays: boolean
  /** A scrobble pushed to one of the receivers (not pulled from Last.fm) arrived in the last 7 days. */
  scrobbles_received: boolean
}

export const getRecentSourceActivity = async (
  user: string,
  { since7d, since30d }: { since7d: Date; since30d: Date },
): Promise<RecentSourceActivity> => {
  const result = await query<RecentSourceActivity>(
    user,
    `SELECT
       ARRAY(
         SELECT DISTINCT source FROM locations WHERE time >= $1 AND deleted_at IS NULL ORDER BY source
       ) AS location_sources,
       COALESCE(
         (SELECT json_agg(p ORDER BY p.source, p.is_mobile)
            FROM (SELECT DISTINCT source, COALESCE(is_mobile, false) AS is_mobile
                    FROM productivity
                   WHERE start_time >= $1 AND deleted_at IS NULL) p),
         '[]'::json
       ) AS productivity,
       EXISTS (
         SELECT 1 FROM raw_records WHERE source = 'health_connect' AND recorded_at >= $2
       ) AS health_connect,
       EXISTS (
         SELECT 1 FROM raw_records WHERE source = 'mpris' AND record_type = 'media_play' AND recorded_at >= $1
       ) AS media_plays,
       EXISTS (
         SELECT 1 FROM raw_records
          WHERE source = 'lastfm' AND record_type = 'scrobble' AND data ? 'received_via' AND received_at >= $1
       ) AS scrobbles_received`,
    [since7d, since30d],
  )
  const row = result.rows[0]
  return {
    health_connect: row?.health_connect ?? false,
    location_sources: row?.location_sources ?? [],
    media_plays: row?.media_plays ?? false,
    productivity: row?.productivity ?? [],
    scrobbles_received: row?.scrobbles_received ?? false,
  }
}

/**
 * When each source last delivered something within `[since, now]`, one scalar subquery per source so each stays
 * index-backed or bounded in time. For a source kept as raw records that is the time of its newest record or, when
 * later, when a record first arrived: old data that arrives late is still a delivery, the same data read again is
 * not. Calendars use `received_at`, the last fetch that returned events, since an event's `recorded_at` is its start
 * and can lie in the future. The others go by the time of their data. A source with nothing in the range is left out.
 */
export const getLastSourceData = async (
  user: string,
  { since, now }: { since: Date; now: Date },
): Promise<Partial<Record<StaleAlertSourceId, Date>>> => {
  const raw = (source: string) =>
    `GREATEST(
       (SELECT max(recorded_at) FROM raw_records WHERE source = '${source}' AND recorded_at BETWEEN $1 AND $2),
       (SELECT max(first_received_at) FROM raw_records
         WHERE source = '${source}' AND first_received_at BETWEEN $1 AND $2))`
  const dailyTotal = (source: string) =>
    `(SELECT max(time) FROM daily_total_days WHERE source = '${source}' AND time BETWEEN $1 AND $2)`
  const timeSeries = (source: string) =>
    `(SELECT max(time) FROM time_series
       WHERE source = '${source}' AND time BETWEEN $1 AND $2 AND deleted_at IS NULL)`
  const location = (source: string) =>
    `(SELECT max(time) FROM locations
       WHERE source = '${source}' AND time BETWEEN $1 AND $2 AND deleted_at IS NULL)`
  const productivity = (source: string, mobile: string) =>
    `(SELECT max(start_time) FROM productivity
       WHERE source = '${source}' AND start_time BETWEEN $1 AND $2 AND deleted_at IS NULL AND ${mobile})`
  const columns: Record<StaleAlertSourceId, string> = {
    activitywatch_android: productivity('activitywatch', 'COALESCE(is_mobile, false)'),
    activitywatch_desktop: productivity('activitywatch', 'NOT COALESCE(is_mobile, false)'),
    android_app: `GREATEST(${raw('health_connect')}, ${dailyTotal('health_connect_aggregate')})`,
    calendars: `(SELECT max(received_at) FROM raw_records WHERE source = 'calendar' AND received_at >= $1)`,
    // Their files arrive as source aurboda and rides are irregular, so Dropbox and Wahoo never go stale.
    dropbox: 'NULL::timestamptz',
    garmin: raw('garmin'),
    gravl: raw('gravl'),
    health_bridge: `GREATEST(${raw('apple_health')}, ${dailyTotal('apple_health_aggregate')})`,
    home_assistant: location('home_assistant'),
    lastfm: raw('lastfm'),
    // Its events arrive as source calendar, so it never goes stale by itself.
    nextcloud: 'NULL::timestamptz',
    oura: raw('oura'),
    owntracks: location('owntracks'),
    rescuetime: productivity('rescuetime', 'true'),
    strava: raw('strava'),
    withings: timeSeries('withings'),
    wahoo: 'NULL::timestamptz',
  }
  const result = await query<Record<string, Date | null>>(
    user,
    `SELECT ${Object.entries(columns)
      .map(([source, expression]) => `${expression} AS ${source}`)
      .join(',\n       ')}`,
    [since, now],
  )
  const row = result.rows[0] ?? {}
  return Object.fromEntries(
    Object.entries(row)
      .filter((entry): entry is [string, Date] => entry[1] !== null && entry[1] !== undefined)
      .map(([source, value]) => [source, new Date(value)]),
  ) as Partial<Record<StaleAlertSourceId, Date>>
}

export interface HealthConnectStream {
  app: string
  record_type: string
  /** The UTC days with a record in the range, ascending `YYYY-MM-DD`. */
  days: string[]
  /** The newest UTC day on which one of its records first arrived; null for rows from before `first_received_at` was kept. */
  last_received_day: string | null
}

export interface HealthConnectStreams {
  streams: HealthConnectStream[]
  /** The UTC days on which any Health Connect record first arrived, ascending. */
  arrival_days: string[]
}

/** What each app wrote to Health Connect within `[since, now]`, per record type. Reads the JSON of every raw row in it. */
export const getHealthConnectStreams = async (
  user: string,
  { since, now }: { since: Date; now: Date },
): Promise<HealthConnectStreams> => {
  const utcDay = (column: string) => `to_char(${column} AT TIME ZONE 'UTC', 'YYYY-MM-DD')`
  const [streams, arrivals] = await Promise.all([
    query<HealthConnectStream>(
      user,
      `SELECT app, record_type, array_agg(day ORDER BY day) AS days,
              ${utcDay('max(received)')} AS last_received_day
         FROM (SELECT data->'metadata'->>'dataOrigin' AS app, record_type,
                      ${utcDay('recorded_at')} AS day, max(first_received_at) AS received
                 FROM raw_records
                WHERE source = 'health_connect' AND recorded_at BETWEEN $1 AND $2
                GROUP BY 1, 2, 3) per_day
        WHERE app <> ''
        GROUP BY app, record_type
        ORDER BY app, record_type`,
      [since, now],
    ),
    query<{ day: string }>(
      user,
      `SELECT DISTINCT ${utcDay('first_received_at')} AS day
         FROM raw_records
        WHERE source = 'health_connect' AND first_received_at BETWEEN $1 AND $2
        ORDER BY day`,
      [since, now],
    ),
  ])
  return { arrival_days: arrivals.rows.map(({ day }) => day), streams: streams.rows }
}
