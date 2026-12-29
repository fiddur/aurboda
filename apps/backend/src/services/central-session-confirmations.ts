import { CONFIRMATION_MINUTES } from '@aurboda/api-spec'

import type { Queryable } from '../db/pool.ts'

/**
 * The session tokens that count as confirmed, from `confirmed_from` until `confirmed_until`. Only the SHA-256 of a
 * token is stored. A token without a row is not confirmed. A row that begins days after it was stored is a wait: it is
 * told from the row of a sign-in by its length alone.
 */
export const CREATE_SESSION_CONFIRMATIONS_TABLE = `
  CREATE TABLE IF NOT EXISTS session_confirmations (
    token_hash      TEXT PRIMARY KEY,
    username        VARCHAR(255) NOT NULL,
    confirmed_from  TIMESTAMPTZ NOT NULL,
    confirmed_until TIMESTAMPTZ NOT NULL
  )
`

export const CREATE_SESSION_CONFIRMATIONS_INDEX =
  'CREATE INDEX IF NOT EXISTS idx_session_confirmations_user ON session_confirmations (username)'

export interface SessionConfirmationRow {
  token_hash: string
  username: string
  confirmed_from: Date
  confirmed_until: Date
}

export interface SessionConfirmationsApi {
  /** Stores the row of a new token, then drops every row that ended by `now`. */
  saveSessionConfirmation: (row: SessionConfirmationRow, now: Date) => Promise<void>
  /** Gives the token hashed `to` the row of the one hashed `from`, unless that ended by `now`. An existing row of `to` stays. */
  copySessionConfirmation: (from: string, to: string, now: Date) => Promise<void>
  getSessionConfirmation: (tokenHash: string) => Promise<SessionConfirmationRow | null>
  /**
   * Stores a wait and calls `tell` as one step: when that rejects, there is no wait. False, calling nothing, when the
   * token has a row that did not end by `now`; a second start of one token waits for the first. `tell` must not use the
   * central database: this holds one of its few connections meanwhile.
   */
  startConfirmationWait: (
    row: SessionConfirmationRow,
    now: Date,
    tell: () => Promise<void>,
  ) => Promise<boolean>
  /** Deletes the waits of an account, running or over, and leaves the rows of its sign-ins. */
  endConfirmationWaits: (username: string) => Promise<void>
}

/** So that no wait is copied to a new token while the account's waits are ended, and then left behind. */
const lockWaits = (tx: Queryable, username: string) =>
  tx.query('SELECT pg_advisory_xact_lock(hashtext($1))', [`session_confirmations:${username}`])

export const createSessionConfirmationsApi = (
  getClient: () => Promise<Queryable>,
  withTransaction: <T>(fn: (tx: Queryable) => Promise<T>) => Promise<T>,
): SessionConfirmationsApi => ({
  copySessionConfirmation: (from, to, now) =>
    withTransaction(async (tx) => {
      const { rows } = await tx.query<Pick<SessionConfirmationRow, 'username'>>(
        'SELECT username FROM session_confirmations WHERE token_hash = $1',
        [from],
      )
      if (!rows[0]) return
      await lockWaits(tx, rows[0].username)
      await tx.query(
        `INSERT INTO session_confirmations (token_hash, username, confirmed_from, confirmed_until)
         SELECT $2, username, confirmed_from, confirmed_until FROM session_confirmations
         WHERE token_hash = $1 AND confirmed_until > $3
         ON CONFLICT (token_hash) DO NOTHING`,
        [from, to, now],
      )
    }),

  endConfirmationWaits: (username) =>
    withTransaction(async (tx) => {
      await lockWaits(tx, username)
      await tx.query(
        `DELETE FROM session_confirmations
         WHERE username = $1 AND confirmed_until - confirmed_from > make_interval(mins => $2)`,
        [username, CONFIRMATION_MINUTES],
      )
    }),

  getSessionConfirmation: async (tokenHash) => {
    const client = await getClient()
    const result = await client.query<SessionConfirmationRow>(
      `SELECT token_hash, username, confirmed_from, confirmed_until FROM session_confirmations
       WHERE token_hash = $1`,
      [tokenHash],
    )
    return result.rows[0] ?? null
  },

  saveSessionConfirmation: async ({ confirmed_from, confirmed_until, token_hash, username }, now) => {
    const client = await getClient()
    await client.query(
      `INSERT INTO session_confirmations (token_hash, username, confirmed_from, confirmed_until)
       VALUES ($1, $2, $3, $4)
       ON CONFLICT (token_hash) DO NOTHING`,
      [token_hash, username, confirmed_from, confirmed_until],
    )
    // Skipping locked rows: a sign-in must not wait for whoever else is deleting one.
    await client.query(
      `DELETE FROM session_confirmations WHERE token_hash IN (
         SELECT token_hash FROM session_confirmations WHERE confirmed_until <= $1 FOR UPDATE SKIP LOCKED
       )`,
      [now],
    )
  },

  startConfirmationWait: ({ confirmed_from, confirmed_until, token_hash, username }, now, tell) =>
    withTransaction(async (tx) => {
      const { rows } = await tx.query(
        `INSERT INTO session_confirmations (token_hash, username, confirmed_from, confirmed_until)
         VALUES ($1, $2, $3, $4)
         ON CONFLICT (token_hash) DO UPDATE SET
           username = EXCLUDED.username,
           confirmed_from = EXCLUDED.confirmed_from,
           confirmed_until = EXCLUDED.confirmed_until
         WHERE session_confirmations.confirmed_until <= $5
         RETURNING token_hash`,
        [token_hash, username, confirmed_from, confirmed_until, now],
      )
      if (rows.length === 0) return false
      await tell()
      return true
    }),
})
