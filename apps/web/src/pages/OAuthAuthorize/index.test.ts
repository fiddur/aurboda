// @vitest-environment jsdom
import type { OAuthClientInfoResponse } from '@aurboda/api-spec'

import { QueryClient, QueryClientProvider } from '@tanstack/react-query'
import { AxiosError, type AxiosResponse } from 'axios'
import { h, render } from 'preact'
import { act } from 'preact/test-utils'
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'

const mocks = vi.hoisted(() => ({
  apiErrorMessage: (_error: unknown, fallback: string) => fallback,
  auth: { value: { is_admin: false, token: 'session', user: 'alice' } },
  authorizeOAuthClient: vi.fn(),
  fetchOAuthClient: vi.fn(),
  getSession: vi.fn(),
  leaveEndedSession: vi.fn(),
  signOut: vi.fn(),
}))
vi.mock('../../state/api', () => mocks)
vi.mock('../../state/api/sessions', () => mocks)
vi.mock('../../state/auth', () => mocks)
vi.mock('../../state/leave-session', () => mocks)

import { OAuthAuthorize } from './index'

const REDIRECT = 'https://client.test/cb'
const BACK = `${REDIRECT}?code=c&state=s`
const request = {
  client_id: 'aur_client',
  code_challenge: 'challenge',
  code_challenge_method: 'S256',
  redirect_uri: REDIRECT,
  state: 's',
}
const mcpClient: OAuthClientInfoResponse = {
  client_id: 'aur_client',
  client_name: 'Claude',
  redirect_uris: [REDIRECT],
  success: true,
}

const root = document.createElement('div')
const assign = vi.fn()

const settle = async () => {
  for (let round = 0; round < 4; round++) await act(async () => void (await vi.advanceTimersByTimeAsync(20)))
}
const open = async (client: Partial<OAuthClientInfoResponse> = {}, extra: Record<string, string> = {}) => {
  const search = `?${new URLSearchParams({ ...request, ...extra })}`
  vi.stubGlobal('location', { assign, href: `https://aurboda.test/oauth/authorize${search}`, search })
  mocks.fetchOAuthClient.mockResolvedValue({ ...mcpClient, ...client })
  const queries = new QueryClient({ defaultOptions: { queries: { retry: false } } })
  act(() => render(h(QueryClientProvider, { client: queries }, h(OAuthAuthorize, null)), root))
  await settle()
}
const radios = () => [...root.querySelectorAll<HTMLInputElement>('input[type=radio]')]
const labelOf = (radio: HTMLInputElement) => root.querySelector(`label[for="${radio.id}"]`)!.textContent
const helpOf = (radio: HTMLInputElement) =>
  root.querySelector(`#${radio.getAttribute('aria-describedby')}`)!.textContent
const chosen = () =>
  radios()
    .filter((radio) => radio.checked)
    .map(labelOf)
const choose = (label: string) =>
  act(() =>
    radios()
      .find((radio) => labelOf(radio) === label)!
      .click(),
  )
const allow = async () => {
  act(() => [...root.querySelectorAll('button')].find((b) => b.textContent === 'Allow')!.click())
  await settle()
}

beforeEach(() => {
  vi.useFakeTimers()
  document.body.append(root)
  mocks.auth.value = { is_admin: false, token: 'session', user: 'alice' }
  mocks.getSession.mockImplementation(async () => ({ is_admin: mocks.auth.value.is_admin }))
  mocks.authorizeOAuthClient.mockImplementation(async ({ access }: { access?: string }) => ({
    access,
    redirect_url: BACK,
    success: true,
  }))
})
afterEach(() => {
  render(null, root)
  root.remove()
  vi.unstubAllGlobals()
  vi.useRealTimers()
  vi.clearAllMocks()
})

describe('a session that has ended', () => {
  const refused = new AxiosError('Request failed', 'ERR_BAD_REQUEST', undefined, undefined, {
    status: 401,
  } as AxiosResponse)

  it.each([
    ['the client is asked for', false],
    ['the connection is allowed', true],
  ])('is left as the one the request was sent with, when %s', async (_case, allowing) => {
    const refuse = async () => {
      mocks.auth.value = { ...mocks.auth.value, token: 'newer' }
      throw refused
    }
    if (!allowing) mocks.fetchOAuthClient.mockImplementationOnce(refuse)
    await open()
    if (allowing) {
      mocks.authorizeOAuthClient.mockImplementation(refuse)
      await allow()
    }
    expect(mocks.leaveEndedSession).toHaveBeenCalledExactlyOnceWith('session')
    expect(mocks.signOut).not.toHaveBeenCalled()
    expect(root.querySelector('[role=alert]')).toBeNull()
  })
})

