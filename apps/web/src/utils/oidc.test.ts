// @vitest-environment jsdom
import type { OidcLink } from '@aurboda/api-spec'

import { describe, expect, test } from 'vitest'

import {
  authPageHref,
  codeFromHash,
  headerAuthHrefs,
  internalPath,
  isHttpUrl,
  isLastLoginMethod,
  isUnauthorized,
  linkPageForRetry,
  linkPlace,
  loginNext,
  loginReturningTo,
  nextFromQuery,
  oidcErrorMessage,
  parseEmailDomains,
  rememberLoginNext,
  rememberOidcVerifier,
  takeLoginNext,
  takeOidcVerifier,
  unlinkedProviders,
} from './oidc'

describe('oidcErrorMessage', () => {
  test('a message per code, the generic one for an unknown code, none without', () => {
    expect(oidcErrorMessage('not_linked')).toContain('Settings')
    expect(oidcErrorMessage('bogus')).toBe(oidcErrorMessage('failed'))
    expect(oidcErrorMessage(undefined)).toBeNull()
  })

  test('the generic one for a word that every object knows', () => {
    for (const code of ['constructor', '__proto__', 'toString']) {
      expect(oidcErrorMessage(code)).toBe(oidcErrorMessage('failed'))
    }
  })
})

describe('codeFromHash', () => {
  test('reads the code from the fragment', () => {
    expect(codeFromHash('#code=abc-123_x')).toBe('abc-123_x')
    expect(codeFromHash('#code=a%2Bb')).toBe('a+b')
    expect(codeFromHash('')).toBeNull()
    expect(codeFromHash('#other=1')).toBeNull()
  })
})

describe('unlinkedProviders and isLastLoginMethod', () => {
  test('offers only providers not linked yet', () => {
    const providers = [
      { allow_signup: false, display_name: 'Google', id: 'google', preset: 'google' as const },
      { allow_signup: false, display_name: 'Work', id: 'work', preset: null },
    ]
    const links = [
      {
        created_at: '2026-11-16T10:00:00Z',
        email: null,
        id: '1',
        last_login_at: null,
        provider_display_name: 'Google',
        provider_enabled: true,
        provider_id: 'google',
      },
    ]
    expect(unlinkedProviders(providers, links).map((p) => p.id)).toEqual(['work'])
  })

  test('the last method cannot go', () => {
    const on = { provider_enabled: true }
    expect(isLastLoginMethod(on, 1)).toBe(true)
    expect(isLastLoginMethod(on, 2)).toBe(false)
    const off = { provider_enabled: false }
    expect(isLastLoginMethod(off, 1)).toBe(false)
    expect(isLastLoginMethod(off, 0)).toBe(true)
  })

  test('a link from a server that does not say whether its provider is on counts', () => {
    expect(isLastLoginMethod({} as Pick<OidcLink, 'provider_enabled'>, 1)).toBe(true)
  })
})

describe('parseEmailDomains', () => {
  test('splits, lowercases, drops a leading @ and duplicates', () => {
    expect(parseEmailDomains('Example.com, @corp.example.com\nexample.com  ')).toEqual([
      'example.com',
      'corp.example.com',
    ])
    expect(parseEmailDomains('  ')).toEqual([])
  })
})

const memoryStorage = () => {
  const items = new Map<string, string>()
  return {
    getItem: (key: string) => items.get(key) ?? null,
    items,
    removeItem: (key: string) => void items.delete(key),
    setItem: (key: string, value: string) => void items.set(key, value),
  }
}

describe('rememberOidcVerifier and takeOidcVerifier', () => {
  test('the verifier is taken once', () => {
    const storage = memoryStorage()
    rememberOidcVerifier('v1', storage)
    rememberOidcVerifier('v2', storage)
    expect(takeOidcVerifier(storage)).toBe('v2')
    expect(takeOidcVerifier(storage)).toBeNull()
    expect(storage.items.size).toBe(0)
  })

  test('no storage, or storage that throws, means no verifier and no error', () => {
    const throwing = {
      getItem: () => {
        throw new Error('blocked')
      },
      removeItem: () => {
        throw new Error('blocked')
      },
      setItem: () => {
        throw new Error('blocked')
      },
    }
    expect(() => rememberOidcVerifier('v', throwing)).not.toThrow()
    expect(takeOidcVerifier(throwing)).toBeNull()
    rememberOidcVerifier('v', null)
    expect(takeOidcVerifier(null)).toBeNull()
  })
})

