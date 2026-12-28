// @vitest-environment jsdom
import type { RecipeSite, RecipeSiteSuggestion } from '@aurboda/api-spec'

import { QueryClient, QueryClientProvider } from '@tanstack/react-query'
import { h, render } from 'preact'
import { act } from 'preact/test-utils'
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'

const session = vi.hoisted(() => ({ value: { token: 't' as string | null } }))
const mocks = vi.hoisted(() => ({
  addRecipeSiteApi: vi.fn(),
  completeRecipeSiteSignInApi: vi.fn(),
  connectRecipeSiteApi: vi.fn(),
  disconnectRecipeSiteApi: vi.fn(),
  fetchRecipeSitesApi: vi.fn(),
  fetchRecipeSiteSuggestionsApi: vi.fn(),
  removeRecipeSiteApi: vi.fn(),
  updateRecipeSiteApi: vi.fn(),
}))
vi.mock('../../state/api', () => mocks)
vi.mock('../../state/auth', () => ({ auth: session }))

import { RecipeSites } from './index'

const SIGNED_OUT = { connected: false, needs_sign_in: false }
const SIGNED_IN = { connected: true, connected_at: '2026-12-27T12:00:00Z', needs_sign_in: false }

const siteOf = (host: string, sort_order: number, overrides: Partial<RecipeSite> = {}): RecipeSite => ({
  created_at: '2026-12-26T12:00:00Z',
  host,
  id: `${host}-${sort_order}`,
  kind: 'byggvir',
  name: host.split('.')[0],
  origin: `https://${host}`,
  search_kind: 'byggvir',
  sort_order,
  ...overrides,
})

const root = document.createElement('div')
let sites: RecipeSite[]
let suggestions: RecipeSiteSuggestion[]

const settle = async () => {
  for (let round = 0; round < 4; round++) await act(async () => void (await vi.advanceTimersByTimeAsync(20)))
}
const texts = (selector: string) => [...root.querySelectorAll(selector)].map((el) => el.textContent?.trim())
const button = (label: string) => {
  const found = [...root.querySelectorAll('button')].find(
    (b) => (b.getAttribute('aria-label') ?? b.textContent?.trim()) === label,
  )
  if (!found) throw new Error(`No button "${label}" in: ${root.textContent}`)
  return found
}
const click = async (label: string) => {
  act(() => button(label).click())
  await settle()
}
const type = async (selector: string, value: string) => {
  act(() => {
    const input = root.querySelector(selector) as HTMLInputElement
    input.value = value
    input.dispatchEvent(new Event('input', { bubbles: true }))
  })
  await settle()
}
const newClient = () => new QueryClient({ defaultOptions: { queries: { retry: false, staleTime: 300_000 } } })
const open = async (url: string, client = newClient()) => {
  act(() => render(null, root))
  window.history.replaceState(null, '', url)
  act(() => render(h(QueryClientProvider, { client }, h(RecipeSites, null)), root))
  await settle()
}
const names = () => texts('.recipe-sites-text strong')

beforeEach(async () => {
  vi.useFakeTimers()
  document.body.append(root)
  sites = [siteOf('moon.example', 0), siteOf('plain.example', 1, { kind: 'site', search_kind: null })]
  suggestions = [
    {
      host: 'old.example',
      last_used_at: '2026-12-20T12:00:00Z',
      origin: 'https://old.example',
      recipe_count: 2,
    },
  ]
  mocks.fetchRecipeSitesApi.mockImplementation(async () =>
    sites.toSorted((a, b) => a.sort_order - b.sort_order),
  )
  mocks.fetchRecipeSiteSuggestionsApi.mockImplementation(async () => suggestions)
  mocks.addRecipeSiteApi.mockImplementation(async (url: string) => {
    const { host } = new URL(url)
    const site = sites.find((known) => known.host === host) ?? siteOf(host, 7)
    sites = [...sites.filter((known) => known !== site), site]
    suggestions = suggestions.filter((known) => known.host !== host)
    return site
  })
  mocks.updateRecipeSiteApi.mockImplementation(async (id: string, body: Partial<RecipeSite>) => {
    sites = sites.map((site) => (site.id === id ? { ...site, ...body } : site))
  })
  mocks.removeRecipeSiteApi.mockImplementation(async (id: string) => {
    sites = sites.filter((site) => site.id !== id)
  })
  await open('/recipe-sites')
})

afterEach(() => {
  act(() => render(null, root))
  session.value = { token: 't' }
  vi.useRealTimers()
  vi.resetAllMocks()
})

