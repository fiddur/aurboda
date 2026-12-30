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

/** Keys that older versions used without an account. */
export const UNNAMED_KEYS = ['aurboda_strength_live', 'aurboda_strength_log', 'aurboda.add.whenModes']
export const UNNAMED_OWNER_KEY = 'aurboda.unnamedKeysOf'

/**
 * Makes `user` the owner of the keys without an account, unless the browser has one. The first account seen
 * keeps using them as they are, rather than a copy: a tab that still runs an older version goes on writing and
 * clearing them, and the two must not drift apart.
 */
export const claimUnnamedKeys = (
  user: string,
  storage: AccountStorage | undefined = browserStorage(),
): void => {
  try {
    if (storage?.getItem(UNNAMED_OWNER_KEY) === null) storage.setItem(UNNAMED_OWNER_KEY, user)
  } catch {
    // Storage full or blocked: the next page load tries again.
  }
}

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
  const own = (key: string) =>
    UNNAMED_KEYS.includes(key) && storage.getItem(UNNAMED_OWNER_KEY) === user ? key : key + suffix
  return {
    getItem: (key) => storage.getItem(own(key)),
    removeItem: (key) => storage.removeItem(own(key)),
    setItem: (key, value) => storage.setItem(own(key), value),
  }
}

/** The storage of the account signed in when the page opened; the page keeps it for as long as it is open. */
export const useAccountStorage = (): AccountStorage | undefined =>
  useState(() => accountStorageFor(browserStorage(), auth.value.user))[0]

/** For a deleted account: nothing it kept in this browser stays. */
export const forgetAccountStorage = (user: string, storage = browserStorage()): void => {
  try {
    if (!storage) return
    const suffix = suffixOf(user)
    const keys = Array.from({ length: storage.length }, (_, index) => storage.key(index))
    for (const key of keys) if (key?.endsWith(suffix)) storage.removeItem(key)
    if (storage.getItem(UNNAMED_OWNER_KEY) !== user) return
    for (const key of UNNAMED_KEYS) storage.removeItem(key)
    // Nobody's from now on: another account that took them over would lose sight of its own.
    storage.setItem(UNNAMED_OWNER_KEY, '')
  } catch {
    // Unreadable storage holds nothing to remove.
  }
}
