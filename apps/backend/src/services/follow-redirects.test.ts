import { describe, expect, test, vi } from 'vitest'

import type { GuardedFetch } from './guarded-fetch.ts'

import { fetchFollowingRedirects } from './follow-redirects.ts'
import { SafeFetchError } from './safe-fetch.ts'

const START = 'https://site.example/start'

const redirect = (location: string | null, status = 302) =>
  new Response(null, { headers: location == null ? {} : { location }, status })

const answering = (answers: Record<string, () => Response>) =>
  vi.fn<GuardedFetch>(async (url) => {
    const answer = answers[String(url)]
    if (!answer) throw new SafeFetchError('Refused', 'private_address')
    return answer()
  })

describe('fetchFollowingRedirects', () => {
  test('answers a page that does not redirect, sending the headers', async () => {
    const fetch = answering({ [START]: () => new Response('page') })
    const result = await fetchFollowingRedirects(START, { fetch, headers: { Accept: 'text/html' } })
    expect(result?.url).toBe(START)
    expect(await result?.response.text()).toBe('page')
    expect(fetch.mock.calls).toEqual([[START, { headers: { Accept: 'text/html' } }]])
  })

  test('follows a relative and an absolute Location and says where it ended', async () => {
    const fetch = answering({
      'https://other.example/b': () => new Response('page'),
      'https://site.example/a': () => redirect('https://other.example/b', 301),
      [START]: () => redirect('/a'),
    })
    expect((await fetchFollowingRedirects(START, { fetch }))?.url).toBe('https://other.example/b')
  })

  test('null for a redirect that names no address', async () => {
    expect(await fetchFollowingRedirects(START, { fetch: async () => redirect(null) })).toBeNull()
    expect(await fetchFollowingRedirects(START, { fetch: async () => redirect('https://') })).toBeNull()
  })

  test('gives up after three redirects, or after maxRedirects', async () => {
    const fetch = vi.fn<GuardedFetch>(async () => redirect('/again'))
    expect(await fetchFollowingRedirects(START, { fetch })).toBeNull()
    expect(fetch).toHaveBeenCalledTimes(4)
    fetch.mockClear()
    expect(await fetchFollowingRedirects(START, { fetch, maxRedirects: 1 })).toBeNull()
    expect(fetch).toHaveBeenCalledTimes(2)
  })

  test('passes on what fetch throws, also at a later hop', async () => {
    const fetch = answering({ [START]: () => redirect('https://10.0.0.1/') })
    await expect(fetchFollowingRedirects(START, { fetch })).rejects.toBeInstanceOf(SafeFetchError)
  })
})
