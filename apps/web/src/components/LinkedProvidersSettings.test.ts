// @vitest-environment jsdom
import type { Signal } from '@preact/signals'

import { QueryClient, QueryClientProvider } from '@tanstack/react-query'
import { h, render } from 'preact'
import { act } from 'preact/test-utils'
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'

const mocks = vi.hoisted(() => ({
  api: {
    apiErrorMessage: (_error: unknown, fallback: string) => fallback,
    discoverOidcProvider: vi.fn(),
    fetchOidcLinks: vi.fn(),
    fetchOidcProviders: vi.fn(),
    startOidcLink: vi.fn(),
    unlinkOidc: vi.fn(),
  },
  embed: {
    canStartNativeOidc: vi.fn(),
    isEmbedded: vi.fn(),
    readNativeAuth: vi.fn(),
    startNativeOidc: vi.fn(),
  },
}))
vi.mock('../state/api', () => mocks.api)
vi.mock('../embed', () => mocks.embed)
vi.mock('../state/auth', async () => {
  const { signal } = await import('@preact/signals')
  return {
    auth: signal({ user: 'alice' }),
    ensureStatusLoaded: vi.fn(),
    oidcDynamicRegistration: signal(false),
  }
})

import { auth } from '../state/auth'
import { LinkedProvidersSettings } from './LinkedProvidersSettings'

const { api, embed } = mocks
const root = document.createElement('div')
const settle = () => act(async () => void (await new Promise((resolve) => setTimeout(resolve, 20))))
const linkButton = () =>
  [...root.querySelectorAll('button')].find((button) => button.textContent === 'Link Example')
const show = async () => {
  const client = new QueryClient()
  act(() => render(h(QueryClientProvider, { client }, h(LinkedProvidersSettings, null)), root))
  await settle()
}
/** The page in the app, which is signed in as `user`. */
const inApp = (user: string) => {
  embed.isEmbedded.mockReturnValue(true)
  embed.canStartNativeOidc.mockReturnValue(true)
  embed.readNativeAuth.mockReturnValue({ token: 'apps', user })
}

beforeEach(() => {
  ;(auth as Signal).value = { token: 'pages', user: 'alice' }
  api.fetchOidcProviders.mockResolvedValue([{ display_name: 'Example', id: 'example', preset: null }])
  api.fetchOidcLinks.mockResolvedValue({ links: [], login_methods: 1 })
  api.startOidcLink.mockRejectedValue(new Error('not in a test'))
  embed.isEmbedded.mockReturnValue(false)
  embed.canStartNativeOidc.mockReturnValue(false)
  embed.readNativeAuth.mockReturnValue(null)
  embed.startNativeOidc.mockReturnValue(true)
  document.body.append(root)
})
afterEach(() => {
  render(null, root)
  root.remove()
  vi.resetAllMocks()
})

describe('the Unlink button', () => {
  const link = (id: string, provider_enabled: boolean) => ({
    created_at: '2026-11-16T10:00:00Z',
    email: null,
    id,
    last_login_at: null,
    provider_display_name: id,
    provider_enabled,
    provider_id: id,
  })
  const unlinkable = () =>
    [...root.querySelectorAll('li')]
      .filter((li) => !li.querySelector('button')!.disabled)
      .map((li) => li.querySelector('.linked-provider-name')!.textContent)

  it('is off for the last way in, and a provider that is turned off is none', async () => {
    api.fetchOidcLinks.mockResolvedValue({ links: [link('on', true), link('off', false)], login_methods: 1 })
    await show()
    expect(unlinkable()).toEqual(['off'])
    expect(root.textContent).toContain('on is your only way to log in: add a passkey')
    expect(root.querySelectorAll('li')[1].textContent).toContain('turned off on this server')
    expect(root.querySelectorAll('li')[0].textContent).not.toContain('turned off')
  })

  it('says so when there is no way in left at all', async () => {
    api.fetchOidcLinks.mockResolvedValue({ links: [link('off', false)], login_methods: 0 })
    await show()
    expect(unlinkable()).toEqual([])
    expect(root.textContent).toContain('You have no way to log in at the moment: add a passkey')
    expect(root.textContent).not.toContain('only way')
  })

  it('is on, without a word, while another way in is left', async () => {
    api.fetchOidcLinks.mockResolvedValue({ links: [link('on', true), link('off', false)], login_methods: 2 })
    await show()
    expect(unlinkable()).toEqual(['on', 'off'])
    expect(root.textContent).not.toContain('add a passkey')
  })
})

describe('the Link button', () => {
  it('starts the link on the page itself in a browser', async () => {
    await show()
    act(() => linkButton()!.click())
    await settle()
    expect(api.startOidcLink).toHaveBeenCalledWith('example')
    expect(embed.startNativeOidc).not.toHaveBeenCalled()
  })

  it('asks the app when that is signed in to the same account', async () => {
    inApp('alice')
    await show()
    act(() => linkButton()!.click())
    await settle()
    expect(embed.startNativeOidc).toHaveBeenCalledWith({ action: 'link', provider_id: 'example' })
    expect(api.startOidcLink).not.toHaveBeenCalled()
  })

  it('gives way to an explanation when the app holds another account, also once the page is open', async () => {
    inApp('alice')
    await show()
    expect(linkButton()).toBeDefined()
    act(() => {
      ;(auth as Signal).value = { token: 'bobs', user: 'bob' }
    })
    expect(linkButton()).toBeUndefined()
    expect(root.textContent).toContain('This page is signed in as bob, but the app is not.')
  })
})
