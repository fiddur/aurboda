// @vitest-environment jsdom
import type { FoodItemDetail } from '@aurboda/api-spec'

import { QueryClient, QueryClientProvider } from '@tanstack/react-query'
import { h, render } from 'preact'
import { LocationProvider, Route, Router } from 'preact-iso'
import { act } from 'preact/test-utils'
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'

const mocks = vi.hoisted(() => ({
  addFoodItemApi: vi.fn(),
  addRecipeSiteApi: vi.fn(),
  deleteMealApi: vi.fn(),
  fetchFoodItemDetailApi: vi.fn(),
  fetchFrequentFoodItemsApi: vi.fn(),
  fetchMeal: vi.fn(),
  fetchRecentRecipesApi: vi.fn(),
  fetchRecipeSitesApi: vi.fn(),
  fetchSensitivityFlags: vi.fn(),
  findFoodByBarcodeApi: vi.fn(),
  importRecipeApi: vi.fn(),
  previewRecipeApi: vi.fn(),
  searchFoodItemsApi: vi.fn(),
  searchRecipeSitesApi: vi.fn(),
  updateMealApi: vi.fn(),
}))
vi.mock('../../state/api', () => mocks)
vi.mock('../../state/auth', () => ({ auth: { value: { token: 'token', user: 'maja' } } }))
vi.mock('../EntityDetail/LocationInfo', () => ({ LocationInfo: () => null, MEAL_LOCATION_WINDOW_MS: 0 }))
vi.mock('../EntityDetail/NotesSection', () => ({ NotesSection: () => null }))
vi.mock('../Journal/JournalEntryRefs', () => ({ JournalEntryRefs: () => null }))

import { AddFood } from './AddFood'
import { MealDetail } from './MealDetail'

const root = document.createElement('div')

const BUN: FoodItemDetail = {
  calories: 90,
  created_at: '2026-12-01T00:00:00Z',
  default_quantity: 1,
  default_unit: 'st',
  effective_default_quantity: 2,
  id: 'bun',
  minimum_fields: ['calories'],
  name: 'Bun',
  portions: [
    {
      base_equivalent: 0.02,
      created_at: '2026-12-01T00:00:00Z',
      food_item_id: 'bun',
      id: 'gram',
      label_unit: 'g',
      sort_order: 0,
      updated_at: '2026-12-01T00:00:00Z',
    },
  ],
  updated_at: '2026-12-01T00:00:00Z',
} as unknown as FoodItemDetail

const APPLE = { ...BUN, calories: 50, id: 'apple', minimum_fields: [], name: 'Apple', portions: [] }

interface StoredItem {
  food_item_id?: string
  name: string
  quantity?: number
  unit?: string
}

let meal: { id: string; meal_type?: string; name?: string; time: Date; food_items: StoredItem[] }

const appleRow = { food_item_id: 'apple', name: 'Apple', quantity: 1, unit: 'st' }
/** Effects run when `act` ends, so a query that a new component starts needs a round of its own. */
const settle = async () => {
  for (let round = 0; round < 3; round++) await act(async () => void (await vi.advanceTimersByTimeAsync(700)))
}
const texts = (selector: string) => [...root.querySelectorAll(selector)].map((el) => el.textContent?.trim())
const button = (label: string) => {
  const found = [...document.querySelectorAll('button')].find((b) => b.textContent?.trim() === label)
  if (!found) throw new Error(`No button "${label}" in: ${document.body.textContent}`)
  return found
}
const click = async (element: HTMLElement) => {
  act(() => element.click())
  await settle()
}
const type = async (element: HTMLInputElement, value: string) => {
  act(() => {
    element.value = value
    element.dispatchEvent(new Event('input', { bubbles: true }))
  })
  await settle()
}
const field = () => root.querySelector('input[type=search]') as HTMLInputElement

const setPhone = (phone: boolean) => {
  window.matchMedia = ((media: string) => ({
    addEventListener: () => {},
    matches: phone && media === '(max-width: 639px)',
    media,
    removeEventListener: () => {},
  })) as unknown as typeof window.matchMedia
}

