import { createKeyedState } from '../rate-limit.ts'

const MAX_USERS = 100_000
const READS_PER_MINUTE = 30

export const RATE_LIMITED = {
  error: 'Too many recipes read at once. Try again in a minute.',
  status: 429,
} as const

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

export const createRecipeBudget = (now: () => number): UserBudget =>
  createUserBudget({ limit: READS_PER_MINUTE, now, windowMs: 60_000 })

/** One budget per person for recipes read, sites asked and sign-ins started, over REST and MCP alike. */
export const recipeBudget = createRecipeBudget(Date.now)
