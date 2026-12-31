import { readFileSync } from 'node:fs'
import { runInNewContext } from 'node:vm'
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'

vi.mock('./state/auth', () => ({ auth: {} }))

import { PLAIN_FILES } from '../offline-files-plugin'
import { SHELL_CACHE } from './state/offline-shell'

const source = readFileSync(new URL('../public/sw.js', import.meta.url), 'utf8')
const nginx = readFileSync(new URL('../../../nginx.conf', import.meta.url), 'utf8')

const HOST = 'https://aurboda.example'
const PAGE_WAIT_MS = 6_000

type Shown = { data: unknown; tag: string }
type Handler = (event: object) => void

/** The worker as the browser runs it. Any call that writes to a cache, or opens one, is not there and would throw. */
const setup = (shell: Record<string, string> = {}) => {
  const handlers = new Map<string, Handler>()
  const network = vi.fn<(request: Request) => Promise<Response>>(async () => new Response('from the server'))
  const match = vi.fn(async (file: string | { url: string }, _options: unknown) => {
    const text = shell[typeof file === 'string' ? file : new URL(file.url).pathname]
    return text === undefined ? undefined : new Response(text)
  })
  const showNotification = vi.fn(async (_title: string, _options: Shown) => undefined)
  const openWindow = vi.fn(async () => undefined)
  const claim = vi.fn(async () => undefined)
  const skipWaiting = vi.fn()
  const self = {
    addEventListener: (name: string, handler: Handler) => handlers.set(name, handler),
    clients: { claim, matchAll: async () => [], openWindow },
    location: { origin: HOST },
    registration: { showNotification },
    skipWaiting,
  }
  runInNewContext(source, {
    caches: { match },
    clearTimeout,
    fetch: network,
    Promise,
    self,
    setTimeout,
    URL,
  })
  /** The answer the worker gives; undefined where it leaves the request to the browser. */
  const ask = (path: string, options: Partial<Record<'cache' | 'method' | 'mode', string>> = {}) => {
    const request = {
      cache: 'default',
      method: 'GET',
      mode: 'cors',
      ...options,
      url: new URL(path, HOST).href,
    }
    let answer: Promise<Response> | undefined
    handlers.get('fetch')!({ request, respondWith: (given: Promise<Response>) => (answer = given) })
    return answer
  }
  const open = (path: string) => ask(path, { mode: 'navigate' })
  const fire = async (name: string, event: object = {}) => {
    const waits: Promise<unknown>[] = []
    handlers.get(name)!({ ...event, waitUntil: (wait: Promise<unknown>) => waits.push(wait) })
    await Promise.all(waits)
  }
  return { ask, claim, fire, match, network, open, openWindow, showNotification, skipWaiting }
}

const WHOLE = { '/assets/index-1.js': 'kept code', '/config.js': 'kept config', '/index.html': 'kept page' }
const text = async (answer: Promise<Response> | undefined) => (await answer)?.text()
const never = () => new Promise<Response>(() => undefined)
const away = () => Promise.reject(new TypeError('Failed to fetch'))
const gateway = (status: number) => async () => new Response('Bad gateway', { status })

beforeEach(() => void vi.useFakeTimers())
afterEach(() => void vi.useRealTimers())