let client: QueryClient
const open = async (path: string) => {
  history.replaceState(null, '', path)
  client = new QueryClient({ defaultOptions: { queries: { retry: false, staleTime: 300_000 } } })
  act(() =>
    render(
      h(
        QueryClientProvider,
        { client },
        h(
          LocationProvider,
          null,
          h(Router, null, [
            h(Route, { component: AddFood, path: '/meals/:id/add' }),
            h(Route, { component: MealDetail, path: '/meals/:id' }),
          ]),
        ),
      ),
      root,
    ),
  )
  await settle()
}

beforeEach(() => {
  vi.useFakeTimers()
  document.body.append(root)
  setPhone(true)
  const kept = new Map<string, string>()
  vi.stubGlobal('localStorage', {
    getItem: (key: string) => kept.get(key) ?? null,
    setItem: (key: string, value: string) => void kept.set(key, value),
  })
  mocks.fetchRecipeSitesApi.mockResolvedValue([])
  window.scrollTo = () => {}
  meal = { food_items: [appleRow], id: 'm1', meal_type: 'lunch', time: new Date('2026-12-26T12:00:00Z') }
  mocks.fetchMeal.mockImplementation(async () => structuredClone(meal))
  mocks.updateMealApi.mockImplementation(async (_id: string, body: Partial<typeof meal>) => {
    meal = { ...meal, ...body }
    return structuredClone(meal)
  })
  mocks.fetchFoodItemDetailApi.mockImplementation(async (id: string) => (id === 'apple' ? APPLE : BUN))
  mocks.fetchFrequentFoodItemsApi.mockResolvedValue([{ food_item_id: 'bun', name: 'Bun' }])
  mocks.fetchRecentRecipesApi.mockResolvedValue([
    {
      calories: 90.4,
      calories_is_minimum: true,
      default_quantity: 1,
      default_unit: 'st',
      food_item_id: 'bun',
      host: 'byggvir.example',
      image_url: 'https://byggvir.example/buns.jpg',
      name: 'Moon buns',
    },
  ])
  mocks.fetchSensitivityFlags.mockResolvedValue([])
  mocks.searchFoodItemsApi.mockResolvedValue([{ calories: 90, id: 'bun', name: 'Bun' }])
})

afterEach(() => {
  act(() => render(null, root))
  vi.useRealTimers()
  vi.unstubAllGlobals()
  vi.resetAllMocks()
  Reflect.deleteProperty(navigator, 'clipboard')
})