describe('rememberLoginNext and takeLoginNext', () => {
  test('the path is taken once', () => {
    const storage = memoryStorage()
    rememberLoginNext('/oauth/authorize?client_id=c', storage)
    expect(takeLoginNext(storage)).toBe('/oauth/authorize?client_id=c')
    expect(takeLoginNext(storage)).toBeNull()
    expect(storage.items.size).toBe(0)
  })

  test('looking at the path keeps it', () => {
    const storage = memoryStorage()
    rememberLoginNext('/settings?tab=2', storage)
    expect(loginNext(storage)).toBe('/settings?tab=2')
    expect(takeLoginNext(storage)).toBe('/settings?tab=2')
    expect(loginNext(storage)).toBeNull()
  })

  test('the default path clears an older one', () => {
    const storage = memoryStorage()
    rememberLoginNext('/oauth/authorize?client_id=c', storage)
    rememberLoginNext('/', storage)
    expect(takeLoginNext(storage)).toBeNull()
  })

  test('only an internal path comes back', () => {
    for (const stored of ['//evil.test/x', '/\\evil.test/x', 'https://evil.test/', 'relative']) {
      const storage = memoryStorage()
      storage.setItem('aurboda_login_next', stored)
      expect(takeLoginNext(storage)).toBeNull()
      expect(storage.items.size).toBe(0)
    }
  })

  test('no storage, or storage that throws, means nothing remembered and no error', () => {
    const throwing = {
      getItem: () => {
        throw new Error('blocked')
      },
      removeItem: () => {
        throw new Error('blocked')
      },
      setItem: () => {
        throw new Error('blocked')
      },
    }
    expect(() => rememberLoginNext('/x', throwing)).not.toThrow()
    expect(takeLoginNext(throwing)).toBeNull()
    expect(takeLoginNext(null)).toBeNull()
  })
})

describe('loginReturningTo', () => {
  test('carries the path, query and the fragment with the link code through the login', () => {
    const href = loginReturningTo({ hash: '#code=abc', pathname: '/settings/oidc-link', search: '?x=1' })
    expect(href).toBe('/login?next=%2Fsettings%2Foidc-link%3Fx%3D1%23code%3Dabc')
    expect(new URL(href, 'https://example.org').searchParams.get('next')).toBe(
      '/settings/oidc-link?x=1#code=abc',
    )
  })
})

describe('internalPath', () => {
  test.each(['/', '/settings', '/settings?tab=2&next=//elsewhere.test#tokens', '/a//b', '/goals?q=a\\b'])(
    'keeps %j as it is',
    (path) => {
      expect(internalPath(path)).toBe(path)
    },
  )

  test.each([
    '//evil.test/x',
    '/\\evil.test/x',
    '/\t/evil.test/x',
    '/\n/evil.test/x',
    '/\r\\evil.test/x',
    '//',
    'https://evil.test/',
    'javascript:alert(1)',
    'relative',
    '',
    null,
    undefined,
  ])('takes nothing that leads elsewhere: %j', (path) => {
    expect(internalPath(path)).toBeNull()
  })
})

describe('nextFromQuery and authPageHref', () => {
  const consent = '/oauth/authorize?client_id=c&redirect_uri=https%3A%2F%2Fclient.test%2Fcb&state=s'

  test('an internal next is kept, anything else goes to the start page', () => {
    expect(nextFromQuery(consent)).toBe(consent)
    for (const next of [undefined, '', '//evil.test/x', 'https://evil.test/', 'relative']) {
      expect(nextFromQuery(next)).toBe('/')
    }
  })

  test('a next that is the login or the sign-up page itself goes to the start page', () => {
    for (const next of ['/login', '/login/', '/login?next=%2Fjournal', '/signup', '/signup#x']) {
      expect(nextFromQuery(next)).toBe('/')
    }
    for (const next of ['/login/oidc?code=c', '/logins', '/settings?from=/login']) {
      expect(nextFromQuery(next)).toBe(next)
    }
  })

  test('the sign-up link carries next, and sign-up goes on to it', () => {
    const href = authPageHref('/signup', consent)
    expect(href).toBe(`/signup?next=${encodeURIComponent(consent)}`)
    const query = new URL(href, 'https://example.org').searchParams
    expect(nextFromQuery(query.get('next') ?? undefined)).toBe(consent)
  })

  test('the way back to login keeps next too', () => {
    const href = authPageHref('/login', consent)
    expect(new URL(href, 'https://example.org').pathname).toBe('/login')
    expect(new URL(href, 'https://example.org').searchParams.get('next')).toBe(consent)
  })

  test('the start page needs no next', () => {
    expect(authPageHref('/signup', '/')).toBe('/signup')
    expect(authPageHref('/login', '/')).toBe('/login')
  })
})

