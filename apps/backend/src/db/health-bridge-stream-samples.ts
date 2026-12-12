import { query } from './connection.ts'
import { dedupeLastWins } from './dedupe.ts'

/** Where a Health Bridge stream sample was written: its metric and time, by the app's id for it. */
export interface HealthBridgeStreamSample {
  external_id: string
  metric: string
  time: Date
}

export const upsertHealthBridgeStreamSamples = async (
  user: string,
  samples: HealthBridgeStreamSample[],
): Promise<void> => {
  if (samples.length === 0) return
  const rows = dedupeLastWins(samples, (s) => s.external_id)
  await query(
    user,
    `INSERT INTO health_bridge_stream_samples (external_id, metric, time)
     SELECT * FROM unnest($1::text[], $2::text[], $3::timestamptz[])
     ON CONFLICT (external_id) DO UPDATE SET metric = EXCLUDED.metric, time = EXCLUDED.time
       WHERE (health_bridge_stream_samples.metric, health_bridge_stream_samples.time)
             IS DISTINCT FROM (EXCLUDED.metric, EXCLUDED.time)`,
    [rows.map((s) => s.external_id), rows.map((s) => s.metric), rows.map((s) => s.time)],
  )
}

export const getHealthBridgeStreamSamples = async (
  user: string,
  externalIds: string[],
): Promise<HealthBridgeStreamSample[]> => {
  if (externalIds.length === 0) return []
  const result = await query<HealthBridgeStreamSample>(
    user,
    `SELECT external_id, metric, time FROM health_bridge_stream_samples
      WHERE external_id = ANY($1::text[])
      ORDER BY time, external_id`,
    [externalIds],
  )
  return result.rows
}

export const deleteHealthBridgeStreamSamples = async (
  user: string,
  externalIds: string[],
): Promise<number> => {
  if (externalIds.length === 0) return 0
  const result = await query(
    user,
    `DELETE FROM health_bridge_stream_samples WHERE external_id = ANY($1::text[])`,
    [externalIds],
  )
  return result.rowCount ?? 0
}

/** Deletes the rows of the samples written as the point of `metric` at `time`; answers how many. */
export const deleteHealthBridgeStreamSamplesAt = async (
  user: string,
  metric: string,
  time: Date,
): Promise<number> => {
  const result = await query(
    user,
    `DELETE FROM health_bridge_stream_samples WHERE metric = $1 AND time = $2`,
    [metric, time],
  )
  return result.rowCount ?? 0
}
