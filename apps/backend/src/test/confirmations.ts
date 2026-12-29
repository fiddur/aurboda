import { CONFIRMATION_MINUTES } from '@aurboda/api-spec'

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
    endConfirmationWaits: async (username) => {
      for (const [hash, row] of rows) {
        const lasts = row.confirmed_until.getTime() - row.confirmed_from.getTime()
        if (row.username === username && lasts > CONFIRMATION_MINUTES * 60_000) rows.delete(hash)
      }
    },
    getSessionConfirmation: async (tokenHash) => rows.get(tokenHash) ?? null,
    saveSessionConfirmation: async (row, now) => {
      if (!rows.has(row.token_hash)) rows.set(row.token_hash, row)
      for (const [hash, { confirmed_until }] of rows) if (confirmed_until <= now) rows.delete(hash)
    },
    startConfirmationWait: async (row, now) => {
      const before = rows.get(row.token_hash)
      if (before && before.confirmed_until > now) return false
      rows.set(row.token_hash, row)
      return true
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
