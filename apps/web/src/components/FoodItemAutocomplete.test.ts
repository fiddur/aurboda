// @vitest-environment jsdom
import { h, render } from 'preact'
import { act } from 'preact/test-utils'
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'

const mocks = vi.hoisted(() => ({ searchFoodItemsApi: vi.fn() }))
vi.mock('../state/api', () => mocks)

import { FoodItemAutocomplete } from './FoodItemAutocomplete'

const address = 'https://byggvir.example/r/buns'
const root = document.createElement('div')
const onPickRecipe = vi.fn()

const show = (value: string, withRecipes = true) =>
  act(() =>
    render(
      h(FoodItemAutocomplete, {
        onChange: () => {},
        onCreate: vi.fn(),
        onSelect: () => {},
        value,
        ...(withRecipes && { onPickRecipe }),
      }),
      root,
    ),
  )
const input = () => root.querySelector('input') as HTMLInputElement
const focus = () => act(() => input().focus())
const press = (key: string) => act(() => void input().dispatchEvent(new KeyboardEvent('keydown', { key })))
const wait = () => act(async () => void (await vi.advanceTimersByTimeAsync(400)))
const rows = () => [...root.querySelectorAll('li')].map((li) => li.textContent)

describe('FoodItemAutocomplete with a recipe address', () => {
  beforeEach(() => {
    vi.useFakeTimers()
    document.body.append(root)
    mocks.searchFoodItemsApi.mockResolvedValue([{ id: 'a', name: 'Bun' }])
  })
  afterEach(() => {
    act(() => render(null, root))
    vi.useRealTimers()
    vi.resetAllMocks()
  })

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
