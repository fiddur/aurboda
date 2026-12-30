import { query } from './connection.ts'

/** How far the posts about the user's improvements in one challenge have come. */
export interface ChallengeUpdatesState {
  /** The value per row that is announced, or was there when the posts were switched on */
  best: Record<string, number>
  /** What `best` is measured by; null until the first look after the posts were switched on */
  spec_key: string | null
  /** What `pending` and `best` were computed from */
  stamp: string | null
  /** The improvements that wait to be posted: the value per row */
  pending: Record<string, number> | null
  /** When `pending` last changed */
  changed_at: Date | null
  last_posted_at: Date | null
  failed_at: Date | null
  /** How many times posting `pending` has failed */
  failed_attempts: number
}

export interface ChallengeUpdatesRecord extends ChallengeUpdatesState {
  challenge_url: string
  enabled_at: Date
}

/** The challenges whose thread the user's improvements are posted in. */
export const listEnabledChallengeUpdates = async (user: string): Promise<ChallengeUpdatesRecord[]> => {
  const result = await query<ChallengeUpdatesRecord>(
    user,
    `SELECT challenge_url, enabled_at, spec_key, best, pending, changed_at, last_posted_at, stamp, failed_at, failed_attempts
       FROM challenge_updates WHERE enabled_at IS NOT NULL ORDER BY challenge_url`,
  )
  return result.rows
}

/** Switching on what is on already changes nothing; switching off forgets all but the day of the last post. */
export const setChallengeUpdatesEnabled = async (
  user: string,
  challengeUrl: string,
  enabled: boolean,
  now: Date,
): Promise<void> => {
  if (enabled) {
    await query(
      user,
      `INSERT INTO challenge_updates (challenge_url, enabled_at) VALUES ($1, $2)
       ON CONFLICT (challenge_url) DO UPDATE
         SET enabled_at = COALESCE(challenge_updates.enabled_at, EXCLUDED.enabled_at)`,
      [challengeUrl, now],
    )
    return
  }
  await query(
    user,
    `UPDATE challenge_updates
        SET enabled_at = NULL, spec_key = NULL, best = '{}', pending = NULL, changed_at = NULL,
            stamp = NULL, failed_at = NULL, failed_attempts = 0
      WHERE challenge_url = $1`,
    [challengeUrl],
  )
}

/**
 * Stores `next` unless somebody was there first: false when the posts were switched off (or off and on) or
 * another process posted since `read` was read. That makes a save with a new `last_posted_at` a claim that
 * only one of several processes gets.
 */
export const saveChallengeUpdates = async (
  user: string,
  read: Pick<ChallengeUpdatesRecord, 'challenge_url' | 'enabled_at' | 'last_posted_at'>,
  next: ChallengeUpdatesState,
): Promise<boolean> => {
  const result = await query(
    user,
    `UPDATE challenge_updates
        SET spec_key = $4, best = $5::jsonb, pending = $6::jsonb, changed_at = $7, last_posted_at = $8,
            stamp = $9, failed_at = $10, failed_attempts = $11
      WHERE challenge_url = $1 AND enabled_at = $2 AND last_posted_at IS NOT DISTINCT FROM $3`,
    [
      read.challenge_url,
      read.enabled_at,
      read.last_posted_at,
      next.spec_key,
      JSON.stringify(next.best),
      next.pending && JSON.stringify(next.pending),
      next.changed_at,
      next.last_posted_at,
      next.stamp,
      next.failed_at,
      next.failed_attempts,
    ],
  )
  return (result.rowCount ?? 0) > 0
}

export const deleteChallengeUpdates = async (user: string, challengeUrl: string): Promise<void> => {
  await query(user, 'DELETE FROM challenge_updates WHERE challenge_url = $1', [challengeUrl])
}
