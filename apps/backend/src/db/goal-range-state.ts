import type { GoalRangeStateRecord } from './types.ts'

import { query, withUserTransaction } from './connection.ts'

export const listGoalRangeStates = async (user: string): Promise<GoalRangeStateRecord[]> => {
  const result = await query<GoalRangeStateRecord>(
    user,
    'SELECT goal_id, max_value AS max, over_max AS over FROM goal_range_state ORDER BY goal_id',
  )
  return result.rows
}

export const saveGoalRangeStates = async (
  user: string,
  save: GoalRangeStateRecord[],
  drop: string[],
): Promise<void> => {
  if (save.length === 0 && drop.length === 0) return
  await withUserTransaction(user, async (tx) => {
    if (save.length > 0) {
      await query(
        tx,
        `INSERT INTO goal_range_state (goal_id, max_value, over_max)
         SELECT * FROM unnest($1::uuid[], $2::float8[], $3::bool[])
         ON CONFLICT (goal_id) DO UPDATE
           SET max_value = EXCLUDED.max_value, over_max = EXCLUDED.over_max, updated_at = NOW()`,
        [save.map((row) => row.goal_id), save.map((row) => row.max), save.map((row) => row.over)],
      )
    }
    if (drop.length > 0) {
      await query(tx, 'DELETE FROM goal_range_state WHERE goal_id = ANY($1::uuid[])', [drop])
    }
  })
}
