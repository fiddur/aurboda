import type { ComponentType } from 'preact'

import { lazy } from 'preact-iso'

import { missingPage, type OpenedPage } from './components/MissingPage'
import { loadMissedStyles } from './missedStyles'
import { serverReach } from './state/server-reach'

interface FlagStorage {
  getItem: (key: string) => string | null
  removeItem: (key: string) => void
  setItem: (key: string, value: string) => void
}

interface ReloadEnv {
  /** Asks the server whether it is there. */
  reachable: () => Promise<boolean>
  reload: () => void
  storage: () => FlagStorage
}

export const CHUNK_RELOAD_FLAG = 'aurboda:chunk-reload'

const safely = <T>(fn: () => T): T | undefined => {
  try {
    return fn()
  } catch {
    return undefined
  }
}

/**
 * A deploy replaces every hashed chunk, so a tab opened before it 404s on the next page's
 * chunk. Reload once to pick up the new index.html; the flag stops a reload loop when the
 * chunk is genuinely broken. Without working storage there is no guard, so no reload.
 * Without the server a reload would leave the browser's error page: then it answers 'away'.
 */
export const loadWithReloadOnce = async <M>(load: () => Promise<M>, env: ReloadEnv): Promise<M | 'away'> => {
  try {
    const module = await load()
    safely(() => env.storage().removeItem(CHUNK_RELOAD_FLAG))
    return module
  } catch (error) {
    if (!(await env.reachable())) return 'away'
    const alreadyReloaded = safely(() => env.storage().getItem(CHUNK_RELOAD_FLAG)) !== null
    const flagged =
      !alreadyReloaded &&
      safely(() => {
        env.storage().setItem(CHUNK_RELOAD_FLAG, '1')
        return true
      }) === true
    if (!flagged) throw error
    env.reload()
    return new Promise<M>(() => {})
  }
}

const browserEnv: ReloadEnv = {
  reachable: () => serverReach.check(),
  reload: () => window.location.reload(),
  storage: () => window.sessionStorage,
}

export const lazyPage = <P extends object, K extends string>(
  load: () => Promise<{ [name in K]: ComponentType<P> }>,
  name: K,
  env: ReloadEnv = browserEnv,
) => {
  const loadStyled = async () => {
    await loadMissedStyles()
    return load()
  }
  const open = async (): Promise<OpenedPage<P>> => {
    try {
      const module = await loadWithReloadOnce(loadStyled, env)
      return module === 'away' ? 'away' : { page: module[name] }
    } catch (error) {
      console.error(error)
      return 'broken'
    }
  }
  // `lazy` keeps what it gets for as long as the app is open, and a rejection too.
  return lazy(async () => {
    const opened = await open()
    return typeof opened === 'object' ? opened.page : missingPage(opened, open)
  })
}