describe('AddFood', () => {
  it('starts with the field focused, recent recipes and frequent foods', async () => {
    await open('/meals/m1/add')
    expect(texts('h1')).toEqual(['Add to Lunch'])
    expect(texts('.add-food-back')).toEqual(['‹ Lunch'])
    expect(document.activeElement).toBe(field())
    expect(texts('h2')).toEqual(['Recent recipes', 'Often in Lunch'])
    expect(texts('.add-food-row-text')).toEqual(['Moon bunsbyggvir.example · ≥ 90 kcal per st'])
    expect(mocks.fetchFrequentFoodItemsApi).toHaveBeenCalledWith({ limit: 8, meal_type: 'lunch' })
  })

  it('hides the lists that are empty, and names the meal by its name', async () => {
    meal.name = 'Fika'
    mocks.fetchFrequentFoodItemsApi.mockResolvedValue([])
    mocks.fetchRecentRecipesApi.mockResolvedValue([])
    await open('/meals/m1/add')
    expect(texts('h1')).toEqual(['Add to Fika'])
    expect(texts('h2')).toEqual([])
  })

  it('lists the results in the page, with "+ Create" last', async () => {
    mocks.searchFoodItemsApi.mockResolvedValue([{ calories: 90.41999999999999, id: 'bun', name: 'Bun' }])
    await open('/meals/m1/add')
    await type(field(), 'bu')
    expect(texts('.add-food-list li')).toEqual(['Bun90 kcal', '+ Create “bu”'])
    expect(texts('h2')).toEqual([])
  })

  it('adds a picked food at its default amount to the meal as it is by then', async () => {
    await open('/meals/m1/add')
    await type(field(), 'bu')
    await click(root.querySelector('.add-food-list button') as HTMLElement)
    expect(texts('h2')).toEqual(['Bun'])
    expect(texts('.add-food-macros')).toEqual(['≥ 180 kcal'])
    expect(mocks.updateMealApi).not.toHaveBeenCalled()

    const pear = { food_item_id: 'pear', name: 'Pear', quantity: 1, unit: 'st' }
    meal.food_items = [appleRow, pear, { name: 'Soup' }]
    await click(button('Add to Lunch'))
    expect(mocks.updateMealApi).toHaveBeenCalledTimes(1)
    expect(mocks.updateMealApi).toHaveBeenCalledWith(
      'm1',
      {
        food_items: [
          appleRow,
          pear,
          { name: 'Soup', quantity: undefined, unit: undefined },
          { food_item_id: 'bun', name: 'Bun', quantity: 2, unit: 'st' },
        ],
      },
      { replaces_knowingly: true },
    )
  })

  it('counts the amount in another unit', async () => {
    await open('/meals/m1/add')
    await click(button('Bun'))
    await act(async () => {
      const unit = root.querySelector('select') as HTMLSelectElement
      unit.value = 'gram'
      unit.dispatchEvent(new Event('change', { bubbles: true }))
    })
    const quantity = root.querySelector('input[type=number]') as HTMLInputElement
    await type(quantity, '')
    expect(button('Add to Lunch').disabled).toBe(true)
    await type(quantity, '100')
    expect(texts('.add-food-macros')).toEqual(['≥ 180 kcal'])
    await click(button('Add to Lunch'))
    expect(meal.food_items[1]).toEqual({
      food_item_id: 'bun',
      food_item_portion_id: 'gram',
      name: 'Bun',
      portion_count: 100,
    })
  })

  it('picks a recent recipe, and goes back to the lists', async () => {
    await open('/meals/m1/add')
    await click(root.querySelector('.add-food-row') as HTMLElement)
    expect(mocks.fetchFoodItemDetailApi).toHaveBeenCalledWith('bun')
    expect(button('Add to Lunch').disabled).toBe(false)
    await click(button('Choose another food'))
    expect(texts('h2')).toEqual(['Recent recipes', 'Often in Lunch'])
  })

  it('creates a food and picks it', async () => {
    mocks.addFoodItemApi.mockResolvedValue({ id: 'bun', name: 'Bu' })
    await open('/meals/m1/add')
    await type(field(), 'bu')
    await click(button('+ Create “bu”'))
    expect(mocks.addFoodItemApi).toHaveBeenCalledWith({ name: 'bu' })
    expect(texts('.add-food-panel h2')).toEqual(['Bun'])
  })

  it('looks a barcode up and says why it failed', async () => {
    mocks.searchFoodItemsApi.mockResolvedValue([])
    mocks.findFoodByBarcodeApi.mockRejectedValueOnce(new Error('No such product.'))
    await open('/meals/m1/add')
    await type(field(), '3017624010701')
    await click(button('Look up barcode 3017624010701 at Open Food Facts'))
    expect(texts('[role=alert]')).toEqual(['No such product.'])
    mocks.findFoodByBarcodeApi.mockResolvedValueOnce({ id: 'bun', name: 'Bun' })
    await click(button('Look up barcode 3017624010701 at Open Food Facts'))
    expect(texts('.add-food-panel h2')).toEqual(['Bun'])
  })

  it('opens the recipe card for an address and adds what it imports', async () => {
    mocks.previewRecipeApi.mockResolvedValue({
      format: 'byggvir',
      host: 'byggvir.example',
      ingredients: [],
      minimum_fields: [],
      missing_ingredients: [],
      nutrition_state: 'full',
      per_portion: { calories: 90 },
      title: 'Moon buns',
      url: 'https://byggvir.example/r/buns',
    })
    mocks.importRecipeApi.mockResolvedValue(BUN)
    await open('/meals/m1/add')
    await type(field(), 'https://byggvir.example/r/buns')
    await click(button('Get the recipe from byggvir.example'))
    expect(document.querySelector('[role=dialog] h2')?.textContent).toBe('Moon buns')
    await click(button('Add to Lunch'))
    expect(meal.food_items[1]).toEqual({ food_item_id: 'bun', name: 'Bun', quantity: 1, unit: 'st' })
    expect(texts('.meal-added-notice span')).toEqual(['Bun added to Lunch.'])
  })

  describe('with recipe sites', () => {
    const URL_BUNS = 'https://byggvir.example/r/buns'

    beforeEach(() => {
      const moon = { host: 'byggvir.example', id: 's1', name: 'Moon kitchen', search_kind: 'byggvir' }
      const fog = { ...moon, id: 's2', name: 'Fog' }
      mocks.fetchRecipeSitesApi.mockResolvedValue([moon, fog])
      mocks.searchRecipeSitesApi.mockResolvedValue({
        sites: [
          {
            results: [{ image_url: 'https://byggvir.example/img/1.jpg', title: 'Moon buns', url: URL_BUNS }],
            site: moon,
            status: 'ok',
          },
          { results: [], site: fog, status: 'failed' },
        ],
      })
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
    })

    it('shows what each site has after the foods, and opens the card of the one picked', async () => {
      await open('/meals/m1/add')
      await type(field(), 'buns')
      expect(texts('.add-food-list li')).toEqual(['Bun90 kcal', 'Moon buns', '+ Create “buns”'])
      expect(texts('h2')).toEqual(['Moon kitchen'])
      expect(texts('.add-food-site-failed')).toEqual(['Could not search Fog'])
      expect(root.querySelector('.add-food-picture')?.getAttribute('src')).toBe(
        'https://byggvir.example/img/1.jpg',
      )
      await click(button('Moon buns'))
      expect(mocks.previewRecipeApi).toHaveBeenCalledWith(URL_BUNS)
      expect(document.querySelector('[role=dialog] h2')?.textContent).toBe('Moon buns')

      await click(button('Cancel'))
      expect(field().value).toBe('buns')
      expect(texts('.add-food-list li')).toContain('Moon buns')
    })

    it('says which recipes are private, and offers to sign in again where that has ended', async () => {
      const [moon, fog] = await mocks.fetchRecipeSitesApi()
      const secret = { title: 'Secret buns', url: URL_BUNS, visibility: 'private' }
      mocks.searchRecipeSitesApi.mockResolvedValue({
        sites: [
          { results: [secret], site: moon, status: 'ok' },
          { results: [], site: fog, status: 'needs_sign_in' },
        ],
      })
      await open('/meals/m1/add')
      await type(field(), 'buns')
      expect(texts('.add-food-list li')).toContain('Secret bunsPrivate')
      expect(texts('h2')).toEqual(['Moon kitchen', 'Fog'])
      expect(texts('section a')).toEqual(['Sign in again to search your private recipes'])
    })

    it('marks a recipe as soon as it is in the foods, though the meal was not saved', async () => {
      mocks.importRecipeApi.mockImplementation(async () => {
        const { sites } = await mocks.searchRecipeSitesApi()
        const [found, ...others] = sites
        const results = found.results.map((result: object) => ({ ...result, food_item_id: 'bun' }))
        mocks.searchRecipeSitesApi.mockResolvedValue({ sites: [{ ...found, results }, ...others] })
        return BUN
      })
      mocks.updateMealApi.mockRejectedValueOnce(new Error('Offline.'))
      await open('/meals/m1/add')
      await type(field(), 'buns')
      await click(button('Moon buns'))
      await click(button('Add to Lunch'))
      expect(texts('.add-food-list li')).toContain('Moon bunsIn your foods')
    })

    it('searches them at once on Enter', async () => {
      await open('/meals/m1/add')
      act(() => {
        field().value = 'buns'
        field().dispatchEvent(new Event('input', { bubbles: true }))
      })
      act(() => void field().dispatchEvent(new KeyboardEvent('keydown', { bubbles: true, key: 'Enter' })))
      await act(async () => void (await vi.advanceTimersByTimeAsync(0)))
      expect(mocks.searchRecipeSitesApi).toHaveBeenCalledExactlyOnceWith('buns')
    })
  })

  it('links to the recipe sites', async () => {
    await open('/meals/m1/add')
    expect(root.querySelector('a[href="/recipe-sites"]')?.textContent).toBe('Recipe sites')
  })

  it('pastes an address, and focuses the field when the clipboard cannot be read', async () => {
    await open('/meals/m1/add')
    act(() => field().blur())
    await click(button('Paste a recipe address'))
    expect(document.activeElement).toBe(field())

    const readText = vi.fn().mockRejectedValueOnce(new Error('denied'))
    Object.defineProperty(navigator, 'clipboard', { configurable: true, value: { readText } })
    act(() => field().blur())
    await click(button('Paste a recipe address'))
    expect(document.activeElement).toBe(field())

    readText.mockResolvedValueOnce(' https://byggvir.example/r/buns\n')
    await click(button('Paste a recipe address'))
    expect(field().value).toBe('https://byggvir.example/r/buns')
    expect(texts('.add-food-list li')).toEqual(['Get the recipe from byggvir.example'])
  })

  it('stays with the food when the meal cannot be saved', async () => {
    mocks.updateMealApi.mockRejectedValueOnce(new Error('Offline.'))
    await open('/meals/m1/add')
    await click(button('Bun'))
    await click(button('Add to Lunch'))
    expect(texts('[role=alert]')[0]).toContain('Bun was not added. Offline.')
    await click(button('Try again'))
    expect(texts('.meal-added-notice span')).toEqual(['Bun added to Lunch.'])
  })

  it('adds nothing when the person goes back while the meal is read', async () => {
    await open('/meals/m1/add')
    await click(button('Bun'))
    let answer: (m: typeof meal) => void = () => {}
    mocks.fetchMeal.mockReturnValueOnce(new Promise((resolve) => (answer = resolve)))
    await click(button('Add to Lunch'))
    await click(root.querySelector('.add-food-back') as HTMLElement)
    answer(meal)
    await settle()
    expect(mocks.updateMealApi).not.toHaveBeenCalled()
    expect(location.pathname).toBe('/meals/m1')
  })
})

