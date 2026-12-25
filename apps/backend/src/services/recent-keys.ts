import { createKeyedState } from './rate-limit.ts'

export interface RecentKeys {
  add: (key: string) => void
  /** Whether the key was added less than `ttlMs` ago. */
  has: (key: string) => boolean
}

/** Remembers keys for a while in memory, the latest `maxKeys` at most. */
export const createRecentKeys = ({
  maxKeys = 1000,
  now = Date.now,
  ttlMs,
}: {
  maxKeys?: number
  now?: () => number
  ttlMs: number
}): RecentKeys => {
  const isExpired = (addedAt: number, at: number) => at - addedAt >= ttlMs
  const state = createKeyedState<number>(now, isExpired, maxKeys)

  return {
    add: (key) => state.set(key, now()),
    has: (key) => {
      const addedAt = state.get(key)
      if (addedAt === undefined) return false
      if (!isExpired(addedAt, now())) return true
      state.delete(key)
      return false
    },
  }
}
