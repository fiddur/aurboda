import type { ReadonlySignal } from '@preact/signals'

import type { AuthState } from './auth'

/**
 * Calls `left` when the account in `auth` gives way to another one or to none, before any component renders
 * again. A new token of the same account is no change.
 */
export const onAccountLeft = (auth: ReadonlySignal<AuthState>, left: () => void): (() => void) => {
  let { user } = auth.peek()
  return auth.subscribe((next) => {
    if (next.user === user) return
    const hadAccount = user !== undefined
    user = next.user
    if (hadAccount) left()
  })
}
