import { useState } from 'preact/hooks'

import { auth } from './auth'

export type AccountStorage = Pick<Storage, 'getItem' | 'removeItem' | 'setItem'>

export const browserStorage = (): Storage | undefined => {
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
