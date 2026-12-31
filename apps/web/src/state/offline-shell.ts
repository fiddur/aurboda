import type { OfflineFiles } from '../../offline-files-plugin'

import { auth } from './auth'

/** The cache that `public/sw.js` answers from when the network does not. It holds the app's code, nothing of an account. */
export const SHELL_CACHE = 'aurboda-shell'
/** Holds the list of files of the version that is kept whole. */
export const SHELL_MARKER = '/offline-shell-version'
const PAGE = '/index.html'
const FILES = '/offline-files.json'
const ASSETS = '/assets/'

const AT_ONCE = 6
export const START_AFTER_MS = 5_000

export interface OfflineShellDeps {
  caches: Pick<CacheStorage, 'open'>
  fetch: (url: string, init?: RequestInit) => Promise<Response>
  /** The path of the script this page runs. */
  entry: string | undefined
}

type Outcome = 'kept' | 'newer' | 'unchanged'

const isOfflineFiles = (value: unknown): value is OfflineFiles => {
  const { entry, files } = (value ?? {}) as Partial<OfflineFiles>
  return typeof entry === 'string' && Array.isArray(files) && files.every((file) => typeof file === 'string')
}

/** A page in place of a file is what a server without that file may answer. */
const isFile = (path: string, response: Response): boolean =>
  response.status === 200 &&
  !response.redirected &&
  (path === PAGE || !response.headers.get('content-type')?.startsWith('text/html'))

/**
 * Keeps the files of the version this page runs, so that the app opens without the server. The page that starts them
 * is stored once all of them are in, and only then does what it does not need go: until then, and after a failure at
 * any point, the version before stays whole. Rejects on a failure; the next page load tries again.
 */
export const fillShell = async ({ caches, entry, fetch }: OfflineShellDeps): Promise<Outcome> => {
  const get = async (path: string, init?: RequestInit): Promise<Response> => {
    const response = await fetch(path, init)
    if (!isFile(path, response)) throw new Error(`No ${path} to keep: ${response.status}`)
    return response
  }
  const fresh = (path: string) => get(path, { cache: 'no-store' })

  const list = await (await get(FILES, { cache: 'no-cache' })).text()
  const wanted: unknown = JSON.parse(list)
  if (!isOfflineFiles(wanted)) throw new Error('Not a list of files')
  if (wanted.entry !== entry) return 'newer'

  const cache = await caches.open(SHELL_CACHE)
  if ((await (await cache.match(SHELL_MARKER))?.text()) === list) return 'unchanged'

  const known = new Set((await cache.keys()).map(({ url }) => new URL(url).pathname))
  const missing = wanted.files.filter((path) => path.startsWith(ASSETS) && !known.has(path))
  let failed = false
  const fetchNext = async (): Promise<void> => {
    for (let path = missing.pop(); path !== undefined && !failed; path = missing.pop()) {
      try {
        await cache.put(path, await get(path, { priority: 'low' }))
      } catch (error) {
        failed = true
        throw error
      }
    }
  }
  await Promise.all(Array.from({ length: AT_ONCE }, fetchNext))

  // Their names stay the same from version to version, so they change together with the page.
  const plain = wanted.files.filter((path) => !path.startsWith(ASSETS))
  const plainFiles = await Promise.all(plain.map(async (path) => [path, await fresh(path)] as const))
  const page = await fresh(PAGE)
  const named: string[] = (await page.clone().text()).match(/\/assets\/[^"']+/g) ?? []
  if (!named.includes(entry) || named.some((path) => !wanted.files.includes(path))) return 'newer'

  for (const [path, response] of plainFiles) await cache.put(path, response)
  await cache.put(PAGE, page)
  await cache.put(SHELL_MARKER, new Response(list))
  const wantedPaths = new Set([...wanted.files, PAGE, SHELL_MARKER])
  for (const request of await cache.keys()) {
    if (!wantedPaths.has(new URL(request.url).pathname)) await cache.delete(request)
  }
  return 'kept'
}

const pageEntry = (): string | undefined => {
  const script = document.querySelector<HTMLScriptElement>('script[type=module]')
  return script?.src ? new URL(script.src).pathname : undefined
}

const savesData = (): boolean =>
  (navigator as { connection?: { saveData?: boolean } }).connection?.saveData === true

/** One page at a time: one with an older version would delete what one with a newer has fetched so far. */
const alone = async (run: () => Promise<void>): Promise<void> => {
  if (!navigator.locks) return run()
  await navigator.locks.request(SHELL_CACHE, { ifAvailable: true }, async (lock) => {
    if (lock) await run()
  })
}

const keepShell = async (): Promise<void> => {
  try {
    await alone(async () => {
      const outcome = await fillShell({
        caches: window.caches,
        entry: pageEntry(),
        fetch: (url, init) => fetch(url, init),
      })
      // Only now: a worker that has nothing to answer with is of no use.
      if (outcome !== 'newer') await navigator.serviceWorker.register('/sw.js', { scope: '/' })
    })
  } catch (error) {
    console.info('The app is not kept for use without a connection yet.', error)
  }
}

/** Once someone is signed in, and the page has had time to load. */
export const keepShellOffline = (): void => {
  if (!('serviceWorker' in navigator) || !('caches' in window) || savesData()) return
  let started = false
  auth.subscribe(({ token }) => {
    if (!token || started) return
    started = true
    setTimeout(() => {
      if ('requestIdleCallback' in window) window.requestIdleCallback(() => void keepShell())
      else void keepShell()
    }, START_AFTER_MS)
  })
}
