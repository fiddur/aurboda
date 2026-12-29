import { useState } from 'preact/hooks'

import { auth } from './auth'

export type AccountStorage = Pick<Storage, 'getItem' | 'removeItem' | 'setItem'>

const browserStorage = (): Storage | undefined => {
  try {
    return window.localStorage
  } catch {
    return undefined
  }
}

const suffixOf = (user: string): string => `.${encodeURIComponent(user)}`

/**
 * The browser's storage for one account. What it holds outlives a sign-out (an ended session must not lose
 * unsaved work), so in a shared browser it must never be offered to whoever signs in next.
 */
export const accountStorageFor = (
  storage: AccountStorage | undefined,
  user: string | undefined,
): AccountStorage | undefined => {
  if (!storage || !user) return undefined
  const suffix = suffixOf(user)
  return {
    getItem: (key) => storage.getItem(key + suffix),
    removeItem: (key) => storage.removeItem(key + suffix),
    setItem: (key, value) => storage.setItem(key + suffix, value),
  }
}

/** The storage of the account signed in when the page opened; the page keeps it for as long as it is open. */
export const useAccountStorage = (): AccountStorage | undefined =>
  useState(() => accountStorageFor(browserStorage(), auth.value.user))[0]

/** Strength drafts, which older versions kept without an account. */
export const OWNERLESS_KEYS = ['aurboda_strength_live', 'aurboda_strength_log']

/** Hands a draft kept without an account to `user`, unless they have one of their own by now, and only once. */
export const claimOwnerlessDrafts = (user: string, storage = browserStorage()): void => {
  try {
    const own = accountStorageFor(storage, user)
    for (const key of OWNERLESS_KEYS) {
      const draft = storage?.getItem(key) ?? null
      if (draft === null) continue
      if (own?.getItem(key) === null) own.setItem(key, draft)
      storage?.removeItem(key)
    }
  } catch {
    // Storage full or blocked: the draft waits for the next page load.
  }
}

/** For a deleted account: nothing it kept in this browser stays. */
export const forgetAccountStorage = (user: string, storage = browserStorage()): void => {
  try {
    if (!storage) return
    const suffix = suffixOf(user)
    const keys = Array.from({ length: storage.length }, (_, index) => storage.key(index))
    for (const key of keys) if (key?.endsWith(suffix)) storage.removeItem(key)
  } catch {
    // Unreadable storage holds nothing to remove.
  }
}