describe('the meal page after adding', () => {
  const addBun = async () => {
    await open('/meals/m1/add')
    await click(button('Bun'))
    await click(button('Add to Lunch'))
  }

  it('says what was added, once, and undoes it', async () => {
    const entries = history.length
    await addBun()
    expect(location.href).toMatch(/\/meals\/m1$/)
    expect(history.length).toBe(entries)
    expect(texts('.meal-added-notice[role=status] span')).toEqual(['Bun added to Lunch.'])
    expect(texts('.food-item-edit-row')).toHaveLength(2)

    await click(button('Undo'))
    expect(meal.food_items).toEqual([appleRow])
    expect(texts('.meal-added-notice')).toEqual([])
    expect(texts('.food-item-edit-row')).toHaveLength(1)
  })

  it('does not say it about another meal opened next', async () => {
    await addBun()
    meal = { ...meal, food_items: [appleRow], id: 'm2' }
    history.pushState(null, '', '/meals/m2')
    act(() => void dispatchEvent(new PopStateEvent('popstate')))
    await settle()
    expect(texts('.food-item-edit-row')).toHaveLength(1)
    expect(texts('.meal-added-notice')).toEqual([])
  })

  it('drops the line on the next edit', async () => {
    await addBun()
    await type(root.querySelector('.food-num-input') as HTMLInputElement, '3')
    expect(texts('.meal-added-notice')).toEqual([])
    expect(meal.food_items).toHaveLength(2)
  })
})