describe('a page', () => {
  it('comes from the server while that answers, whatever it answers, and the cache is not looked at', async () => {
    const { match, network, open } = setup(WHOLE)
    expect(await text(open('/goals?embed=1'))).toBe('from the server')
    for (const status of [401, 404, 500]) {
      network.mockResolvedValueOnce(new Response('an error', { status }))
      expect(await text(open('/goals'))).toBe('an error')
    }
    // The browser follows a redirect itself.
    const redirect = { status: 0, type: 'opaqueredirect' } as Response
    network.mockResolvedValueOnce(redirect)
    expect(await open('/goals')).toBe(redirect)
    expect(match).not.toHaveBeenCalled()
    expect(network).toHaveBeenCalledTimes(5)
  })

  it.each([
    ['gives no answer', away],
    ['is away behind a gateway: 502', gateway(502)],
    ['is away behind a gateway: 503', gateway(503)],
    ['is away behind a gateway: 504', gateway(504)],
  ])('is the kept one when the server %s', async (_case, answer) => {
    const { match, network, open } = setup(WHOLE)
    network.mockImplementation(answer)
    expect(await text(open('/goals'))).toBe('kept page')
    expect(match).toHaveBeenCalledExactlyOnceWith('/index.html', { cacheName: SHELL_CACHE, ignoreVary: true })
  })

  it('is the kept one when the server is silent for a while, and not a moment before', async () => {
    const { network, open } = setup(WHOLE)
    network.mockImplementation(never)
    const answered = vi.fn()
    const answer = open('/')
    void answer!.then(answered)
    await vi.advanceTimersByTimeAsync(PAGE_WAIT_MS - 1)
    expect(answered).not.toHaveBeenCalled()
    await vi.advanceTimersByTimeAsync(1)
    expect(await text(answer)).toBe('kept page')
  })

  it('comes from a server that is slow, but not that slow', async () => {
    const { match, network, open } = setup(WHOLE)
    network.mockImplementation(
      () => new Promise((resolve) => setTimeout(() => resolve(new Response('late')), PAGE_WAIT_MS - 1)),
    )
    const answer = open('/')
    await vi.advanceTimersByTimeAsync(PAGE_WAIT_MS * 2)
    expect(await text(answer)).toBe('late')
    expect(match).not.toHaveBeenCalled()
  })

  describe.each<[string, (match: ReturnType<typeof setup>['match']) => void]>([
    ['nothing is kept', () => undefined],
    ['the cache does not work', (match) => match.mockRejectedValue(new Error('No storage'))],
  ])('where %s', (_case, prepare) => {
    const bare = () => {
      const all = setup()
      prepare(all.match)
      return all
    }

    it('fails as it would have', async () => {
      const { network, open } = bare()
      network.mockImplementation(away)
      await expect(open('/goals')).rejects.toThrow('Failed to fetch')
      network.mockImplementation(gateway(502))
      const answer = await open('/goals')
      expect(answer?.status).toBe(502)
      expect(await answer?.text()).toBe('Bad gateway')
    })

    it('is waited for as long as it takes', async () => {
      const { network, open } = bare()
      network.mockImplementation(
        () => new Promise((resolve) => setTimeout(() => resolve(new Response('late')), PAGE_WAIT_MS * 5)),
      )
      const answer = open('/goals')
      await vi.advanceTimersByTimeAsync(PAGE_WAIT_MS * 5)
      expect(await text(answer)).toBe('late')
    })
  })

  it.each([
    '/',
    '/activity-type/bench/item/reps/1.5',
    '/blog',
    '/help',
    '/login',
    '/media/artist/will.i.am',
    '/recover-request',
    '/routes',
    '/u/alice/posts/1',
  ])('is what %s is', async (path) => {
    const { network, open } = setup(WHOLE)
    network.mockImplementation(away)
    expect(await text(open(path))).toBe('kept page')
  })
})

