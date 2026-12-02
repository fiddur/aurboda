import { describe, expect, test } from 'vitest'

import { cancelUrl, isRegisteredRedirect, parseAuthorizeRequest, redirectHost } from './request'

const full =
  '?client_id=aur_c&redirect_uri=https%3A%2F%2Fclient.test%2Fcb%3Fkeep%3D1&code_challenge=ch&code_challenge_method=S256&state=st'

const parsed = (search: string) => {
  const request = parseAuthorizeRequest(search)
  if (!request) throw new Error(`not a request: ${search}`)
  return request
}

describe('parseAuthorizeRequest', () => {
  test('reads the five OAuth parameters', () => {
    expect(parseAuthorizeRequest(full)).toEqual({
      client_id: 'aur_c',
      code_challenge: 'ch',
      code_challenge_method: 'S256',
      redirect_uri: 'https://client.test/cb?keep=1',
      state: 'st',
    })
  })

  test('leaves state out when there is none', () => {
    expect(parseAuthorizeRequest(full.replace('&state=st', ''))).not.toHaveProperty('state')
  })

  test.each(['client_id', 'redirect_uri', 'code_challenge', 'code_challenge_method'])(
    'is null without %s',
    (name) => {
      const params = new URLSearchParams(full)
      params.delete(name)
      expect(parseAuthorizeRequest(`?${params}`)).toBeNull()
      params.set(name, '')
      expect(parseAuthorizeRequest(`?${params}`)).toBeNull()
    },
  )
})

describe('redirectHost', () => {
  test('is the host the browser returns to', () => {
    expect(redirectHost('https://claude.ai/api/mcp/auth_callback')).toBe('claude.ai')
    expect(redirectHost('http://localhost:6274/cb')).toBe('localhost:6274')
  })

  test('is the whole URI when it has no host', () => {
    expect(redirectHost('myapp:/oauth/callback')).toBe('myapp:/oauth/callback')
    expect(redirectHost('not a url')).toBe('not a url')
  })
})

describe('isRegisteredRedirect', () => {
  const request = parsed(full)

  test('holds only for a redirect URI the client registered', () => {
    expect(isRegisteredRedirect(request, ['https://client.test/cb?keep=1'])).toBe(true)
    expect(isRegisteredRedirect(request, ['https://client.test/cb'])).toBe(false)
    expect(isRegisteredRedirect(request, [])).toBe(false)
  })

  test('does not hold for a registered URI the browser would run as script', () => {
    const script = 'javascript://client.test/%0aalert(1)'
    expect(isRegisteredRedirect({ ...request, redirect_uri: script }, [script])).toBe(false)
  })

  test('holds for a registered app scheme', () => {
    const app = 'cursor://anysphere.cursor-mcp/oauth/callback'
    expect(isRegisteredRedirect({ ...request, redirect_uri: app }, [app])).toBe(true)
  })
})

describe('cancelUrl', () => {
  test('tells the client the user declined, keeping its own query and the state', () => {
    const url = new URL(cancelUrl(parsed(full)))
    expect(`${url.origin}${url.pathname}`).toBe('https://client.test/cb')
    expect(Object.fromEntries(url.searchParams)).toEqual({ error: 'access_denied', keep: '1', state: 'st' })
  })

  test('adds no state when the request had none', () => {
    const url = new URL(cancelUrl(parsed(full.replace('&state=st', ''))))
    expect(url.searchParams.has('state')).toBe(false)
  })
})
