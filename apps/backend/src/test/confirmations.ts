import type { Auth } from '../auth.ts'
import type {
  SessionConfirmationRow,
  SessionConfirmationsApi,
} from '../services/central-session-confirmations.ts'

import {
  createSessionConfirmations,
  type SessionConfirmations,
  type SessionConfirmationsDeps,
} from '../services/session-confirmations.ts'

/** The central table in memory, with the same rules as the SQL. */
export const createMemoryConfirmationStore = () => {
  const rows = new Map<string, SessionConfirmationRow>()
  const store: SessionConfirmationsApi = {
    copySessionConfirmation: async (from, to, now) => {
      const row = rows.get(from)
      if (row && row.confirmed_until > now && !rows.has(to)) rows.set(to, { ...row, token_hash: to })
    },
    getSessionConfirmation: async (tokenHash) => rows.get(tokenHash) ?? null,
    saveSessionConfirmation: async (row, now) => {
      if (!rows.has(row.token_hash)) rows.set(row.token_hash, row)
      for (const [hash, { confirmed_until }] of rows) if (confirmed_until <= now) rows.delete(hash)
    },
  }
  return { rows, store }
}

export const createTestConfirmations = ({
  auth,
  now,
  store = createMemoryConfirmationStore().store,
}: { auth: Pick<Auth, 'createToken'> } & Partial<SessionConfirmationsDeps>): SessionConfirmations =>
  createSessionConfirmations({ auth, now, store })