/** Every path that nginx.conf hands to the backend or answers with a file, as something under it. */
const BACKEND_PAGES = ['/', '/blog', '/u/', '^/(help|changelog|privacy|terms)$']
const otherPaths = [...nginx.matchAll(/^\s*location\s+(?:(=|~|\^~)\s+)?(\S+)\s*\{/gm)]
  .filter(([, kind, path]) => !BACKEND_PAGES.includes(path!) && !(kind === '~' && path!.startsWith('^/api/')))
  .map(([, kind, path]) => (kind === '=' || !path!.endsWith('/') ? path! : `${path}something`))

describe('what the worker leaves alone', () => {
  it('knows the paths of nginx.conf', () => {
    expect(otherPaths).toEqual(
      expect.arrayContaining(['/api/something', '/authorize', '/mcp', '/users/something']),
    )
    expect(otherPaths.length).toBeGreaterThan(20)
  })

  it.each([
    ...otherPaths,
    '/apispec/',
    '/u/alice/avatar.png',
    '/favicon.ico',
    '/api/auth/oidc/callback?code=1',
  ])('is opening %s', (path) => {
    const { match, network, open } = setup(WHOLE)
    expect(open(path)).toBeUndefined()
    expect(network).not.toHaveBeenCalled()
    expect(match).not.toHaveBeenCalled()
  })

  it.each([
    '/authorize_interaction',
    '/confirm/oidc',
    '/login/oidc',
    '/oauth/authorize',
    '/recover',
    '/settings/oidc-link',
    '/signup/oidc',
    '/verify-email',
  ])('is %s, whose link or code works once', (path) => {
    expect(setup(WHOLE).open(`${path}?code=1`)).toBeUndefined()
  })

  it.each<[string, string, object]>([
    ['the API', '/api/user/settings', {}],
    ['a file it does not know', '/sounds/timer/bell.mp3', {}],
    ['the list of files', '/offline-files.json', {}],
    ['itself', '/sw.js', {}],
    ['the page for the cache', '/index.html', { cache: 'no-store' }],
    ['a file for the cache', '/config.js', { cache: 'no-store' }],
    ['another site', 'https://tiles.example/assets/1.js', {}],
    ['another site’s page', 'https://tiles.example/', { mode: 'navigate' }],
    ['a form that is sent', '/goals', { method: 'POST', mode: 'navigate' }],
    ['a HEAD', '/assets/index-1.js', { method: 'HEAD' }],
  ])('is %s', (_what, path, options) => {
    const { ask, match, network } = setup(WHOLE)
    expect(ask(path, options)).toBeUndefined()
    expect(network).not.toHaveBeenCalled()
    expect(match).not.toHaveBeenCalled()
  })
})

describe('the files of the app', () => {
  it('come from the cache where their name says what is in them', async () => {
    const { ask, network } = setup(WHOLE)
    expect(await text(ask('/assets/index-1.js'))).toBe('kept code')
    expect(network).not.toHaveBeenCalled()
  })

  it('come from the server where they are not kept, or the cache does not work', async () => {
    const { ask, match, network } = setup(WHOLE)
    expect(await text(ask('/assets/index-2.js'))).toBe('from the server')
    match.mockRejectedValue(new Error('No storage'))
    expect(await text(ask('/assets/index-1.js'))).toBe('from the server')
    network.mockImplementation(away)
    await expect(ask('/assets/index-1.js')).rejects.toThrow('Failed to fetch')
  })

  it('are the same outside /assets/ as those that are kept', async () => {
    const { ask, network } = setup(Object.fromEntries(PLAIN_FILES.map((path) => [path, `kept ${path}`])))
    network.mockImplementation(away)
    for (const path of PLAIN_FILES) expect(await text(ask(path))).toBe(`kept ${path}`)
    expect(source.match(/const PLAIN_FILES = \[([^\]]*)\]/)![1]!.match(/'[^']+'/g)).toHaveLength(
      PLAIN_FILES.length,
    )
  })

  it('come from the server first outside /assets/, and from the cache when that is away or silent', async () => {
    const { ask, network } = setup(WHOLE)
    expect(await text(ask('/config.js'))).toBe('from the server')
    network.mockImplementation(gateway(503))
    expect(await text(ask('/config.js'))).toBe('kept config')
    network.mockImplementation(never)
    const answer = ask('/config.js')
    await vi.advanceTimersByTimeAsync(2_000)
    expect(await text(answer)).toBe('kept config')
    network.mockImplementation(away)
    await expect(ask('/logo.svg')).rejects.toThrow('Failed to fetch')
  })
})

describe('the worker itself', () => {
  it('takes over at once, without navigation preload', async () => {
    const { claim, fire, skipWaiting } = setup()
    await fire('install')
    await fire('activate')
    expect(skipWaiting).toHaveBeenCalledOnce()
    expect(claim).toHaveBeenCalledOnce()
  })

  it('still shows a push, and opens its link', async () => {
    const { fire, openWindow, showNotification } = setup()
    const id = '11111111-1111-4111-8111-111111111111'
    await fire('push', { data: { json: () => ({ id, link: '/goals', title: 'Goal reached' }) } })
    const [title, options] = showNotification.mock.calls[0]!
    expect([title, options.tag]).toEqual(['Goal reached', id])
    await fire('notificationclick', { notification: { close: () => undefined, data: options.data } })
    expect(openWindow).toHaveBeenCalledExactlyOnceWith(`${HOST}/goals?notification_read=${id}`)
  })
})