describe('the offer to list the site of a recipe added', () => {
  const offer = () => texts('.meal-site-offer > span')
  const addBun = async () => {
    await open('/meals/m1/add')
    await click(button('Bun'))
    await click(button('Add to Lunch'))
  }

  beforeEach(() => {
    const recipe_source = { host: 'byggvir.example' }
    mocks.fetchFoodItemDetailApi.mockImplementation(async (id: string) =>
      id === 'apple' ? APPLE : { ...BUN, recipe_source },
    )
  })

  it('is made below what was added, and lists the site', async () => {
    mocks.addRecipeSiteApi.mockRejectedValueOnce(new Error('The page could not be read'))
    await addBun()
    expect(texts('.meal-added-notice span')).toEqual(['Bun added to Lunch.'])
    expect(root.querySelector('.meal-added-notice + .meal-site-offer')).not.toBeNull()
    expect(offer()).toEqual(['Add byggvir.example to your recipe sites?'])
    await click(button('Add'))
    expect(texts('.meal-site-offer [role=alert]')).toEqual(['The page could not be read'])

    mocks.addRecipeSiteApi.mockResolvedValueOnce({ host: 'byggvir.example', id: 's1', name: 'Moon kitchen' })
    await click(button('Add'))
    expect(mocks.addRecipeSiteApi).toHaveBeenLastCalledWith('https://byggvir.example')
    expect(offer()).toEqual(['Moon kitchen is in your recipe sites.'])
  })

  it('goes when the recipe is taken off the meal', async () => {
    await addBun()
    expect(offer()).toHaveLength(1)
    await click(button('Undo'))
    expect(offer()).toEqual([])
  })

  it('is made once for a site', async () => {
    await addBun()
    await click(button('Not now'))
    expect(offer()).toEqual([])
    expect(texts('.meal-added-notice')).toHaveLength(1)
    act(() => render(null, root))
    await addBun()
    expect(offer()).toEqual([])
    expect(mocks.addRecipeSiteApi).not.toHaveBeenCalled()
  })

  it('is not made for a listed site, nor for a food that is no recipe', async () => {
    for (const host of ['byggvir.example', 'www.byggvir.example']) {
      mocks.fetchRecipeSitesApi.mockResolvedValue([{ host, id: 's1', search_kind: null }])
      await addBun()
      expect(offer()).toEqual([])
      act(() => render(null, root))
    }
    mocks.fetchRecipeSitesApi.mockResolvedValue([])
    mocks.fetchFoodItemDetailApi.mockResolvedValue(BUN)
    await addBun()
    expect(offer()).toEqual([])
  })

  it('is made for a recipe added in the row of the meal page too', async () => {
    setPhone(false)
    mocks.previewRecipeApi.mockResolvedValue({
      format: 'byggvir',
      host: 'byggvir.example',
      ingredients: [],
      minimum_fields: [],
      missing_ingredients: [],
      nutrition_state: 'full',
      per_portion: { calories: 90 },
      title: 'Moon buns',
      url: 'https://byggvir.example/r/buns',
    })
    mocks.importRecipeApi.mockResolvedValue({ ...BUN, recipe_source: { host: 'byggvir.example' } })
    await open('/meals/m1')
    expect(offer()).toEqual([])
    await click(button('+ Add food item'))
    const name = [...root.querySelectorAll<HTMLInputElement>('.food-autocomplete input')].at(-1)!
    act(() => name.focus())
    await type(name, 'https://byggvir.example/r/buns')
    await click(root.querySelector('.autocomplete-recipe') as HTMLElement)
    await click(button('Add to Lunch'))
    expect(offer()).toEqual(['Add byggvir.example to your recipe sites?'])
  })
})