describe('headerAuthHrefs', () => {
  const consent = '/oauth/authorize?client_id=c&redirect_uri=https%3A%2F%2Fclient.test%2Fcb&state=s'

  test('with a consent next both links carry it, encoded once', () => {
    const { login, signup } = headerAuthHrefs(consent)
    expect(login).toBe(`/login?next=${encodeURIComponent(consent)}`)
    expect(signup).toBe(`/signup?next=${encodeURIComponent(consent)}`)
    expect(new URL(signup, 'https://example.org').searchParams.get('next')).toBe(consent)
  })

  test('without a next, or with an external one, they are bare', () => {
    for (const next of [undefined, '', '//evil.test/x', 'https://evil.test/']) {
      expect(headerAuthHrefs(next)).toEqual({ login: '/login', signup: '/signup' })
    }
  })
})

describe('isUnauthorized', () => {
  test('only an HTTP 401 from the API', () => {
    expect(isUnauthorized({ isAxiosError: true, response: { status: 401 } })).toBe(true)
    expect(isUnauthorized({ isAxiosError: true, response: { status: 400 } })).toBe(false)
    expect(isUnauthorized({ isAxiosError: true })).toBe(false)
    expect(isUnauthorized(new Error('network'))).toBe(false)
  })
})

describe('linkPageForRetry', () => {
  test('puts the code back in the fragment and the verifier back in storage', () => {
    const items = new Map<string, string>()
    const storage = {
      getItem: (key: string) => items.get(key) ?? null,
      removeItem: (key: string) => void items.delete(key),
      setItem: (key: string, value: string) => void items.set(key, value),
    }
    const url = linkPageForRetry('a+b', 'v1', { pathname: '/settings/oidc-link', search: '?x=1' }, storage)
    expect(url).toBe('/settings/oidc-link?x=1#code=a%2Bb')
    expect(codeFromHash(new URL(url, 'https://example.org').hash)).toBe('a+b')
    expect(takeOidcVerifier(storage)).toBe('v1')
    expect(loginReturningTo(new URL(url, 'https://example.org'))).toBe(
      '/login?next=%2Fsettings%2Foidc-link%3Fx%3D1%23code%3Da%252Bb',
    )
  })
})

describe('linkPlace', () => {
  const inApp = { appCanLink: true, appUser: 'alice', embedded: true, user: 'alice' }

  test('is the page in a browser, and the app in the app', () => {
    expect(linkPlace({ appCanLink: false, appUser: undefined, embedded: false, user: 'alice' })).toEqual({
      way: 'page',
    })
    expect(linkPlace(inApp)).toEqual({ way: 'app' })
  })

  test('is nowhere in an app that cannot link', () => {
    expect(linkPlace({ ...inApp, appCanLink: false })).toMatchObject({
      reason: expect.stringContaining('open Aurboda in a browser'),
      way: 'none',
    })
  })

  test.each(['bob', undefined])('is nowhere while the app is signed in as %s', (appUser) => {
    expect(linkPlace({ ...inApp, appUser })).toMatchObject({
      reason: expect.stringContaining('signed in as alice'),
      way: 'none',
    })
  })
})

describe('isHttpUrl', () => {
  test('takes http and https only', () => {
    expect(isHttpUrl('https://idp.example/authorize?x=1')).toBe(true)
    expect(isHttpUrl('http://localhost:8080/auth')).toBe(true)
    expect(isHttpUrl('javascript:alert(document.cookie)')).toBe(false)
    expect(isHttpUrl('JavaScript:alert(1)')).toBe(false)
    expect(isHttpUrl('data:text/html,<script>x</script>')).toBe(false)
    expect(isHttpUrl('/relative')).toBe(false)
    expect(isHttpUrl('')).toBe(false)
  })
})
