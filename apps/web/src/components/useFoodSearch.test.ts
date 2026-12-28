// @vitest-environment jsdom
import { QueryClient, QueryClientProvider } from '@tanstack/react-query'
import { h, render } from 'preact'
import { act } from 'preact/test-utils'
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'

const mocks = vi.hoisted(() => ({
  fetchRecipeSitesApi: vi.fn(),
  searchFoodItemsApi: vi.fn(),
  searchRecipeSitesApi: vi.fn(),
}))
vi.mock('../state/api', () => mocks)

import { type FoodSearchOptions, useFoodSearch } from './useFoodSearch'

const siteOf = (name: string, search_kind: 'byggvir' | null = 'byggvir') => ({
  host: `${name.toLowerCase()}.example`,
  id: name,
  name,
  search_kind,
})

const root = document.createElement('div')
let client: QueryClient
let search: ReturnType<typeof useFoodSearch>
const onCreate = vi.fn()
const onLookupBarcode = vi.fn()

function Probe(props: FoodSearchOptions) {
  search = useFoodSearch(props)
  return null
}

const show = (text: string, options: Partial<FoodSearchOptions> = {}) =>
  act(() =>
    render(
      h(
        QueryClientProvider,
        { client },
        h(Probe, { active: true, onCreate, onLookupBarcode, takesRecipes: true, text, ...options }),
      ),
      root,
    ),
  )
const wait = (ms = 400) => act(async () => void (await vi.advanceTimersByTimeAsync(ms)))

