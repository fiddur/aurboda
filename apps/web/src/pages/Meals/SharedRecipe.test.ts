// @vitest-environment jsdom
import type { AddMealBody, FoodItemDetail, UpdateMealBody } from '@aurboda/api-spec'

import { signal } from '@preact/signals'
import { QueryClient, QueryClientProvider } from '@tanstack/react-query'
import { h, render } from 'preact'
import { LocationProvider, Route, Router, useLocation } from 'preact-iso'
import { act } from 'preact/test-utils'
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'

const mocks = vi.hoisted(() => ({
  addMealApi: vi.fn(),
  fetchMeal: vi.fn(),
  fetchMeals: vi.fn(),
  fetchUserSettings: vi.fn(),
  importRecipeApi: vi.fn(),
  previewRecipeApi: vi.fn(),
  updateMealApi: vi.fn(),
}))
vi.mock('../../state/api', () => mocks)
const state = vi.hoisted(() => ({ auth: { value: { token: 't' as string | undefined } } }))
vi.mock('../../state/auth', () => state)

import { nextFromQuery } from '../../utils/oidc'
import { SharedRecipe } from './SharedRecipe'

const URL_BUNS = 'https://byggvir.example/r/buns?key=a&b=c'
const SHARE = `/meals/share?${new URLSearchParams({ text: `Moon buns ${URL_BUNS}`, title: 'Moon buns' })}`
const BUN = {
  default_quantity: 1,
  default_unit: 'st',
  id: 'bun',
  name: 'Bun',
  portions: [],
} as unknown as FoodItemDetail
const bunRow = { food_item_id: 'bun', name: 'Bun', quantity: 1, unit: 'st' }
const appleRow = { food_item_id: 'apple', name: 'Apple', quantity: 1, unit: 'st' }

interface StoredMeal {
  id: string
  meal_type: string
  time: Date
  food_items: unknown[]
}
let meals: StoredMeal[]
const mealOf = (id: string, meal_type: string, hour: number, day = 26): StoredMeal => ({
  food_items: [appleRow],
  id,
  meal_type,
  time: new Date(2026, 11, day, hour),
})

const root = document.createElement('div')
let query: Record<string, string> = {}
const Elsewhere = () => {
  query = useLocation().query
  return null
}
const settle = async () => {
  for (let round = 0; round < 4; round++) await act(async () => void (await vi.advanceTimersByTimeAsync(50)))
}
const texts = (selector: string) => [...root.querySelectorAll(selector)].map((el) => el.textContent?.trim())
const button = (label: string) => {
  const found = [...root.querySelectorAll('button')].find((b) => b.textContent?.trim() === label)
  if (!found) throw new Error(`No button "${label}" in: ${root.textContent}`)
  return found
}
const click = async (element: HTMLElement) => {
  act(() => element.click())
  await settle()
}
const change = async (selector: string, value: string, event = 'change') => {
  act(() => {
    const element = root.querySelector(selector) as HTMLInputElement
    element.value = value
    element.dispatchEvent(new Event(event, { bubbles: true }))
  })
  await settle()
}
const mealSelect = () => root.querySelector('select') as HTMLSelectElement

const open = async (path: string) => {
  history.replaceState(null, '', path)
  const client = new QueryClient({ defaultOptions: { queries: { retry: false } } })
  act(() =>
    render(
      h(
        QueryClientProvider,
        { client },
        h(
          LocationProvider,
          null,
          h(Router, null, [
            h(Route, { component: SharedRecipe, path: '/meals/share' }),
            h(Route, { component: Elsewhere, default: true }),
          ]),
        ),
      ),
      root,
    ),
  )
  await settle()
}

beforeEach(() => {
  vi.useFakeTimers({ now: new Date(2026, 11, 26, 12, 30) })
  document.body.append(root)
  window.scrollTo = () => {}
  sessionStorage.clear()
  state.auth = signal({ token: 't' })
  meals = []
  mocks.fetchUserSettings.mockResolvedValue({ meal_slots: [] })
  mocks.fetchMeals.mockImplementation(async ({ start, end }: { start: string; end: string }) => ({
    meals: meals.filter(({ time }) => time >= new Date(start) && time <= new Date(end)),
  }))
  mocks.fetchMeal.mockImplementation(async (id: string) => meals.find((meal) => meal.id === id))
  mocks.updateMealApi.mockImplementation(async (id: string, body: UpdateMealBody) => ({
    ...meals.find((meal) => meal.id === id),
    ...body,
  }))
  mocks.addMealApi.mockImplementation(async (body: AddMealBody) => body)
  mocks.previewRecipeApi.mockResolvedValue({
    format: 'byggvir',
    host: 'byggvir.example',
    ingredients: [],
    minimum_fields: [],
    missing_ingredients: [],
    nutrition_state: 'full',
    per_portion: { calories: 90 },
    title: 'Moon buns',
    url: URL_BUNS,
  })
  mocks.importRecipeApi.mockResolvedValue(BUN)
})

afterEach(() => {
  act(() => render(null, root))
  vi.useRealTimers()
  vi.resetAllMocks()
})

