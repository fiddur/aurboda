import type { DataSource } from '@aurboda/api-spec'

import type { Queryable } from './pool.ts'

import { query, withUserTransaction } from './connection.ts'

/** A provider's total of `metric` for one calendar day, stored at `time`: the day's start. */
export interface DailyTotal {
  source: DataSource
  metric: string
  /** YYYY-MM-DD */
  date: string
  time: Date
  value: number
  unit: string
}

/**
 * Stores a provider's total of `metric` for `date` at `time`, removing the row an earlier write of the same date
 * left at another instant, or, for a date written before the index existed, the row at `legacyTime`. The old row
 * is deleted rather than soft-deleted, since daily-total sources are read whatever their `deleted_at`; its
 * tombstone moves to the new row, so a total the user deleted stays deleted.
 */
export const writeDailyTotalIn = async (
  client: Queryable,
  total: DailyTotal,
  legacyTime?: Date,
): Promise<void> => {
  const indexed = await query<{ time: Date }>(
    client,
    `SELECT time FROM daily_total_days WHERE source = $1 AND metric = $2 AND date = $3 FOR UPDATE`,
    [total.source, total.metric, total.date],
  )
  const previous = indexed.rows[0]?.time ?? legacyTime
  const moved =
    previous && previous.getTime() !== total.time.getTime()
      ? await query<{ deleted_at: Date | null }>(
          client,
          `DELETE FROM time_series WHERE time = $1 AND metric = $2 AND source = $3 RETURNING deleted_at`,
          [previous, total.metric, total.source],
        )
      : undefined

  await query(
    client,
    `INSERT INTO time_series (time, metric, value, unit, source, deleted_at)
     VALUES ($1, $2, $3, $4, $5, $6)
     ON CONFLICT (time, metric, source) DO UPDATE SET
       value = EXCLUDED.value,
       updated_at = CASE
         WHEN time_series.value IS DISTINCT FROM EXCLUDED.value THEN NOW()
         ELSE time_series.updated_at
       END`,
    [total.time, total.metric, total.value, total.unit, total.source, moved?.rows[0]?.deleted_at ?? null],
  )
  await query(
    client,
    `INSERT INTO daily_total_days (source, metric, date, time) VALUES ($1, $2, $3, $4)
     ON CONFLICT (source, metric, date) DO UPDATE SET time = EXCLUDED.time`,
    [total.source, total.metric, total.date, total.time],
  )
}

/** Whether `source` has a total of `metric` for `date`: indexed, or, written before the index, a row at `time`. */
export const hasDailyTotalIn = async (
  client: Queryable,
  total: Pick<DailyTotal, 'source' | 'metric' | 'date' | 'time'>,
): Promise<boolean> => {
  const found = await query<{ found: boolean }>(
    client,
    `SELECT EXISTS (SELECT 1 FROM daily_total_days WHERE source = $1 AND metric = $2 AND date = $3)
         OR EXISTS (SELECT 1 FROM time_series WHERE source = $1 AND metric = $2 AND time = $4) AS found`,
    [total.source, total.metric, total.date, total.time],
  )
  return found.rows[0]?.found === true
}

/** `writeDailyTotalIn` for each of `totals`, in one transaction. */
export const writeDailyTotals = async (
  user: string,
  totals: DailyTotal[],
  legacyTime?: Date,
): Promise<void> => {
  if (totals.length === 0) return
  await withUserTransaction(user, async (tx) => {
    for (const total of totals) await writeDailyTotalIn(tx, total, legacyTime)
  })
}