describe('connecting an MCP client', () => {
  it('comes back to this request after logging in to another account', async () => {
    await open()
    const other = [...root.querySelectorAll('a')].find((a) => a.textContent === 'Use another account')!
    act(() => other.click())
    expect(mocks.signOut).toHaveBeenCalledOnce()
    const login = new URL(mocks.signOut.mock.calls[0][0], 'https://aurboda.test')
    expect(login.pathname).toBe('/login')
    expect(login.searchParams.get('next')).toContain('client_id=aur_client')
  })

  it('offers full access, chosen, and read only, each with what it means', async () => {
    await open()
    expect(root.querySelector('legend')?.textContent).toBe('What may it do?')
    expect(radios().map((radio) => [labelOf(radio), radio.checked, helpOf(radio)])).toEqual([
      [
        'Full access',
        true,
        'It can read and change your data, but not change how you sign in, export all your data at once or delete your account.',
      ],
      ['Read only', false, 'It can read all your data, and change nothing.'],
    ])
    await allow()
    expect(mocks.authorizeOAuthClient).toHaveBeenCalledExactlyOnceWith({ ...request, access: 'full' })
    expect(assign).toHaveBeenCalledExactlyOnceWith(BACK)
  })

  it('sends read only when that is chosen', async () => {
    await open()
    choose('Read only')
    expect(chosen()).toEqual(['Read only'])
    await allow()
    expect(mocks.authorizeOAuthClient).toHaveBeenCalledExactlyOnceWith({ ...request, access: 'read' })
    expect(assign).toHaveBeenCalledExactlyOnceWith(BACK)
  })

  it.each([undefined, 'full'])(
    'stays on the page when read only was chosen and the server answers %j',
    async (access) => {
      await open()
      choose('Read only')
      mocks.authorizeOAuthClient.mockResolvedValue({ access, redirect_url: BACK, success: true })
      await allow()
      expect(assign).not.toHaveBeenCalled()
      expect(root.querySelector('[role=alert]')?.textContent).toBe(
        'This server could not give read only access just now, so nothing was connected. Try again in a few minutes.',
      )
      expect(chosen()).toEqual(['Read only'])
      expect(radios().some((radio) => radio.matches(':disabled'))).toBe(false)
    },
  )

  it('goes on with full access when the server does not say', async () => {
    await open()
    mocks.authorizeOAuthClient.mockResolvedValue({ redirect_url: BACK, success: true })
    await allow()
    expect(assign).toHaveBeenCalledExactlyOnceWith(BACK)
  })

  it('starts from read only for a client that had it, and says why', async () => {
    await open({ last_access: 'read' })
    expect(chosen()).toEqual(['Read only'])
    expect(helpOf(radios()[1]!)).toBe(
      'It can read all your data, and change nothing. You chose this the last time.',
    )
    choose('Full access')
    await allow()
    expect(mocks.authorizeOAuthClient).toHaveBeenCalledExactlyOnceWith({ ...request, access: 'full' })
  })

  it('takes no choice from the link', async () => {
    await open({}, { access: 'full', scope: 'read' })
    choose('Read only')
    await allow()
    expect(mocks.authorizeOAuthClient).toHaveBeenCalledExactlyOnceWith({
      ...request,
      access: 'read',
      scope: 'read',
    })
  })

  it('tells an admin that full access runs the server too', async () => {
    mocks.auth.value.is_admin = true
    await open()
    expect(helpOf(radios()[0]!)).toMatch(/delete your account\. It can also run this server\.$/)
    expect(helpOf(radios()[1]!)).toBe('It can read all your data, and change nothing.')
  })
})

it('an app is offered no choice, and none is sent', async () => {
  await open({ client_name: 'Comments', scopes: ['profile'] }, { scope: 'profile' })
  expect(radios()).toEqual([])
  expect(root.textContent).toContain('See your name and picture')
  await allow()
  expect(mocks.authorizeOAuthClient).toHaveBeenCalledExactlyOnceWith({ ...request, scope: 'profile' })
  expect(assign).toHaveBeenCalledExactlyOnceWith(BACK)
})
