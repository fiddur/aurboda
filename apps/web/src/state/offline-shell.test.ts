import { beforeEach, describe, expect, it, vi } from 'vitest'

import type { AuthState } from './auth'

vi.mock('./auth', async () => {
  const { signal } = await import('@preact/signals')
  return { auth: signal<AuthState>({}) }
})

import { auth } from './auth'
import { fillShell, keepShellOffline, SHELL_CACHE, SHELL_MARKER, START_AFTER_MS } from './offline-shell'

const HOST = 'https://aurboda.example'
const POLICY = "default-src 'self'"

/** Cache Storage as far as it is used here. */
const fakeCaches = () => {
  const stores = new Map<string, Map<string, Response>>()
  const refused = new Set<string>()
  const open = async (name: string) => {
    const store = stores.get(name) ?? new Map<string, Response>()
    stores.set(name, store)
    const pathOf = (file: string | { url: string }) =>
      typeof file === 'string' ? file : new URL(file.url).pathname
    return {
      delete: async (file: string | { url: string }) => store.delete(pathOf(file)),
      keys: async () => [...store.keys()].map((path) => ({ url: `${HOST}${path}` })),
      match: async (file: string) => store.get(file)?.clone(),
      put: async (file: string, response: Response) => {
        if (refused.has(file)) throw new DOMException('Full', 'QuotaExceededError')
        const { headers, status } = response
        store.set(file, new Response(await response.arrayBuffer(), { headers, status }))
      },
    } as unknown as Cache
  }
  const shell = () => stores.get(SHELL_CACHE) ?? new Map<string, Response>()
  return { open, refused, shell }
}

/** A server with one version of the app. */
const release = (version: string, shared: string[] = ['/assets/react-1.js']) => {
  const entry = `/assets/index-${version}.js`
  const files = [entry, `/assets/index-${version}.css`, `/assets/Goals-${version}.js`, ...shared]
  const all = [...files, '/config.js', '/favicon.ico']
  const page = `<link rel="stylesheet" href="/assets/index-${version}.css"><script type="module" src="${entry}"></script>`
  return { entry, files: all, page, version }
}
type Release = ReturnType<typeof release>

const type = (path: string) => ({
  headers: { 'content-type': path === '/index.html' ? 'text/html' : 'text/javascript' },
})

const serverOf = (current: Release) => {
  const state = { away: undefined as string | undefined, current, page: current }
  const asked: { init?: RequestInit; path: string }[] = []
  const fetch = async (path: string, init?: RequestInit): Promise<Response> => {
    asked.push({ init, path })
    if (path === state.away) throw new TypeError('Failed to fetch')
    if (path === '/offline-files.json') {
      const { entry, files } = state.current
      return new Response(JSON.stringify({ entry, files }), type(path))
    }
    if (path === '/index.html') {
      return new Response(state.page.page, {
        headers: { 'content-security-policy': POLICY, 'content-type': 'text/html' },
      })
    }
    if (!state.current.files.includes(path)) return new Response('', { status: 404 })
    return new Response(`${state.current.version} ${path}`, type(path))
  }
  return { asked, fetch, state }
}

const setup = () => {
  const caches = fakeCaches()
  const first = release('one')
  const server = serverOf(first)
  const fill = (entry: string | undefined = server.state.current.entry) =>
    fillShell({ caches, entry, fetch: server.fetch })
  const holds = () => [...caches.shell().keys()].sort()
  const whole = ({ files }: Release) => [...files, '/index.html', SHELL_MARKER].sort()
  return { caches, fill, first, holds, server, whole }
}

