import { describe, expect, test } from 'vitest'

import {
  cancelUrl,
  consentAccess,
  isRegisteredRedirect,
  parseAuthorizeRequest,
  redirectHost,
  scopeLabels,
  websiteHost,
} from './request'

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

  test('reads the scope an app asks for', () => {
    expect(parsed(`${full}&scope=profile+write%3Astatuses`).scope).toBe('profile write:statuses')
    expect(parsed(`${full}&scope=`)).not.toHaveProperty('scope')
  })

  test('takes no response_type but code', () => {
    expect(parsed(`${full}&response_type=code`)).toEqual(parsed(full))
    expect(parseAuthorizeRequest(`${full}&response_type=token`)).toBeNull()
    expect(parseAuthorizeRequest(`${full}&response_type=`)).toBeNull()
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

describe('consentAccess', () => {
  const registered = ['profile' as const, 'read:accounts' as const, 'write:statuses' as const]

  test('is the whole account for an MCP client, whatever scope it asks for', () => {
    expect(consentAccess({}, undefined)).toEqual({ kind: 'account' })
    expect(consentAccess({ scope: 'profile' }, undefined)).toEqual({ kind: 'account' })
  })

  test('is what the app asks for, each thing said once', () => {
    expect(consentAccess({ scope: 'read:accounts profile' }, registered)).toEqual({
      kind: 'app',
      labels: ['See your name and picture'],
    })
  })

  test('is everything the app registered when it names no scope', () => {
    expect(consentAccess({}, registered)).toEqual({
      kind: 'app',
      labels: ['See your name and picture', 'Publish, edit and delete posts as you'],
    })
  })

  test.each([
    ['a scope it did not register', 'profile write:statuses', ['profile' as const]],
    ['a scope that does not exist', 'profile read', registered],
    ['no scope at all', ' ', registered],
  ])('is invalid for an app asking for %s', (_what, scope, scopes) => {
    expect(consentAccess({ scope }, scopes)).toEqual({ kind: 'invalid' })
  })
})

describe('scopeLabels', () => {
  test('is empty for no scopes', () => {
    expect(scopeLabels([])).toEqual([])
  })
})

describe('websiteHost', () => {
  test('is the host alone', () => {
    expect(websiteHost('https://comments.example/about?x=1')).toBe('comments.example')
  })

  test.each([undefined, null, '', 'not a url', 'mailto:someone@example.test'])(
    'is null for %s',
    (website) => {
      expect(websiteHost(website)).toBeNull()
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
