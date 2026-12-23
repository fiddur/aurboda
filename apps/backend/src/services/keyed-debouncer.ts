export interface KeyedDebouncerOptions<T> {
  /** How long after the latest `schedule` of a key its run waits. */
  ms: number
  /** The longest a stream of `schedule` calls may put a key's run off. */
  maxWaitMs: number
  /** The least time between two runs of one key; a run due earlier waits for it. */
  minIntervalMs?: number
  /** Folds a key's pending value with the next one; the latest wins by default. */
  merge?: (pending: T, next: T) => T
  run: (key: string, value: T) => void
  now?: () => number
}

/** One run per key for a burst of `schedule` calls, with the burst's values merged. */
export const keyedDebouncer = <T>({
  maxWaitMs,
  merge = (_pending, next) => next,
  minIntervalMs = 0,
  ms,
  now = Date.now,
  run,
}: KeyedDebouncerOptions<T>) => {
  const pending = new Map<string, { timeout: NodeJS.Timeout; firstAt: number; value: T }>()
  const lastRunAt = new Map<string, number>()

  return {
    schedule(key: string, value: T): void {
      const existing = pending.get(key)
      if (existing) clearTimeout(existing.timeout)
      const at = now()
      const firstAt = existing?.firstAt ?? at
      const merged = existing ? merge(existing.value, value) : value
      const notBefore = (lastRunAt.get(key) ?? -Infinity) + minIntervalMs
      const due = Math.max(Math.min(at + ms, firstAt + maxWaitMs), notBefore)
      const timeout = setTimeout(() => {
        pending.delete(key)
        lastRunAt.set(key, now())
        run(key, merged)
      }, due - at)
      pending.set(key, { firstAt, timeout, value: merged })
    },

    /** Drops every pending run and forgets when keys last ran. */
    clear(): void {
      for (const { timeout } of pending.values()) clearTimeout(timeout)
      pending.clear()
      lastRunAt.clear()
    },
  }
}