describe('fillShell', () => {
  it('keeps every file, with the page as the server sent it, its policy too', async () => {
    const { caches, fill, first, holds, server, whole } = setup()
    await expect(fill()).resolves.toBe('kept')
    expect(holds()).toEqual(whole(first))
    const page = caches.shell().get('/index.html')!
    expect(page.headers.get('content-security-policy')).toBe(POLICY)
    expect(await page.text()).toBe(first.page)
    const fresh = server.asked.filter(({ init }) => init?.cache === 'no-store').map(({ path }) => path)
    expect(fresh.sort()).toEqual(['/config.js', '/favicon.ico', '/index.html'])
  })

  it('asks for the list alone while nothing has changed, and whether that has', async () => {
    const { fill, server } = setup()
    await fill()
    server.asked.length = 0
    await expect(fill()).resolves.toBe('unchanged')
    expect(server.asked).toEqual([{ init: { cache: 'no-cache' }, path: '/offline-files.json' }])
  })

  it('follows a new version: fetches what is new, and drops what is gone', async () => {
    const { caches, fill, first, holds, server, whole } = setup()
    await fill()
    server.asked.length = 0
    const second = release('two')
    server.state.current = server.state.page = second
    await expect(fill()).resolves.toBe('kept')
    expect(holds()).toEqual(whole(second))
    expect(holds()).not.toContain(first.entry)
    expect(server.asked.map(({ path }) => path)).not.toContain('/assets/react-1.js')
    expect(await caches.shell().get('/config.js')!.text()).toBe('two /config.js')
  })

  it('follows a version in which only other files than the entry have changed', async () => {
    const { fill, first, holds, server, whole } = setup()
    await fill()
    const second = { ...first, files: [...first.files, '/assets/Goals-new.css'] }
    server.state.current = second
    await expect(fill()).resolves.toBe('kept')
    expect(holds()).toEqual(whole(second))
  })

  it.each<[string, (server: ReturnType<typeof serverOf>) => string | undefined]>([
    ['the server is already on a newer version than this page', () => '/assets/index-zero.js'],
    ['this page runs no script of a version', () => undefined],
    [
      'the server gets one between the list and the page',
      ({ state }) => {
        state.page = release('three')
        return state.current.entry
      },
    ],
  ])('leaves what is kept as it is when %s', async (_case, prepare) => {
    const { caches, fill, first, server, whole } = setup()
    await fill()
    server.state.current = release('two')
    server.state.page = server.state.current
    const entry = prepare(server)
    await expect(fillShell({ caches, entry, fetch: server.fetch })).resolves.toBe('newer')
    expect([...caches.shell().keys()]).toEqual(expect.arrayContaining(whole(first)))
    expect(await caches.shell().get('/index.html')!.text()).toBe(first.page)
  })

  it.each(['/assets/Goals-two.js', '/config.js', '/index.html'])(
    'keeps the version before whole when %s does not come, and goes on from there the next time',
    async (path) => {
      const { caches, fill, first, holds, server, whole } = setup()
      await fill()
      const second = release('two')
      server.state.current = server.state.page = second
      server.state.away = path
      await expect(fill()).rejects.toThrow('Failed to fetch')
      expect(holds()).toEqual(expect.arrayContaining(whole(first)))
      expect(await caches.shell().get('/index.html')!.text()).toBe(first.page)
      expect(await caches.shell().get('/config.js')!.text()).toBe('one /config.js')
      server.state.away = undefined
      await expect(fill()).resolves.toBe('kept')
      expect(holds()).toEqual(whole(second))
    },
  )

  it.each(['/assets/Goals-two.js', '/index.html'])(
    'keeps the version before when there is no room for %s',
    async (path) => {
      const { caches, fill, first, holds, server, whole } = setup()
      await fill()
      server.state.current = server.state.page = release('two')
      caches.refused.add(path)
      await expect(fill()).rejects.toThrow('Full')
      expect(holds()).toEqual(expect.arrayContaining(whole(first)))
      expect(await caches.shell().get('/index.html')!.text()).toBe(first.page)
    },
  )

  it('stops asking once a file does not come', async () => {
    const { caches, server } = setup()
    const many = Array.from({ length: 50 }, (_, i) => `/assets/chunk-${i}.js`)
    server.state.current = release('two', many)
    server.state.away = '/assets/chunk-49.js'
    await expect(
      fillShell({ caches, entry: server.state.current.entry, fetch: server.fetch }),
    ).rejects.toThrow('Failed to fetch')
    await new Promise((resolve) => setTimeout(resolve, 5))
    expect(server.asked.length).toBeLessThan(20)
    expect(caches.shell().has('/index.html')).toBe(false)
  })

  it.each<[string, () => Response]>([
    ['the page in place of the list', () => new Response('<!doctype html>', type('/index.html'))],
    ['another list', () => new Response('{"files":[1]}', type('/offline-files.json'))],
    ['an error', () => new Response('{}', { status: 502 })],
  ])('keeps nothing where the server answers %s', async (_case, answer) => {
    const { caches, first } = setup()
    await expect(fillShell({ caches, entry: first.entry, fetch: async () => answer() })).rejects.toThrow()
    expect(caches.shell().size).toBe(0)
  })

  it.each<[string, () => Response]>([
    ['a page', () => new Response('<!doctype html>', type('/index.html'))],
    [
      'what it was sent on to',
      () => Object.defineProperty(new Response('x', type('/x.js')), 'redirected', { value: true }),
    ],
  ])('takes %s for no file', async (_case, answer) => {
    const { caches, first, server } = setup()
    const fetch = (path: string) => (path === first.entry ? Promise.resolve(answer()) : server.fetch(path))
    await expect(fillShell({ caches, entry: first.entry, fetch })).rejects.toThrow(`No ${first.entry}`)
    expect(caches.shell().has(first.entry)).toBe(false)
  })
})