describe('SharedRecipe', () => {
  it('proposes the meal of the hour and shows the recipe of the address in the text', async () => {
    await open(SHARE)
    expect(mealSelect().value).toBe('lunch')
    expect((root.querySelector('input[type=date]') as HTMLInputElement).value).toBe('2026-12-26')
    expect(mocks.previewRecipeApi).toHaveBeenCalledWith(URL_BUNS)
    expect(texts('.recipe-card h2')).toEqual(['Moon buns'])
    expect(button('Add to Lunch').disabled).toBe(false)
  })

  it("offers the person's own meal slots", async () => {
    mocks.fetchUserSettings.mockResolvedValue({
      meal_slots: [
        { default_hour: 11, name: 'Brunch' },
        { default_hour: 14, name: 'Fika' },
      ],
    })
    await open(SHARE)
    expect(texts('option')).toEqual(['Brunch', 'Fika'])
    expect(button('Add to Brunch')).toBeTruthy()
  })

  it('appends to the latest meal of the type that day, and leaves word for its page', async () => {
    meals = [mealOf('late', 'lunch', 14), mealOf('early', 'lunch', 11), mealOf('snack', 'snack', 16)]
    const entries = history.length
    await open(SHARE)
    await click(button('Add to Lunch'))
    expect(mocks.updateMealApi).toHaveBeenCalledExactlyOnceWith(
      'late',
      { food_items: [appleRow, bunRow] },
      { replaces_knowingly: true },
    )
    expect(mocks.addMealApi).not.toHaveBeenCalled()
    expect(location.pathname).toBe('/meals/late')
    expect(history.length).toBe(entries)
    expect(sessionStorage.getItem('mealAdded')).toBe(JSON.stringify({ index: 1, mealId: 'late' }))
  })

  it('creates the meal when the chosen day has none of the type', async () => {
    meals = [mealOf('today', 'dinner', 18)]
    await open(SHARE)
    await change('select', 'dinner')
    await change('input[type=date]', '2026-12-24', 'input')
    await click(button('Add to Dinner'))
    expect(mocks.addMealApi).toHaveBeenCalledExactlyOnceWith({
      food_items: [bunRow],
      id: expect.any(String),
      meal_type: 'dinner',
      source: 'manual',
      time: new Date(2026, 11, 24, 18).toISOString(),
    })
    const { id } = mocks.addMealApi.mock.calls[0]![0]
    expect(location.pathname).toBe(`/meals/${id}`)
    expect(sessionStorage.getItem('mealAdded')).toBe(JSON.stringify({ index: 0, mealId: id }))
  })

  it('adds nothing while there is no date', async () => {
    await open(SHARE)
    await change('input[type=date]', '', 'input')
    expect((root.querySelector('input[type=date]') as HTMLInputElement).value).toBe('')
    expect(button('Add to Lunch').disabled).toBe(true)
    expect(texts('[role=alert]')).toEqual(['Choose a date'])
    await change('input[type=date]', '2026-12-24', 'input')
    expect(texts('[role=alert]')).toEqual([])
    await click(button('Add to Lunch'))
    expect(mocks.addMealApi).toHaveBeenCalledExactlyOnceWith(
      expect.objectContaining({ time: new Date(2026, 11, 24, 12).toISOString() }),
    )
  })

  it('keeps the recipe when the meal could not be saved, to try again', async () => {
    mocks.addMealApi.mockRejectedValueOnce(new Error('Offline.'))
    await open(SHARE)
    await click(button('Add to Lunch'))
    expect(texts('[role=alert]')[0]).toContain('Bun was not added. Offline.')
    await click(button('Try again'))
    expect(mocks.importRecipeApi).toHaveBeenCalledTimes(1)
    expect(location.pathname).toMatch(/^\/meals\/.+/)
  })

  it('goes to the meals when the card is closed without adding', async () => {
    await open(SHARE)
    await click(button('Cancel'))
    expect(location.pathname).toBe('/meals')
    expect(mocks.importRecipeApi).not.toHaveBeenCalled()
  })

  it('asks for the address when none was shared', async () => {
    await open('/meals/share?text=Moon%20buns')
    expect(root.textContent).toContain('Nothing that was shared looks like a web address.')
    await change('input', 'moon buns', 'input')
    await click(button('Get the recipe'))
    expect(texts('[role=alert]')).toEqual(['That is not a web address.'])
    await change('input', 'byggvir.example/r/buns', 'input')
    await click(button('Get the recipe'))
    expect(mocks.previewRecipeApi).toHaveBeenCalledWith('https://byggvir.example/r/buns')
    expect(texts('.recipe-card h2')).toEqual(['Moon buns'])
  })

  it('sends a visitor to the login, which comes back with everything that was shared', async () => {
    state.auth = signal({ token: undefined })
    await open(SHARE)
    expect(location.pathname).toBe('/login')
    expect(nextFromQuery(query.next)).toBe(SHARE)
    expect(mocks.previewRecipeApi).not.toHaveBeenCalled()
  })
})
