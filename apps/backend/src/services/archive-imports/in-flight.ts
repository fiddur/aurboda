export type Joined<T> = { done: true; value: T } | { done: false }

export interface InFlightWork<T> {
  /** Starts the work for `key`, or joins the one running or waiting to be taken; `done: false` when it is not there in time. */
  join: (key: string, start: () => Promise<T>) => Promise<Joined<T>>
}

export interface InFlightOptions {
  answerWithinMs: number
  keepMs: number
  /** Resolves `false` after `ms`; `cancel` stops it. Injected so tests need no fake timers. */
  timer?: (ms: number) => { expired: Promise<false>; cancel: () => void }
  /** Runs `drop` after `ms` unless cancelled; default an unref'd setTimeout. */
  later?: (ms: number, drop: () => void) => () => void
}

type Settled<T> = { ok: true; value: T } | { ok: false; error: unknown }

interface Entry<T> {
  work: Promise<Settled<T>>
  settled?: Settled<T>
  waiting: number
  cancelKeep?: () => void
}

const defaultTimer = (ms: number) => {
  let handle: ReturnType<typeof setTimeout> | undefined
  const expired = new Promise<false>((resolve) => {
    handle = setTimeout(() => resolve(false), ms)
    handle.unref()
  })
  return { cancel: () => clearTimeout(handle), expired }
}

const defaultLater = (ms: number, drop: () => void) => {
  const handle = setTimeout(drop, ms)
  handle.unref()
  return () => clearTimeout(handle)
}

export const createInFlightWork = <T>({
  answerWithinMs,
  keepMs,
  later = defaultLater,
  timer = defaultTimer,
}: InFlightOptions): InFlightWork<T> => {
  const entries = new Map<string, Entry<T>>()

  const take = (key: string, entry: Entry<T>, settled: Settled<T>): Joined<T> => {
    if (entries.get(key) === entry) {
      entries.delete(key)
      entry.cancelKeep?.()
    }
    if (!settled.ok) throw settled.error
    return { done: true, value: settled.value }
  }

  const keep = (key: string, entry: Entry<T>) => {
    if (entry.waiting > 0 || entry.cancelKeep || entries.get(key) !== entry) return
    entry.cancelKeep = later(keepMs, () => {
      if (entries.get(key) === entry) entries.delete(key)
    })
  }

  const begin = (key: string, start: () => Promise<T>): Entry<T> => {
    const entry: Entry<T> = {
      waiting: 0,
      work: Promise.resolve()
        .then(start)
        .then(
          (value): Settled<T> => ({ ok: true, value }),
          (error: unknown): Settled<T> => ({ error, ok: false }),
        ),
    }
    void entry.work.then((settled) => {
      entry.settled = settled
      keep(key, entry)
    })
    entries.set(key, entry)
    return entry
  }

  return {
    join: async (key, start) => {
      const entry = entries.get(key) ?? begin(key, start)
      if (entry.settled) return take(key, entry, entry.settled)

      entry.waiting++
      const budget = timer(answerWithinMs)
      const first = await Promise.race([entry.work, budget.expired])
      entry.waiting--
      if (first === false) {
        if (entry.settled) keep(key, entry)
        return { done: false }
      }
      budget.cancel()
      return take(key, entry, first)
    },
  }
}