describe('a food added elsewhere while the meal page is open', () => {
  const bunRow = { food_item_id: 'bun', name: 'Bun', quantity: 2, unit: 'st' }
  const rows = () => root.querySelectorAll('.food-item-edit-row').length
  const addElsewhere = async () => {
    meal = { ...meal, food_items: [...meal.food_items, bunRow] }
    act(() => void client.setQueryData(['meal', 'm1'], structuredClone(meal)))
    await settle()
  }

  it('shows when the add page was left with its save on the way, and a later edit keeps it', async () => {
    await open('/meals/m1/add')
    await click(button('Bun'))
    let store: () => void = () => {}
    mocks.updateMealApi.mockImplementationOnce(async (_id: string, body: Partial<typeof meal>) => {
      await new Promise<void>((resolve) => (store = resolve))
      meal = { ...meal, ...body }
      return structuredClone(meal)
    })
    await click(button('Add to Lunch'))
    await click(root.querySelector('.add-food-back') as HTMLElement)
    expect(rows()).toBe(1)
    store()
    await settle()
    expect(rows()).toBe(2)
    expect(texts('.meal-added-notice')).toEqual([])

    await type(root.querySelector('.food-num-input') as HTMLInputElement, '3')
    expect(meal.food_items).toEqual([{ ...appleRow, quantity: 3 }, bunRow])
  })

  it('does not take the place of an edit that could not be stored', async () => {
    await open('/meals/m1')
    mocks.updateMealApi.mockRejectedValueOnce(new Error('Offline.'))
    await type(root.querySelector('.food-num-input') as HTMLInputElement, '3')
    await addElsewhere()
    expect(rows()).toBe(1)
    expect((root.querySelector('.food-num-input') as HTMLInputElement).value).toBe('3')
  })

  it('does not take the place of a row being typed', async () => {
    setPhone(false)
    await open('/meals/m1')
    await click(button('+ Add food item'))
    await addElsewhere()
    expect(texts('.food-item-edit-row')).toHaveLength(2)
    expect(texts('.food-item-edit-row a')).toHaveLength(1)
  })

  it('is taken after the page has stored an edit of its own', async () => {
    await open('/meals/m1')
    await type(root.querySelector('.food-num-input') as HTMLInputElement, '3')
    await addElsewhere()
    expect(rows()).toBe(2)
  })
})

