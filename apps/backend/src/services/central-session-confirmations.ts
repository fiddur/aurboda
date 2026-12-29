import type { Queryable } from '../db/pool.ts'

/**
 * The session tokens that count as confirmed, from `confirmed_from` until `confirmed_until`. Only the SHA-256 of a
 * token is stored. A token without a row is not confirmed.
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
}

export const createSessionConfirmationsApi = (
  getClient: () => Promise<Queryable>,
): SessionConfirmationsApi => ({
  copySessionConfirmation: async (from, to, now) => {
    const client = await getClient()
    await client.query(
      `INSERT INTO session_confirmations (token_hash, username, confirmed_from, confirmed_until)
       SELECT $2, username, confirmed_from, confirmed_until FROM session_confirmations
       WHERE token_hash = $1 AND confirmed_until > $3
       ON CONFLICT (token_hash) DO NOTHING`,
      [from, to, now],
    )
  },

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
})
