/*
 * Aurboda's service worker: browser push, and the app's own files when the network does not give them.
 * It is served as-is, outside the bundle, so the helpers for push mirror `parsePushPayload` and
 * `pushTargetUrl` in src/components/push.ts (tested there).
 */

const NOTIFICATION_READ_PARAM = 'notification_read'
const UUID_RE = /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/i

const parsePayload = (event) => {
  try {
    const raw = event.data ? event.data.json() : null
    if (!raw || typeof raw.id !== 'string' || typeof raw.title !== 'string') return null
    return {
      body: typeof raw.body === 'string' ? raw.body : null,
      id: raw.id,
      link: typeof raw.link === 'string' ? raw.link : null,
      title: raw.title,
    }
  } catch {
    return null
  }
}

const targetUrl = (link, id) => {
  const origin = self.location.origin
  const path =
    typeof link === 'string' && link.startsWith('/') && !link.startsWith('//') ? link : '/notifications'
  let url = new URL(path, origin)
  if (url.origin !== origin) url = new URL('/notifications', origin)
  else if (UUID_RE.test(id)) url.searchParams.set(NOTIFICATION_READ_PARAM, id)
  return url.toString()
}

self.addEventListener('install', () => self.skipWaiting())

self.addEventListener('activate', (event) => event.waitUntil(self.clients.claim()))

self.addEventListener('push', (event) => {
  const payload = parsePayload(event)
  if (!payload) return
  event.waitUntil(
    self.registration.showNotification(payload.title, {
      body: payload.body ?? undefined,
      data: { id: payload.id, link: payload.link },
      icon: '/android-chrome-192x192.png',
      tag: payload.id,
    }),
  )
})

self.addEventListener('notificationclick', (event) => {
  event.notification.close()
  const data = event.notification.data || {}
  const url = targetUrl(data.link, data.id)
  event.waitUntil(
    (async () => {
      const windows = await self.clients.matchAll({ includeUncontrolled: true, type: 'window' })
      const open = windows.find((client) => new URL(client.url).origin === self.location.origin)
      if (open) {
        try {
          const focused = await open.focus()
          if (await focused.navigate(url)) return
        } catch {
          // navigate() refuses a tab this worker does not control; a new window still opens.
        }
      }
      await self.clients.openWindow(url)
    })(),
  )
})

/*
 * The files are put in this cache by src/state/offline-shell.ts, never here. They are the app's code, the same for
 * everyone. Whatever goes wrong below ends as the request would have without this worker.
 */
const SHELL = 'aurboda-shell'
const PAGE = '/index.html'

/** How long a page, and a small file it waits for, may take before the kept one stands in. */
const PAGE_WAIT_MS = 6000
const FILE_WAIT_MS = 2000

/** What stands in front of the server says with these that the server is away. */
const AWAY = [502, 503, 504]

/** What nginx.conf sends to the backend or serves as a file of its own, and is no page of the app. */
const NOT_PAGES = [
  '/actor',
  '/authorize',
  '/inbox',
  '/oauth/revoke',
  '/oauth/token',
  '/oembed',
  '/register',
  '/robots.txt',
  '/sitemap.xml',
  '/token',
]
const NOT_PAGES_UNDER = [
  '/.well-known/',
  '/api/',
  '/apispec',
  '/assets/',
  '/mcp',
  '/nodeinfo/',
  '/ns/',
  '/users/',
]
/** A link or a code that works once: opened without a connection, it must not look as if it had been used. */
const WORKS_ONCE = [
  '/authorize_interaction',
  '/confirm/oidc',
  '/login/oidc',
  '/oauth/authorize',
  '/recover',
  '/settings/oidc-link',
  '/signup/oidc',
  '/verify-email',
]
/** A path that names a file, as an artist called `will.i.am` does not. */
const FILE_NAME = /\.(apk|css|gif|html|ico|jpe?g|js|json|map|md|mp3|png|svg|txt|webmanifest|webp|xml)$/i

/** Files outside /assets/, whose names stay the same from version to version. */
const PLAIN_FILES = [
  '/android-chrome-192x192.png',
  '/apple-touch-icon.png',
  '/config.js',
  '/favicon-16x16.png',
  '/favicon-32x32.png',
  '/favicon.ico',
  '/logo.svg',
  '/manifest.webmanifest',
]

const isAppPage = (path) =>
  !NOT_PAGES.includes(path) &&
  !WORKS_ONCE.includes(path) &&
  !NOT_PAGES_UNDER.some((start) => path.startsWith(start)) &&
  !FILE_NAME.test(path)

const kept = async (file) => {
  try {
    return await caches.match(file, { cacheName: SHELL, ignoreVary: true })
  } catch {
    return undefined
  }
}

/** Hashed names: a file with the same name is the same file. */
const keptFirst = async (request) => (await kept(request)) ?? fetch(request)

/** The network's answer, unless it gives none within `ms` or at all, or only says that the server is away. */
const networkFirst = (request, file, ms) => {
  let timer
  const afterSilence = new Promise((resolve) => {
    timer = setTimeout(async () => {
      const copy = await kept(file)
      if (copy) resolve(copy)
    }, ms)
  })
  const answer = async () => {
    try {
      const response = await fetch(request)
      return (AWAY.includes(response.status) && (await kept(file))) || response
    } catch (error) {
      const copy = await kept(file)
      if (copy) return copy
      throw error
    } finally {
      clearTimeout(timer)
    }
  }
  return Promise.race([answer(), afterSilence])
}

/*
 * No navigation preload: the browser then sends every navigation that is left alone here twice, and a one-time link
 * under /api/, such as the way back from a sign-in elsewhere, works once.
 */
self.addEventListener('fetch', (event) => {
  const { request } = event
  if (request.method !== 'GET') return
  const { origin, pathname } = new URL(request.url)
  if (origin !== self.location.origin) return
  if (request.mode === 'navigate') {
    if (isAppPage(pathname)) event.respondWith(networkFirst(request, PAGE, PAGE_WAIT_MS))
    return
  }
  // What fills the cache asks this way, and must not get what is in it.
  if (request.cache === 'no-store') return
  if (pathname.startsWith('/assets/')) event.respondWith(keptFirst(request))
  else if (PLAIN_FILES.includes(pathname)) event.respondWith(networkFirst(request, pathname, FILE_WAIT_MS))
})