describe('the add control on the meal page', () => {
  const link = () => root.querySelector('a.btn-add-item') as HTMLAnchorElement

  it('adds a row in place on a wide screen', async () => {
    setPhone(false)
    await open('/meals/m1')
    expect(link()).toBeNull()
    await click(button('+ Add food item'))
    expect(texts('.food-item-edit-row')).toHaveLength(2)
  })

  it('links to the page on a phone', async () => {
    await open('/meals/m1')
    expect(link().getAttribute('href')).toBe('/meals/m1/add')
    await click(link())
    expect(texts('h1')).toEqual(['Add to Lunch'])
  })

  it('goes one step back after adding, so the meal is in the history once', async () => {
    const back = vi.spyOn(history, 'back').mockImplementation(() => {})
    await open('/meals/m1')
    await click(link())
    expect(location.search).toBe('')
    expect(history.state).toEqual({ fromMeal: 'm1' })
    await click(button('Bun'))
    await click(button('Add to Lunch'))
    expect(back).toHaveBeenCalledOnce()
    expect(location.pathname).toBe('/meals/m1/add')
    expect(sessionStorage.getItem('mealAdded')).toBe(JSON.stringify({ index: 1, mealId: 'm1' }))
    back.mockRestore()
    sessionStorage.clear()
  })

  it('takes no step back for an entry that another meal marked, or none', async () => {
    const back = vi.spyOn(history, 'back').mockImplementation(() => {})
    await open('/meals/m1/add?from=meal')
    history.replaceState({ fromMeal: 'm2' }, '')
    await click(root.querySelector('.add-food-back') as HTMLElement)
    expect(back).not.toHaveBeenCalled()
    expect(location.pathname).toBe('/meals/m1')
    back.mockRestore()
  })

  it('does not open the page when the person left while the edit was stored', async () => {
    await open('/meals/m1')
    act(() => {
      const quantity = root.querySelector('.food-num-input') as HTMLInputElement
      quantity.value = '3'
      quantity.dispatchEvent(new Event('input', { bubbles: true }))
    })
    let store: () => void = () => {}
    mocks.updateMealApi.mockImplementationOnce(async (_id: string, body: Partial<typeof meal>) => {
      await new Promise<void>((resolve) => (store = resolve))
      meal = { ...meal, ...body }
      return meal
    })
    await click(link())
    act(() => render(null, root))
    store()
    await settle()
    expect(location.pathname).toBe('/meals/m1')
  })

  it('goes one step back from the back link too', async () => {
    const back = vi.spyOn(history, 'back').mockImplementation(() => {})
    await open('/meals/m1')
    await click(link())
    await click(root.querySelector('.add-food-back') as HTMLElement)
    expect(back).toHaveBeenCalledOnce()
    expect(mocks.updateMealApi).not.toHaveBeenCalled()
    back.mockRestore()
  })

  it('asks for a missing amount instead of leaving', async () => {
    meal.food_items = [{ ...appleRow, food_item_id: 'bun', name: 'Bun' }]
    await open('/meals/m1')
    const unit = root.querySelector('.food-portion-picker') as HTMLSelectElement
    act(() => {
      unit.value = 'gram'
      unit.dispatchEvent(new Event('change', { bubbles: true }))
    })
    await type(root.querySelector('.food-num-input') as HTMLInputElement, '')
    await click(link())
    expect(location.pathname).toBe('/meals/m1')
    expect(texts('.food-items-error')).toEqual(['Fill in how much Bun first.'])
  })

  it('marks the minimums a save answers on the rows', async () => {
    meal.food_items = [{ ...appleRow, calories: 50 } as StoredItem]
    await open('/meals/m1')
    expect(texts('[title="at least"]')).toEqual([])
    mocks.fetchMeal.mockImplementation(async () => {
      throw new Error('not reloaded')
    })
    mocks.updateMealApi.mockImplementation(async (_id: string, body: Partial<typeof meal>) => ({
      ...meal,
      ...body,
      food_items: [{ ...appleRow, minimum_fields: ['calories'], quantity: 3 }],
    }))
    await type(root.querySelector('.food-num-input') as HTMLInputElement, '3')
    expect(texts('.food-row-macros-display [title="at least"]')).toEqual(['≥'])
  })

  it('stores a pending edit before the page opens', async () => {
    await open('/meals/m1')
    const quantity = root.querySelector('.food-num-input') as HTMLInputElement
    act(() => {
      quantity.value = '3'
      quantity.dispatchEvent(new Event('input', { bubbles: true }))
    })
    let store: () => void = () => {}
    mocks.updateMealApi.mockImplementationOnce(async (_id: string, body: Partial<typeof meal>) => {
      await new Promise<void>((resolve) => (store = resolve))
      meal = { ...meal, ...body }
      return meal
    })
    await click(link())
    expect(location.pathname).toBe('/meals/m1')
    store()
    await settle()
    expect(location.pathname).toBe('/meals/m1/add')
    expect(meal.food_items).toEqual([{ ...appleRow, quantity: 3 }])
  })

  it('stays when the edit cannot be stored, and tries it again on the next tap', async () => {
    await open('/meals/m1')
    mocks.updateMealApi.mockRejectedValueOnce(new Error('Offline.'))
    await type(root.querySelector('.food-num-input') as HTMLInputElement, '3')
    mocks.updateMealApi.mockRejectedValueOnce(new Error('Offline.'))
    await click(link())
    expect(location.pathname).toBe('/meals/m1')
    expect(texts('.food-items-error')).toEqual(['The last changes could not be saved. Try again.'])
    await click(link())
    expect(location.pathname).toBe('/meals/m1/add')
    expect(meal.food_items).toEqual([{ ...appleRow, quantity: 3 }])
  })
})
