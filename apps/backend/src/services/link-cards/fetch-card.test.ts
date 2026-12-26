import { createServer } from 'node:http'
import { describe, expect, test, vi } from 'vitest'

import { createGuardedFetch, type GuardedFetch } from '../guarded-fetch.ts'
import { SafeFetchError } from '../safe-fetch.ts'
import { fetchLinkCard } from './fetch-card.ts'

const START = 'https://site.example/start'

const page = (html = '<title>Cake</title>', init: ResponseInit = {}) =>
  new Response(html, { headers: { 'content-type': 'text/html' }, ...init })
const redirect = (location: string | null, status = 302) =>
  new Response(null, { headers: location == null ? {} : { location }, status })

const answering = (answers: Record<string, () => Response>) =>
  vi.fn<GuardedFetch>(async (url) => {
    const answer = answers[String(url)]
    if (!answer) throw new Error(`Unexpected fetch of ${String(url)}`)
    return answer()
  })

const statusOf = async (response: Response) =>
  (await fetchLinkCard(START, { fetch: async () => response })).status

describe('fetchLinkCard', () => {
  test('reads the page, sending only the Accept and User-Agent headers', async () => {
    const fetch = answering({
      [START]: () => page('<title>Cake</title><meta name="description" content="d">'),
    })
    expect(await fetchLinkCard(START, { fetch })).toEqual({
      description: 'd',
      image_height: null,
      image_url: null,
      image_width: null,
      site_name: null,
      status: 'card',
      title: 'Cake',
    })
    expect(fetch.mock.calls).toEqual([
      [
        START,
        {
          headers: {
            Accept: 'text/html,application/xhtml+xml',
            'User-Agent': 'Aurboda/1.0 (+https://aurboda.net; link preview)',
          },
        },
      ],
    ])
  })

  test.each([301, 302, 303, 307, 308])(
    'follows a %i, and resolves against where it ended',
    async (status) => {
      const fetch = answering({
        'https://other.example/r/cake': () =>
          page('<title>Cake</title><meta property="og:image" content="a.jpg">'),
        'https://site.example/next': () => redirect('https://other.example/r/cake', status),
        [START]: () => redirect('/next', status),
      })
      expect(await fetchLinkCard(START, { fetch })).toMatchObject({
        image_url: 'https://other.example/r/a.jpg',
        status: 'card',
      })
    },
  )

  test('follows three redirects and refuses a fourth', async () => {
    const chain = (length: number) =>
      answering({
        ...Object.fromEntries(
          Array.from({ length }, (_, i) => [
            i === 0 ? START : `https://site.example/${i}`,
            () => redirect(`/${i + 1}`),
          ]),
        ),
        [`https://site.example/${length}`]: () => page(),
      })
    expect((await fetchLinkCard(START, { fetch: chain(3) })).status).toBe('card')
    const four = chain(4)
    expect((await fetchLinkCard(START, { fetch: four })).status).toBe('none')
    expect(four).toHaveBeenCalledTimes(4)
  })

  test('a redirect without a usable address has no card', async () => {
    expect(await statusOf(redirect(null))).toBe('none')
    expect(await statusOf(redirect('https://'))).toBe('none')
  })

  test.each([
    [404, 'none'],
    [403, 'none'],
    [410, 'none'],
    [206, 'none'],
    [429, 'failed'],
    [500, 'failed'],
    [503, 'failed'],
  ])('a %i is %s', async (status, expected) => {
    expect(await statusOf(page(undefined, { status }))).toBe(expected)
  })

  test.each([
    ['text/html; charset=utf-8', 'card'],
    ['Application/XHTML+XML', 'card'],
    ['application/pdf', 'none'],
    ['text/plain', 'none'],
  ])('content of type %s is %s', async (type, expected) => {
    expect(await statusOf(page(undefined, { headers: { 'content-type': type } }))).toBe(expected)
  })

  test('has no card for a compressed page, one without a type, and one without a title', async () => {
    const compressed = { 'content-encoding': 'gzip', 'content-type': 'text/html' }
    expect(await statusOf(page(undefined, { headers: compressed }))).toBe('none')
    expect(await statusOf(new Response(new TextEncoder().encode('<title>x</title>')))).toBe('none')
    expect(await statusOf(page('<p>x</p>'))).toBe('none')
  })

  const failingWith = async (error: Error) =>
    (await fetchLinkCard(START, { fetch: () => Promise.reject(error) })).status

  test('a refused address has no card', async () => {
    expect(await failingWith(new SafeFetchError('no', 'private_address'))).toBe('none')
    expect(await failingWith(new SafeFetchError('no', 'unsupported_scheme'))).toBe('none')
    const fetch: GuardedFetch = async (url) => {
      if (String(url).startsWith('http:')) throw new SafeFetchError('no', 'unsupported_scheme')
      return redirect('http://site.example/plain')
    }
    expect(await fetchLinkCard(START, { fetch })).toEqual({ status: 'none' })
  })

  test('a status no page should answer with has no card, and is not asked again in an hour', async () => {
    const server = createServer((_req, res) => res.writeHead(999, 'Request denied').end('no'))
    await new Promise<void>((resolve) => server.listen(0, '127.0.0.1', resolve))
    const address = server.address()
    const port = address && typeof address !== 'string' ? address.port : 0
    try {
      const fetch = createGuardedFetch({ allowInsecure: true, truncate: true })
      expect(await fetchLinkCard(`http://127.0.0.1:${port}/`, { fetch })).toEqual({ status: 'none' })
    } finally {
      server.closeAllConnections()
      await new Promise<void>((resolve) => server.close(() => resolve()))
    }
  })

  test('an unresolved name, a timeout and a network error are failures to retry', async () => {
    expect(await failingWith(new SafeFetchError('no', 'dns'))).toBe('failed')
    expect(await failingWith(new Error('timed out'))).toBe('failed')
    expect(await failingWith(Object.assign(new Error('reset'), { code: 'ECONNRESET' }))).toBe('failed')
  })
})
