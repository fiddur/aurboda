// @vitest-environment jsdom
import { QueryClient, QueryClientProvider } from '@tanstack/react-query'
import { h, render } from 'preact'
import { useState } from 'preact/hooks'
import { act } from 'preact/test-utils'
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'

const mocks = vi.hoisted(() => ({
  fetchRecipeSitesApi: vi.fn(),
  searchFoodItemsApi: vi.fn(),
  searchRecipeSitesApi: vi.fn(),
}))
vi.mock('../state/api', () => mocks)

import { FoodItemAutocomplete } from './FoodItemAutocomplete'

const address = 'https://byggvir.example/r/buns'
const root = document.createElement('div')
const onPickRecipe = vi.fn()
let client: QueryClient

const show = (value: string, withRecipes = true) =>
  act(() =>
    render(
      h(
        QueryClientProvider,
        { client },
        h(FoodItemAutocomplete, {
          onChange: () => {},
          onCreate: vi.fn(),
          onSelect: () => {},
          value,
          ...(withRecipes && { onPickRecipe }),
        }),
      ),
      root,
    ),
  )
const input = () => root.querySelector('input') as HTMLInputElement
const focus = () => act(() => input().focus())
const press = (key: string) => act(() => void input().dispatchEvent(new KeyboardEvent('keydown', { key })))
const wait = () => act(async () => void (await vi.advanceTimersByTimeAsync(400)))
const rows = () => [...root.querySelectorAll('li')].map((li) => li.textContent)

beforeEach(() => {
  vi.useFakeTimers()
  document.body.append(root)
  client = new QueryClient()
  mocks.fetchRecipeSitesApi.mockResolvedValue([])
  mocks.searchFoodItemsApi.mockResolvedValue([{ id: 'a', name: 'Bun' }])
})
afterEach(() => {
  act(() => render(null, root))
  vi.useRealTimers()
  vi.resetAllMocks()
})

describe('FoodItemAutocomplete with a recipe address', () => {
  it('offers the recipe alone and runs no search', async () => {
    show(address)
    expect(rows()).toEqual([])
    focus()
    await wait()
    expect(rows()).toEqual(['Get the recipe from byggvir.example'])
    expect(mocks.searchFoodItemsApi).not.toHaveBeenCalled()
  })

  it('picks it with a mouse, whose press blurs the field before the click arrives', async () => {
    show(address)
    focus()
    act(() => input().blur())
    await wait()
    act(() => root.querySelector('li')?.click())
    expect(onPickRecipe).toHaveBeenCalledWith(address)
    expect(rows()).toEqual([])
  })

  it('searches text without a scheme too, since it may be a name', async () => {
    show('Dr.Oetker/pizza')
    focus()
    await wait()
    expect(mocks.searchFoodItemsApi).toHaveBeenCalledWith('Dr.Oetker/pizza', 8)
    expect(rows()).toEqual(['Bun(no data)', 'Get the recipe from dr.oetker', '+ Create “Dr.Oetker/pizza”'])
  })

  it('offers no "+ Create" for such text when a food has that name', async () => {
    mocks.searchFoodItemsApi.mockResolvedValue([{ id: 'p', name: 'Dr.Oetker/pizza' }])
    show('Dr.Oetker/pizza')
    focus()
    await wait()
    expect(rows()).toEqual(['Dr.Oetker/pizza(no data)', 'Get the recipe from dr.oetker'])
  })

  it('picks it with the arrow keys and Enter', () => {
    show(address)
    focus()
    press('ArrowDown')
    press('Enter')
    expect(onPickRecipe).toHaveBeenCalledWith(address)
  })

  it('takes Escape for itself only while it is open, so that a dialog around it stays', () => {
    const outside = vi.fn()
    root.addEventListener('keydown', outside)
    const escape = () =>
      act(() => void input().dispatchEvent(new KeyboardEvent('keydown', { bubbles: true, key: 'Escape' })))
    show(address)
    focus()
    expect(rows()).toHaveLength(1)
    escape()
    expect(rows()).toHaveLength(0)
    expect(outside).not.toHaveBeenCalled()
    escape()
    expect(outside).toHaveBeenCalledOnce()
    root.removeEventListener('keydown', outside)
  })

  it('drops the results of a search that was on its way', async () => {
    let answer: (items: unknown[]) => void = () => {}
    mocks.searchFoodItemsApi.mockReturnValue(new Promise((resolve) => (answer = resolve)))
    show('bun')
    focus()
    await wait()
    show(address)
    answer([{ id: 'a', name: 'Bun' }])
    await wait()
    expect(rows()).toEqual(['Get the recipe from byggvir.example'])
  })

  it('searches foods for any other text, and for an address where recipes are not taken', async () => {
    show('bu')
    focus()
    await wait()
    expect(rows()).toEqual(['Bun(no data)', '+ Create “bu”'])
    show(address, false)
    await wait()
    expect(mocks.searchFoodItemsApi).toHaveBeenLastCalledWith(address, 8)
    expect(rows().join()).not.toContain('Get the recipe')
  })
})

