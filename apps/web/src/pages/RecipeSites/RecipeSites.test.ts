// @vitest-environment jsdom
import type { RecipeSite, RecipeSiteSuggestion } from '@aurboda/api-spec'

import { QueryClient, QueryClientProvider } from '@tanstack/react-query'
import { h, render } from 'preact'
import { act } from 'preact/test-utils'
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'

const mocks = vi.hoisted(() => ({
  addRecipeSiteApi: vi.fn(),
  fetchRecipeSitesApi: vi.fn(),
  fetchRecipeSiteSuggestionsApi: vi.fn(),
  removeRecipeSiteApi: vi.fn(),
  updateRecipeSiteApi: vi.fn(),
}))
vi.mock('../../state/api', () => mocks)
vi.mock('../../state/auth', () => ({ auth: { value: { token: 't' } } }))

import { RecipeSites } from './index'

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
  const client = new QueryClient({ defaultOptions: { queries: { retry: false, staleTime: 300_000 } } })
  act(() => render(h(QueryClientProvider, { client }, h(RecipeSites, null)), root))
  await settle()
})

afterEach(() => {
  act(() => render(null, root))
  vi.useRealTimers()
  vi.resetAllMocks()
})

describe('RecipeSites', () => {
  it('lists the sites with a link and whether they are searched', () => {
    expect(texts('.recipe-sites-text')).toEqual([
      'moonmoon.exampleByggvir collection · searched',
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
