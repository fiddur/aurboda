import { createKeyedState } from '../rate-limit.ts'

const MAX_USERS = 100_000

export interface UserBudget {
  /** Counts one use, or answers false when `limit` were already made within the window. */
  take: (user: string) => boolean
}

export const createUserBudget = ({
  limit,
  now,
  windowMs,
}: {
  limit: number
  now: () => number
  windowMs: number
}): UserBudget => {
  const within = (uses: number[], at: number) => uses.filter((use) => use > at - windowMs)
  const state = createKeyedState<number[]>(now, (uses, at) => within(uses, at).length === 0, MAX_USERS)
  return {
    take: (user) => {
      const at = now()
      const uses = within(state.get(user) ?? [], at)
      if (uses.length >= limit) return false
      state.set(user, [...uses, at])
      return true
    },
  }
}