describe('RecipeSites', () => {
  it('lists the sites with a link and whether they are searched', () => {
    expect(texts('.recipe-sites-text')).toEqual([
      'moonmoon.exampleByggvir collection · public recipes are searched',
      'plainplain.exampleSearch is not set up',
      'old.example2 recipes in your foods',
    ])
    expect(root.querySelector('.recipe-sites-text a')?.getAttribute('href')).toBe('https://moon.example')
  })

  it('adds a site by its address, and says why when it cannot', async () => {
    await type('#recipe-site-address', 'my site')
    await click('Add')
    expect(texts('[role=alert]')).toEqual(['That is not a web address.'])
    expect(mocks.addRecipeSiteApi).not.toHaveBeenCalled()

    mocks.addRecipeSiteApi.mockRejectedValueOnce(new Error('The page could not be read'))
    await type('#recipe-site-address', 'new.example')
    await click('Add')
    expect(texts('[role=alert]')).toEqual(['The page could not be read'])

    await click('Add')
    expect(mocks.addRecipeSiteApi).toHaveBeenLastCalledWith('https://new.example/')
    expect(names()).toEqual(['moon', 'plain', 'new'])
    expect(texts('[role=status]')).toEqual(['Added new.'])

    await type('#recipe-site-address', 'https://moon.example/r/buns')
    await click('Add')
    expect(texts('[role=status]')).toEqual(['moon is already listed.'])
  })

  it('renames a site in place', async () => {
    await click('Rename moon')
    await type('.recipe-sites-list input', ' Moon kitchen ')
    await click('Save')
    expect(mocks.updateRecipeSiteApi).toHaveBeenCalledWith('moon.example-0', { name: 'Moon kitchen' })
    expect(names()).toEqual(['Moon kitchen', 'plain'])
  })

  it('removes a site, and Undo brings it back with its name and place', async () => {
    await click('Remove moon')
    expect(names()).toEqual(['plain'])
    expect(root.textContent).toContain('Removed moon.')
    await click('Undo')
    expect(mocks.addRecipeSiteApi).toHaveBeenCalledWith('https://moon.example')
    expect(mocks.updateRecipeSiteApi).toHaveBeenCalledWith('moon.example-7', { sort_order: 0 })
    expect(names()).toEqual(['moon', 'plain'])
    expect(root.textContent).not.toContain('Removed')
  })

  it('says so when Undo brings a collection back as a site that is not searched', async () => {
    await click('Remove moon')
    mocks.addRecipeSiteApi.mockImplementationOnce(async () => {
      const plain = siteOf('moon.example', 7, { kind: 'site', search_kind: null })
      sites = [...sites, plain]
      return plain
    })
    await click('Undo')
    expect(names()).toEqual(['moon', 'plain'])
    expect(root.textContent).toContain('moon is back in the list, but it did not answer as a collection')
  })

  it('says at a suggestion why it was not added', async () => {
    const full = 'You have 20 recipe sites, which is the most. Remove one first.'
    mocks.addRecipeSiteApi.mockRejectedValueOnce(new Error(full))
    await click('Add old.example')
    expect(texts('section [role=alert]')).toEqual([full])
  })

  it('adds a suggested site, which then is no suggestion', async () => {
    await click('Add old.example')
    expect(mocks.addRecipeSiteApi).toHaveBeenCalledWith('https://old.example')
    expect(names()).toEqual(['moon', 'plain', 'old'])
    expect(texts('h2')).toEqual([])
  })
})

