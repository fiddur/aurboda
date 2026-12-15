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

export interface DailyTotalWriteOptions {
  /** For a date written before the index existed: the instant an earlier version stored it at. */
  legacyTime?: Date
  /**
   * For a source that stores nothing but daily totals: when the date is first indexed, its unindexed rows within
   * half a day of `time` are the same date stored before the index existed, perhaps in another zone. After a
   * zone jump of more than 12 h east between consecutive dates, that can take the neighbouring date's pre-index
   * row: nothing tells the two apart by time, and that date's next send writes it again.
   */
  sweepUnindexed?: boolean
  /** For a date already indexed: write at the indexed instant rather than move the row to `time`. */
  keepIndexedTime?: boolean
}

const SWEEP_MS = 12 * 3_600_000

/**
 * Stores a provider's total of `metric` for `date` at `time`, removing the row an earlier write of the same date
 * left at another instant, or, for a date first indexed now, the row at `legacyTime` or the swept ones. An old row
 * is deleted rather than soft-deleted, since daily-total sources are read whatever their `deleted_at`; its
 * tombstone moves to the new row, so a total the user deleted stays deleted.
 *
 * The index row is claimed before it is read: `FOR UPDATE` locks nothing while the date has no row, so two first
 * writes of one date would each insert a total.
 */
export const writeDailyTotalIn = async (
  client: Queryable,
  totalIn: DailyTotal,
  options: DailyTotalWriteOptions = {},
): Promise<void> => {
  const indexed = await claimIndexRow(client, totalIn)
  const firstWrite = indexed === undefined
  const total = !firstWrite && options.keepIndexedTime ? { ...totalIn, time: indexed } : totalIn
  const removed = [
    ...(await removeRowAt(client, total, firstWrite ? options.legacyTime : indexed)),
    ...(firstWrite && options.sweepUnindexed ? await sweepUnindexed(client, total) : []),
  ]
  const deletedAt = removed.length > 0 && removed.every((r) => r.deleted_at) ? removed[0]!.deleted_at : null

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
    [total.time, total.metric, total.value, total.unit, total.source, deletedAt],
  )
  if (!firstWrite) {
    await query(
      client,
      `UPDATE daily_total_days SET time = $4 WHERE source = $1 AND metric = $2 AND date = $3`,
      [total.source, total.metric, total.date, total.time],
    )
  }
}

/** The instant the date is indexed at, locked; undefined when this write is the date's first and now holds it. */
const claimIndexRow = async (client: Queryable, total: DailyTotal): Promise<Date | undefined> => {
  const claimed = await query(
    client,
    `INSERT INTO daily_total_days (source, metric, date, time) VALUES ($1, $2, $3, $4)
     ON CONFLICT (source, metric, date) DO NOTHING RETURNING time`,
    [total.source, total.metric, total.date, total.time],
  )
  if ((claimed.rowCount ?? 0) > 0) return undefined
  const indexed = await query<{ time: Date }>(
    client,
    `SELECT time FROM daily_total_days WHERE source = $1 AND metric = $2 AND date = $3 FOR UPDATE`,
    [total.source, total.metric, total.date],
  )
  return indexed.rows[0]?.time
}

type RemovedRow = { deleted_at: Date | null }

const removeRowAt = async (
  client: Queryable,
  total: DailyTotal,
  at: Date | undefined,
): Promise<RemovedRow[]> =>
  at && at.getTime() !== total.time.getTime()
    ? (
        await query<RemovedRow>(
          client,
          `DELETE FROM time_series WHERE time = $1 AND metric = $2 AND source = $3 RETURNING deleted_at`,
          [at, total.metric, total.source],
        )
      ).rows
    : []

const sweepUnindexed = async (client: Queryable, total: DailyTotal): Promise<RemovedRow[]> =>
  (
    await query<RemovedRow>(
      client,
      `DELETE FROM time_series ts
        WHERE ts.metric = $1 AND ts.source = $2 AND ts.time > $3 AND ts.time < $4 AND ts.time <> $5
          AND NOT EXISTS (SELECT 1 FROM daily_total_days d
                           WHERE d.source = ts.source AND d.metric = ts.metric AND d.time = ts.time)
        RETURNING ts.deleted_at`,
      [
        total.metric,
        total.source,
        new Date(total.time.getTime() - SWEEP_MS),
        new Date(total.time.getTime() + SWEEP_MS),
        total.time,
      ],
    )
  ).rows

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
  options: DailyTotalWriteOptions = {},
): Promise<void> => {
  if (totals.length === 0) return
  await withUserTransaction(user, async (tx) => {
    for (const total of totals) await writeDailyTotalIn(tx, total, options)
  })
}