describe('useFoodSearch', () => {
  beforeEach(() => {
    vi.useFakeTimers()
    client = new QueryClient()
    mocks.fetchRecipeSitesApi.mockResolvedValue([])
    mocks.searchFoodItemsApi.mockResolvedValue([{ id: 'a', name: 'Bun' }])
  })
  afterEach(() => {
    act(() => render(null, root))
    vi.useRealTimers()
    vi.resetAllMocks()
  })

  it('takes an address with a scheme as a recipe alone', async () => {
    show('https://byggvir.example/r/buns')
    await wait()
    expect(search.recipe).toEqual({ host: 'byggvir.example', url: 'https://byggvir.example/r/buns' })
    expect(search).toMatchObject({ addressOnly: true, showCreate: false, suggestions: [] })
    expect(mocks.searchFoodItemsApi).not.toHaveBeenCalled()
  })

  it('searches an address without a scheme too and lets it be created', async () => {
    show('Dr.Oetker/pizza')
    await wait()
    expect(search.recipe?.host).toBe('dr.oetker')
    expect(search).toMatchObject({ addressOnly: false, searched: true, showCreate: true })
    expect(search.suggestions).toHaveLength(1)
  })

  it('takes no recipe where recipes are not taken', () => {
    show('https://byggvir.example/r/buns', { takesRecipes: false })
    expect(search).toMatchObject({ addressOnly: false, recipe: null })
  })

  it('offers a barcode to look up and not to create', async () => {
    onLookupBarcode.mockResolvedValue({ id: 'b', name: 'Oats' })
    show('3017 6240 10701')
    expect(search.barcodeLookup.barcode).toBe('3017624010701')
    expect(search.showCreate).toBe(false)
    let found: unknown
    await act(async () => void (found = await search.barcodeLookup.lookup()))
    expect(onLookupBarcode).toHaveBeenCalledWith('3017624010701')
    expect(found).toEqual({ id: 'b', name: 'Oats' })
  })

  it('keeps the message of a lookup that failed until the text changes', async () => {
    onLookupBarcode.mockRejectedValue(new Error('No product'))
    show('3017624010701')
    await act(async () => void (await search.barcodeLookup.lookup()))
    expect(search.barcodeLookup.error).toBe('No product')
    show('3017624010702')
    expect(search.barcodeLookup.error).toBeNull()
  })

  it('offers to create two letters or more, unless a food has that name', async () => {
    show('b')
    expect(search.showCreate).toBe(false)
    show('bu')
    await wait()
    expect(search.showCreate).toBe(true)
    show(' bun ')
    await wait()
    expect(search.showCreate).toBe(false)
    show('bu', { onCreate: undefined })
    expect(search.showCreate).toBe(false)
  })

  it('runs no search while inactive', async () => {
    show('bun', { active: false })
    await wait()
    expect(mocks.searchFoodItemsApi).not.toHaveBeenCalled()
  })

  it('ignores a search answered after a later one', async () => {
    let answerFirst: (foods: unknown[]) => void = () => {}
    mocks.searchFoodItemsApi.mockReturnValueOnce(new Promise((resolve) => (answerFirst = resolve)))
    show('bu')
    await wait()
    show('bun')
    await wait()
    answerFirst([{ id: 'z', name: 'Bulgur' }])
    await wait()
    expect(search.suggestions).toEqual([{ id: 'a', name: 'Bun' }])
    expect(search.searched).toBe(true)
  })

  it('ignores a search answered after the text was cleared', async () => {
    let answer: (foods: unknown[]) => void = () => {}
    mocks.searchFoodItemsApi.mockReturnValueOnce(new Promise((resolve) => (answer = resolve)))
    show('bun')
    await wait()
    show('')
    answer([{ id: 'a', name: 'Bun' }])
    await wait()
    expect(search.suggestions).toEqual([])
  })

  describe('the recipe sites', () => {
    const buns = { title: 'Moon buns', url: 'https://moon.example/r/moon-buns' }
    const answerOf = (...results: unknown[]) => ({ sites: [{ results, site: siteOf('Moon'), status: 'ok' }] })
    const searched = () => mocks.searchRecipeSitesApi.mock.calls.map(([text]) => text)

    /** The list of sites has to be there before the pause is counted. */
    const pause = async () => {
      for (const ms of [0, 0, 700, 0, 0]) await wait(ms)
    }

    beforeEach(() => {
      mocks.fetchRecipeSitesApi.mockResolvedValue([siteOf('Moon'), siteOf('Plain', null)])
      mocks.searchRecipeSitesApi.mockResolvedValue(answerOf(buns))
    })

    it('are searched when the typing pauses, for three characters or more', async () => {
      show('bu')
      await pause()
      for (const text of ['bun', 'bunz', 'buns']) {
        show(text)
        await wait(500)
      }
      expect(searched()).toEqual([])
      await wait(200)
      await wait(0)
      expect(searched()).toEqual(['buns'])
      expect(search.siteGroups).toEqual(answerOf(buns).sites)
      expect(mocks.fetchRecipeSitesApi).toHaveBeenCalledTimes(1)
    })

    it('are searched at once on request, and not again after the pause', async () => {
      show('buns')
      await wait(0)
      act(() => void search.searchSitesNow())
      await wait(0)
      expect(searched()).toEqual(['buns'])
      await pause()
      expect(searched()).toEqual(['buns'])
    })

    it('are not searched when none can be, nor for a barcode or an address, nor where recipes are not taken', async () => {
      for (const text of [
        '3017624010701',
        'https://moon.example/r/buns',
        'moon.example/r/buns?key=k',
        'a'.repeat(101),
      ]) {
        show(text)
        await pause()
        expect(search.searchSitesNow()).toBe(false)
      }
      show('buns', { takesRecipes: false })
      await pause()
      mocks.fetchRecipeSitesApi.mockResolvedValue([siteOf('Plain', null)])
      await act(() => client.invalidateQueries())
      show('buns')
      await pause()
      expect(searched()).toEqual([])
    })

    it('are not asked for at all where recipes are not taken', async () => {
      show('buns', { takesRecipes: false })
      await pause()
      expect(mocks.fetchRecipeSitesApi).not.toHaveBeenCalled()
    })

    it('are searched only on request for a text that was filled in', async () => {
      show('buns', { typed: false })
      await pause()
      expect(searched()).toEqual([])
      act(() => void search.searchSitesNow())
      await wait(0)
      expect(searched()).toEqual(['buns'])
    })

    it('drop an answer that comes after the text changed', async () => {
      let answer: (found: unknown) => void = () => {}
      mocks.searchRecipeSitesApi.mockReturnValueOnce(new Promise((resolve) => (answer = resolve)))
      show('buns')
      await pause()
      show('bunss')
      answer(answerOf(buns))
      await wait(0)
      expect(search.siteGroups).toEqual([])
    })

    it('leave out a site that found nothing and keep one that failed', async () => {
      const failed = { results: [], site: siteOf('Fog'), status: 'failed' }
      mocks.searchRecipeSitesApi.mockResolvedValue({ sites: [...answerOf().sites, failed] })
      show('buns')
      await pause()
      expect(search.siteGroups).toEqual([{ ...failed, failure: 'Could not search Fog' }])
    })

    it('are asked again on request after a failure, but not while asking or once answered', async () => {
      const failed = { results: [], site: siteOf('Moon'), status: 'failed' }
      mocks.searchRecipeSitesApi.mockResolvedValueOnce({ rate_limited: true, sites: [failed] })
      show('buns')
      await pause()
      expect(search.siteGroups[0].failure).toBe(
        'Too many searches at once. Moon can be searched again in a minute.',
      )
      let answer: (found: unknown) => void = () => {}
      mocks.searchRecipeSitesApi.mockReturnValueOnce(new Promise((resolve) => (answer = resolve)))
      act(() => void search.searchSitesNow())
      await wait(0)
      act(() => void search.searchSitesNow())
      answer(answerOf(buns))
      await wait(0)
      expect(search.siteGroups).toEqual(answerOf(buns).sites)
      act(() => void search.searchSitesNow())
      await wait(0)
      expect(searched()).toEqual(['buns', 'buns'])
    })

    it('are not asked again on request when only a sign-in has ended, but are after a new one', async () => {
      const ended = { results: [], site: siteOf('Moon'), status: 'needs_sign_in' }
      mocks.searchRecipeSitesApi.mockResolvedValue({ sites: [ended] })
      show('buns')
      await pause()
      expect(search.siteGroups).toEqual([ended])
      act(() => void search.searchSitesNow())
      await wait(0)
      expect(searched()).toEqual(['buns'])

      const connection = { connected: true, connected_at: '2026-12-27T12:00:00Z', needs_sign_in: false }
      act(() => void client.setQueryData(['recipeSites'], [{ ...siteOf('Moon'), connection }]))
      await wait(0)
      expect(searched()).toEqual(['buns', 'buns'])
    })

    it('all failed when the search itself did', async () => {
      mocks.searchRecipeSitesApi.mockRejectedValue(new Error('Offline.'))
      show('buns')
      await pause()
      expect(search.siteGroups).toEqual([
        { failure: 'Could not search Moon', results: [], site: siteOf('Moon'), status: 'failed' },
      ])
      expect(search.suggestions).toHaveLength(1)
    })
  })
})