describe('FoodItemAutocomplete with recipe sites', () => {
  const siteOf = (name: string) => ({ id: name, name, search_kind: 'byggvir' })
  const onSelect = vi.fn()
  const onCreate = vi.fn()

  function Field({ initial }: { initial: string }) {
    const [value, setValue] = useState(initial)
    return h(FoodItemAutocomplete, { onChange: setValue, onCreate, onPickRecipe, onSelect, value })
  }
  const open = (initial = '') => {
    act(() => render(h(QueryClientProvider, { client }, h(Field, { initial })), root))
    focus()
  }
  const settle = async (ms: number) => {
    await act(async () => void (await vi.advanceTimersByTimeAsync(ms)))
    await act(async () => void (await vi.advanceTimersByTimeAsync(0)))
  }
  const typeIn = async (text: string, ms = 700) => {
    await settle(0)
    act(() => {
      input().value = text
      input().dispatchEvent(new Event('input', { bubbles: true }))
    })
    await settle(ms)
  }
  const active = () => root.querySelector('.active')?.textContent

  beforeEach(() => {
    mocks.fetchRecipeSitesApi.mockResolvedValue([siteOf('Moon'), siteOf('Fog')])
    mocks.searchRecipeSitesApi.mockResolvedValue({
      sites: [
        {
          results: [
            { title: 'Moon buns', url: 'https://moon.example/r/buns' },
            { title: 'Star buns', url: 'https://moon.example/r/star' },
          ],
          site: siteOf('Moon'),
          status: 'ok',
        },
        { results: [], site: siteOf('Fog'), status: 'failed' },
      ],
    })
  })

  it('shows what each has between the foods and the create row', async () => {
    open()
    await typeIn('buns')
    expect(rows()).toEqual([
      'Bun(no data)',
      'Moon',
      'Moon buns',
      'Star buns',
      'Could not search Fog',
      '+ Create “buns”',
    ])
  })

  it('marks a recipe that is in the foods, and shows whole kcal', async () => {
    mocks.searchFoodItemsApi.mockResolvedValue([{ calories: 230.72259999999997, id: 'a', name: 'Bun' }])
    mocks.searchRecipeSitesApi.mockResolvedValue({
      sites: [
        {
          results: [{ food_item_id: 'a', title: 'Moon buns', url: 'https://moon.example/r/buns' }],
          site: siteOf('Moon'),
          status: 'ok',
        },
      ],
    })
    open()
    await typeIn('buns')
    expect(rows()).toEqual(['Bun231 kcal', 'Moon', 'Moon bunsIn your foods', '+ Create “buns”'])
  })

  it('says which recipes are private, and offers to sign in again where that has ended', async () => {
    const found = (id: string, visibility: string) => ({
      title: id,
      url: `https://moon.example/r/${id}`,
      visibility,
    })
    const secret = { ...found('Secret', 'private'), food_item_id: 'a' }
    mocks.searchRecipeSitesApi.mockResolvedValue({
      sites: [
        {
          results: [found('Open', 'public'), secret, found('Idea', 'draft')],
          site: siteOf('Moon'),
          status: 'ok',
        },
        { results: [], site: siteOf('Fog'), status: 'needs_sign_in' },
      ],
    })
    open()
    await typeIn('buns')
    expect(rows()).toEqual([
      'Bun(no data)',
      'Moon',
      'Open',
      'SecretPrivate · In your foods',
      'IdeaDraft',
      'Fog · Sign in again to search your private recipes',
      '+ Create “buns”',
    ])
    expect(root.querySelector('.autocomplete-site a')?.getAttribute('href')).toBe('/recipe-sites')
  })

  it('picks a recipe with a click, after the press has blurred the field', async () => {
    open()
    await typeIn('buns')
    act(() => input().blur())
    await settle(700)
    act(() => root.querySelectorAll('li')[2]?.click())
    expect(onPickRecipe).toHaveBeenCalledWith('https://moon.example/r/buns')
    expect(rows()).toEqual([])
  })

  it('takes the arrow keys through the recipes, past the headings', async () => {
    open()
    await typeIn('buns')
    const passed = [1, 2, 3, 4, 5].map(() => {
      press('ArrowDown')
      return active()
    })
    expect(passed).toEqual(['Bun(no data)', 'Moon buns', 'Star buns', '+ Create “buns”', '+ Create “buns”'])
    press('ArrowUp')
    press('Enter')
    expect(onPickRecipe).toHaveBeenCalledWith('https://moon.example/r/star')
  })

  it('keeps the active row when the sites answer above it', async () => {
    open()
    await typeIn('buns', 400)
    press('ArrowDown')
    press('ArrowDown')
    expect(active()).toBe('+ Create “buns”')
    await settle(400)
    expect(rows()).toContain('Moon buns')
    expect(active()).toBe('+ Create “buns”')
    press('Enter')
    expect(onCreate).toHaveBeenCalledWith('buns')
    expect(onPickRecipe).not.toHaveBeenCalled()
  })

  it('searches on Enter without waiting, when no row is active', async () => {
    open()
    await typeIn('buns', 0)
    press('Enter')
    await settle(0)
    expect(mocks.searchRecipeSitesApi).toHaveBeenCalledExactlyOnceWith('buns')
    expect(rows()).toContain('Moon buns')
  })

  it('does not search for a name that was there, or was picked', async () => {
    open('Moon buns')
    await settle(700)
    await typeIn('bun', 400)
    press('ArrowDown')
    press('Enter')
    expect(onSelect).toHaveBeenCalled()
    await settle(700)
    expect(mocks.searchRecipeSitesApi).not.toHaveBeenCalled()
  })
})
