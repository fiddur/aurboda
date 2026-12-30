import { query, sourceFilterFor } from '../db/index.ts'

/**
 * When a metric's points in a period last changed: the newest `updated_at`, or for rows from before that
 * column existed their `time`. A daily aggregate such as steps keeps one row per day at local midnight and
 * rewrites it all day, so `time` alone would always read "00:00". Follows the metric's trusted sources.
 */
export const metricLastChange = async (
  user: string,
  metric: string,
  start: Date,
  end: Date,
): Promise<Date | null> => {
  const sourceFilter = await sourceFilterFor(user, metric)
  const params: unknown[] = [metric, start.toISOString(), end.toISOString()]
  let sourceClause = ''
  if (sourceFilter !== null) {
    params.push(sourceFilter)
    sourceClause = ` AND source = ANY($${params.length})`
  }
  const result = await query<{ latest: Date | null }>(
    user,
    `SELECT MAX(COALESCE(updated_at, time)) AS latest
       FROM time_series
      WHERE metric = $1
        AND time BETWEEN $2 AND $3
        AND deleted_at IS NULL${sourceClause}`,
    params,
  )
  return result.rows[0]?.latest ?? null
}
