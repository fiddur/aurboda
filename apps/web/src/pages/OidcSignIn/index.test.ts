// @vitest-environment jsdom
import { AxiosError, type AxiosResponse } from 'axios'
import { h, render } from 'preact'
import { LocationProvider } from 'preact-iso'
import { act } from 'preact/test-utils'
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'

const mocks = vi.hoisted(() => {
  // Node's own localStorage, which is off, hides the one of jsdom.
  const { jsdom } = globalThis as unknown as { jsdom: { window: Window } }
  vi.stubGlobal('localStorage', jsdom.window.localStorage)
  return {
    apiErrorMessage: (_error: unknown, fallback: string) => fallback,
    auth: { value: { token: 'session', user: 'alice' } },
    completeOidcLink: vi.fn(),
    signOut: vi.fn(),
  }
})
vi.mock('../../state/api', () => mocks)
vi.mock('../../state/auth', () => mocks)
vi.mock('../../state/leave-session', () => mocks)

import { rememberOidcVerifier } from '../../utils/oidc'
import { LinkOidc } from './index'

const refused = (status: number) =>
  new AxiosError('Request failed', 'ERR_BAD_REQUEST', undefined, undefined, { status } as AxiosResponse)

const root = document.createElement('div')
const open = async () => {
  history.replaceState(null, '', '/settings/oidc-link#code=c1')
  act(() => render(h(LocationProvider, null, h(LinkOidc, null)), root))
  await act(async () => void (await new Promise((resolve) => setTimeout(resolve, 5))))
}

beforeEach(() => {
  document.body.append(root)
  rememberOidcVerifier('v1')
})
afterEach(() => {
  render(null, root)
  root.remove()
  vi.clearAllMocks()
})

describe('linking a provider', () => {
  it('leads back here with the code when the session has ended meanwhile', async () => {
    mocks.completeOidcLink.mockRejectedValueOnce(refused(401))
    await open()
    expect(mocks.signOut).toHaveBeenCalledExactlyOnceWith(expect.any(String), true)
    const login = new URL(mocks.signOut.mock.calls[0][0], 'https://aurboda.test')
    expect(login.pathname).toBe('/login')
    expect(login.searchParams.get('next')).toMatch(/^\/settings\/oidc-link.*#.*code=c1/)
  })

  it('says so, and signs nobody out, when it fails for another reason', async () => {
    mocks.completeOidcLink.mockRejectedValueOnce(refused(409))
    await open()
    expect(root.textContent).toContain('The provider could not be linked.')
    expect(mocks.signOut).not.toHaveBeenCalled()
  })
})
