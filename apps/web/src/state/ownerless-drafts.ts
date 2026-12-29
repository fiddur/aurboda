import { accountStorageFor, browserStorage } from './account-storage'

type Draft = Record<string, unknown>
/** How far a copy has come: compared number by number, the first difference decides. */
type Progress = readonly number[]

const draftOf = (raw: string): Draft => {
  try {
    return (JSON.parse(raw) as { draft?: Draft } | null)?.draft ?? {}
  } catch {
    return {}
  }
}

const timeOf = (value: unknown): number => (typeof value === 'string' && Date.parse(value)) || 0

const setCount = ({ blocks }: Draft): number =>
  Array.isArray(blocks) ? blocks.reduce((count: number, block) => count + (block?.sets?.length ?? 0), 0) : 0

const exerciseCount = ({ blocks }: Draft): number => (Array.isArray(blocks) ? blocks.length : 0)

/** What older versions kept without an account, and how to tell which of two copies has come further. */
export const OWNERLESS_KEYS: Record<string, (draft: Draft) => Progress> = {
  aurboda_strength_live: (draft) => [
    Math.min(setCount(draft), 1),
    timeOf(draft.start_time),
    timeOf(draft.last_set_at),
    Number(draft.rev) || 0,
  ],
  aurboda_strength_log: (draft) => [exerciseCount(draft) + setCount(draft)],
  'aurboda.add.whenModes': () => [],
}

const isFurther = (own: Progress, found: Progress): boolean => {
  const differs = own.findIndex((value, index) => value !== found[index])
  return differs >= 0 && own[differs] > found[differs]
}

/**
 * Hands what was kept without an account to `user`, and only once. When they have a copy of their own, a tab
 * that still runs an older version wrote this one since the last time, so it takes the place of theirs unless
 * theirs has come further.
 */
export const claimOwnerlessDrafts = (user: string, storage = browserStorage()): void => {
  try {
    const mine = accountStorageFor(storage, user)
    for (const [key, progress] of Object.entries(OWNERLESS_KEYS)) {
      const found = storage?.getItem(key) ?? null
      if (found === null) continue
      const own = mine?.getItem(key) ?? null
      if (own === null || !isFurther(progress(draftOf(own)), progress(draftOf(found)))) {
        mine?.setItem(key, found)
      }
      storage?.removeItem(key)
    }
  } catch {
    // Storage full or blocked: the draft waits for the next page load.
  }
}