describe('keepShellOffline', () => {
  const register = vi.fn(async () => undefined)
  const start = ({ connection = {}, locked = false, server = serverOf(release('one')) } = {}) => {
    const caches = fakeCaches()
    vi.stubGlobal('navigator', {
      connection,
      locks: {
        request: (_name: string, _options: unknown, run: (lock: unknown) => Promise<void>) =>
          run(locked ? null : {}),
      },
      serviceWorker: { register },
    })
    vi.stubGlobal('window', { caches, requestIdleCallback: (run: () => void) => run() })
    vi.stubGlobal('document', { querySelector: () => ({ src: `${HOST}/assets/index-one.js` }) })
    vi.stubGlobal('fetch', server.fetch)
    keepShellOffline()
    return caches
  }
  const pass = async () => {
    await vi.advanceTimersByTimeAsync(START_AFTER_MS)
    vi.useRealTimers()
    await new Promise((resolve) => setTimeout(resolve, 20))
  }
  beforeEach(() => {
    vi.useFakeTimers()
    vi.spyOn(console, 'info').mockImplementation(() => undefined)
    register.mockClear()
    auth.value = { token: 't', user: 'alice' }
  })

  it('keeps the app and then has the worker answer with it, a while after the page has loaded', async () => {
    const caches = start()
    expect(caches.shell().size).toBe(0)
    await pass()
    expect(caches.shell().has(SHELL_MARKER)).toBe(true)
    expect(register).toHaveBeenCalledExactlyOnceWith('/sw.js', { scope: '/' })
  })

  it('waits until someone signs in', async () => {
    auth.value = {}
    const caches = start()
    await vi.advanceTimersByTimeAsync(START_AFTER_MS * 2)
    expect(caches.shell().size).toBe(0)
    auth.value = { token: 't', user: 'alice' }
    await pass()
    expect(caches.shell().has(SHELL_MARKER)).toBe(true)
  })

  it.each<[string, Parameters<typeof start>[0]]>([
    ['the browser is to save data', { connection: { saveData: true } }],
    ['another page is at it', { locked: true }],
    ['the server has a newer version', { server: serverOf(release('two')) }],
  ])('does nothing where %s', async (_case, options) => {
    const caches = start(options)
    await pass()
    expect(caches.shell().size).toBe(0)
    expect(register).not.toHaveBeenCalled()
  })

  it('registers no worker while the files are not all there', async () => {
    const server = serverOf(release('one'))
    server.state.away = '/index.html'
    start({ server })
    await pass()
    expect(register).not.toHaveBeenCalled()
  })

  it('does nothing in a browser without service workers', async () => {
    vi.stubGlobal('navigator', {})
    vi.stubGlobal('window', { caches: undefined })
    expect(() => keepShellOffline()).not.toThrow()
  })
})
