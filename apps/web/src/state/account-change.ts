import type { ReadonlySignal } from '@preact/signals'
import type { QueryClient } from '@tanstack/react-query'

import { claimUnnamedKeys } from './account-storage'
import { type AuthState, clearKeptData } from './auth'

/**
 * Keeps what is loaded and kept for one account from the next one in the same page: it goes when the account in
 * `auth` gives way to another one or to none, before any component renders again. A new token of the same account
 * is no change.
 */
export const separateAccounts = (
  auth: ReadonlySignal<AuthState>,
  queries: Pick<QueryClient, 'clear'>,
  dropKept: () => void,
): (() => void) => {
  let user: string | undefined
  return auth.subscribe((next) => {
    if (next.user === user) return
    const hadAccount = user !== undefined
    user = next.user
    if (hadAccount) {
      clearKeptData()
      queries.clear()
      dropKept()
    }
    if (user) claimUnnamedKeys(user)
  })
}
