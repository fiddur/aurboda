import { query, withUserTransaction } from './connection.ts'

export const getDerivedMetricStamp = async (user: string, name: string): Promise<string | null> => {
  const result = await query<{ stamp: string }>(
    user,
    'SELECT stamp FROM derived_metric_state WHERE name = $1',
    [name],
  )
  return result.rows[0]?.stamp ?? null
}

export const setDerivedMetricStamp = async (user: string, name: string, stamp: string): Promise<void> => {
  await query(
    user,
    `INSERT INTO derived_metric_state (name, stamp, computed_at) VALUES ($1, $2, NOW())
     ON CONFLICT (name) DO UPDATE SET stamp = EXCLUDED.stamp, computed_at = NOW()`,
    [name, stamp],
  )
}

/**
 * Replaces the stamp with what `mutate` makes of the stored one (null when there is none), in one transaction. A
 * transaction-scoped advisory lock serialises the writers of a name, including the first, when no row exists yet to lock.
 */
export const mutateDerivedMetricStamp = (
  user: string,
  name: string,
  mutate: (current: string | null) => string,
): Promise<string> =>
  withUserTransaction(user, async (tx) => {
    await query(tx, `SELECT pg_advisory_xact_lock(hashtext('derived_metric_state'), hashtext($1))`, [name])
    const current = await query<{ stamp: string }>(
      tx,
      'SELECT stamp FROM derived_metric_state WHERE name = $1',
      [name],
    )
    const next = mutate(current.rows[0]?.stamp ?? null)
    await query(
      tx,
      `INSERT INTO derived_metric_state (name, stamp, computed_at) VALUES ($1, $2, NOW())
       ON CONFLICT (name) DO UPDATE SET stamp = EXCLUDED.stamp, computed_at = NOW()`,
      [name, next],
    )
    return next
  })