describe('signing in to a collection', () => {
  const buttons = () => texts('.recipe-sites-list button')
  const connectionIs = async (connection: RecipeSite['connection']) => {
    sites = [siteOf('moon.example', 0, { connection })]
    await open('/recipe-sites')
  }

  it('offers it for a collection only', async () => {
    sites = [
      siteOf('moon.example', 0, { connection: SIGNED_OUT }),
      siteOf('plain.example', 1, { kind: 'site', search_kind: null }),
    ]
    await open('/recipe-sites')
    expect(buttons()).toEqual(['Sign in', 'Rename', 'Remove', 'Rename', 'Remove', 'Add'])
  })

  it('says why it could not be started', async () => {
    await connectionIs(SIGNED_OUT)
    const older = 'This collection runs an older Byggvir without read-only access.'
    mocks.connectRecipeSiteApi.mockRejectedValueOnce(new Error(older))
    await click('Sign in to moon')
    expect(texts('[role=alert]')).toEqual([older])
    expect(button('Sign in to moon').disabled).toBe(false)
  })

  it('sends the browser to the approval page', async () => {
    await connectionIs(SIGNED_OUT)
    const assign = vi.fn()
    vi.stubGlobal('location', { assign, search: '' })
    mocks.connectRecipeSiteApi.mockResolvedValueOnce('https://moon.example/oauth/authorize?x=1')
    await click('Sign in to moon')
    vi.unstubAllGlobals()
    expect(mocks.connectRecipeSiteApi).toHaveBeenCalledWith('moon.example-0')
    expect(assign).toHaveBeenCalledWith('https://moon.example/oauth/authorize?x=1')
  })

  it('finishes what was handed back once, off the address before the request', async () => {
    sites = [siteOf('moon.example', 0, { connection: SIGNED_OUT })]
    mocks.completeRecipeSiteSignInApi.mockImplementation(async () => {
      expect(window.location.search).toBe('?embed=1')
      sites = [siteOf('moon.example', 0, { connection: SIGNED_IN })]
      return sites[0]
    })
    await open('/recipe-sites?embed=1&site_code=c&site_state=s')
    expect(mocks.completeRecipeSiteSignInApi).toHaveBeenCalledExactlyOnceWith('c', 's')
    expect(texts('[role=status]')).toEqual(['Signed in to moon.'])
    expect(root.textContent).toContain('Signed in · private recipes are searched')
    expect(buttons()).toEqual(['Sign out', 'Rename', 'Remove', 'Add'])
  })

  it('stops saying that it signed in once something else changed', async () => {
    const signIn = async () => {
      sites = [siteOf('moon.example', 0, { connection: SIGNED_IN })]
      mocks.completeRecipeSiteSignInApi.mockResolvedValueOnce(sites[0])
      await open('/recipe-sites?site_code=c&site_state=s')
      expect(root.textContent).toContain('Signed in to moon.')
    }
    mocks.disconnectRecipeSiteApi.mockImplementation(async () => {
      sites = [siteOf('moon.example', 0, { connection: SIGNED_OUT })]
    })
    await signIn()
    await click('Sign out of moon')
    expect(root.textContent).not.toContain('Signed in to moon.')

    await signIn()
    mocks.disconnectRecipeSiteApi.mockRejectedValueOnce(new Error('Not now'))
    await click('Sign out of moon')
    expect(root.textContent).toContain('Signed in to moon.')
    await click('Remove moon')
    expect(texts('[role=status]').join()).toContain('Removed moon and signed out.')
    expect(root.textContent).not.toContain('Signed in to moon.')

    await signIn()
    await click('Add old.example')
    expect(root.textContent).not.toContain('Signed in to moon.')
  })

  it('says why it was not finished', async () => {
    mocks.completeRecipeSiteSignInApi.mockRejectedValueOnce(new Error('The sign-in expired. Start it again.'))
    await open('/recipe-sites?site_code=c&site_state=s')
    expect(texts('[role=alert]')).toEqual(['The sign-in expired. Start it again.'])
    await open('/recipe-sites?error=auth_failed')
    expect(texts('[role=alert]')).toEqual(['Byggvir did not complete the connection. Try again.'])
    expect(mocks.completeRecipeSiteSignInApi).toHaveBeenCalledTimes(1)
  })

  it('without a login, offers to log in and come back to finish', async () => {
    session.value = { token: null }
    await open('/recipe-sites?site_code=c&site_state=s')
    expect(root.querySelector('a')?.getAttribute('href')).toBe(
      `/login?next=${encodeURIComponent('/recipe-sites?site_code=c&site_state=s')}`,
    )
    expect(mocks.completeRecipeSiteSignInApi).not.toHaveBeenCalled()
    await open('/recipe-sites')
    expect(root.textContent).toContain('Please log in to see your recipe sites.')
  })

  it('offers to sign in again when the sign-in has ended, and to sign out', async () => {
    await connectionIs({ ...SIGNED_IN, needs_sign_in: true })
    expect(root.textContent).toContain('only public recipes are searched')
    expect(buttons().slice(0, 2)).toEqual(['Sign in again', 'Sign out'])
    mocks.disconnectRecipeSiteApi.mockImplementation(async () => {
      sites = [siteOf('moon.example', 0, { connection: SIGNED_OUT })]
    })
    await click('Sign out of moon')
    expect(mocks.disconnectRecipeSiteApi).toHaveBeenCalledWith('moon.example-0')
    expect(buttons()[0]).toBe('Sign in')
  })

  it('says that removing a site signed out of it', async () => {
    await connectionIs(SIGNED_IN)
    await click('Remove moon')
    expect(root.textContent).toContain('Removed moon and signed out.')
  })

  it('reads the list again when the page is opened, also when another page just did', async () => {
    const client = newClient()
    client.setQueryData(['recipeSites'], [siteOf('moon.example', 0, { connection: SIGNED_IN })])
    sites = [siteOf('moon.example', 0, { connection: { ...SIGNED_IN, needs_sign_in: true } })]
    await open('/recipe-sites', client)
    expect(buttons()[0]).toBe('Sign in again')
  })

  it('reads the list again when the page is shown again', async () => {
    await connectionIs(SIGNED_OUT)
    sites = [siteOf('moon.example', 0, { connection: SIGNED_IN })]
    act(() => void window.dispatchEvent(new Event('visibilitychange')))
    await settle()
    expect(buttons()[0]).toBe('Sign out')
  })
})
