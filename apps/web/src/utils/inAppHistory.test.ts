import { describe, expect, it } from 'vitest'

import { canGoBackInApp, visitsAfterPop, visitsAfterRoute } from './inAppHistory'

describe('visitsAfterRoute', () => {
  it('starts with the page the app loaded on', () => {
    expect(visitsAfterRoute([], '/meals', false)).toEqual(['/meals'])
  })

  it('appends a new page and replaces a replaced one', () => {
    expect(visitsAfterRoute(['/meals'], '/meals/m1', true)).toEqual(['/meals', '/meals/m1'])
    expect(visitsAfterRoute(['/meals', '/meals/m1'], '/meals/m2', false)).toEqual(['/meals', '/meals/m2'])
  })

  it('keeps the list when the page is the current one, whatever the hash', () => {
    expect(visitsAfterRoute(['/', '/settings'], '/settings#menu', true)).toEqual(['/', '/settings'])
  })
})

describe('visitsAfterPop', () => {
  it('drops the last page on a step back', () => {
    expect(visitsAfterPop(['/', '/meals', '/meals/m1'], '/meals')).toEqual(['/', '/meals'])
  })

  it('knows nothing but the page after any other step', () => {
    expect(visitsAfterPop(['/', '/meals', '/meals/m1'], '/')).toEqual(['/'])
    expect(visitsAfterPop(['/meals'], '/meals/m1')).toEqual(['/meals/m1'])
  })
})

describe('canGoBackInApp with the Navigation API', () => {
  const origin = 'https://aurboda.test'
  const windowAt = (index: number, urls: (string | null)[]) => ({
    location: { origin } as Location,
    navigation: { currentEntry: { index }, entries: () => urls.map((url) => ({ url })) },
  })

  it('is true when the entry before is a page of the app', () => {
    expect(canGoBackInApp(windowAt(1, [`${origin}/meals`, `${origin}/meals/m1`]))).toBe(true)
    expect(canGoBackInApp(windowAt(1, [`${origin}/`, `${origin}/meals`]))).toBe(true)
    expect(canGoBackInApp(windowAt(1, [`${origin}/recipe-sites?x=/login`, `${origin}/meals`]))).toBe(true)
  })

  it('is false on the first entry, also with entries ahead', () => {
    expect(canGoBackInApp(windowAt(0, [`${origin}/meals`, `${origin}/meals/m1`]))).toBe(false)
  })

  it.each([
    '/login',
    '/login?next=%2Fmeals',
    '/login/oidc',
    '/signup',
    '/oauth/authorize?x=1',
    '/confirm/oidc',
    '/recover#token',
    '/recover-request',
    '/verify-email',
    '/api/docs',
  ])('is false when the entry before is %s', (path) => {
    expect(canGoBackInApp(windowAt(1, [origin + path, `${origin}/meals`]))).toBe(false)
  })

  it('is false when the entry before is hidden or of another site', () => {
    expect(canGoBackInApp(windowAt(1, [null, `${origin}/meals`]))).toBe(false)
    expect(canGoBackInApp(windowAt(1, ['https://aurboda.test.example/', `${origin}/meals`]))).toBe(false)
  })
})
