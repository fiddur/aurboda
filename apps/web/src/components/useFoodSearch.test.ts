// @vitest-environment jsdom
import { h, render } from 'preact'
import { act } from 'preact/test-utils'
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'

const mocks = vi.hoisted(() => ({ searchFoodItemsApi: vi.fn() }))
vi.mock('../state/api', () => mocks)

import { type FoodSearchOptions, useFoodSearch } from './useFoodSearch'

const root = document.createElement('div')
let search: ReturnType<typeof useFoodSearch>
const onCreate = vi.fn()
const onLookupBarcode = vi.fn()

function Probe(props: FoodSearchOptions) {
  search = useFoodSearch(props)
  return null
}

const show = (text: string, options: Partial<FoodSearchOptions> = {}) =>
  act(() =>
    render(h(Probe, { active: true, onCreate, onLookupBarcode, takesRecipes: true, text, ...options }), root),
  )
const wait = () => act(async () => void (await vi.advanceTimersByTimeAsync(400)))

describe('useFoodSearch', () => {
  beforeEach(() => {
    vi.useFakeTimers()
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
})
