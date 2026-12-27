// @vitest-environment jsdom
import type {
  FoodItemDetail,
  RecipeIngredientCandidate,
  RecipeIngredients,
  RecipePreview,
} from '@aurboda/api-spec'

import { h, render } from 'preact'
import { act } from 'preact/test-utils'
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'

const mocks = vi.hoisted(() => ({
  fetchFoodItemDetailApi: vi.fn(),
  importRecipeApi: vi.fn(),
  matchRecipeIngredientsApi: vi.fn(),
  previewRecipeApi: vi.fn(),
}))

// react-query's own build imports React, which only the bundler maps to Preact.
vi.mock('@tanstack/react-query', async () => {
  const { useEffect, useState } = await import('preact/hooks')
  return {
    useMutation: ({ mutationFn }: { mutationFn: (v: unknown) => Promise<unknown> }) => {
      const [state, setState] = useState<{ error?: unknown; isPending: boolean }>({ isPending: false })
      const mutate = (vars: unknown, options?: { onSuccess: (result: unknown) => void }) => {
        setState({ isPending: true })
        mutationFn(vars).then(
          (result) => {
            setState({ isPending: false })
            options?.onSuccess(result)
          },
          (error: unknown) => setState({ error, isPending: false }),
        )
      }
      return { ...state, mutate }
    },
    useQuery: ({ queryFn }: { queryFn: () => Promise<unknown> }) => {
      const [state, setState] = useState<{ data?: unknown; error?: unknown }>({})
      const refetch = async () => {
        try {
          setState({ data: await queryFn() })
        } catch (error) {
          setState((known) => ({ data: known.data, error }))
          throw error
        }
      }
      useEffect(() => {
        refetch().catch(() => {})
      }, [])
      return { ...state, refetch }
    },
    useQueryClient: () => ({ invalidateQueries: async () => {} }),
  }
})
vi.mock('../state/api', () => mocks)
// Its search has tests of its own: here a food is picked by its id.
vi.mock('./FoodItemAutocomplete', () => ({
  FoodItemAutocomplete: ({
    label,
    value,
    onChange,
    onSelect,
  }: {
    label: string
    value: string
    onChange: (text: string) => void
    onSelect: (item: { id: string; name: string }) => void
  }) =>
    h('input', {
      'aria-label': label,
      class: 'food',
      onInput: (e: Event) => {
        const id = (e.target as HTMLInputElement).value
        onChange(`Food ${id}`)
        onSelect({ id, name: `Food ${id}` })
      },
      value,
    }),
}))

import { RecipeCard } from './RecipeCard'

const url = 'https://food.example/pancakes'
const preview = (overrides: Partial<RecipePreview> = {}): RecipePreview => ({
  format: 'schema_org',
  host: 'food.example',
  ingredients: ['3 dl vetemjöl', '3 ägg', '1 dl vatten'],
  minimum_fields: [],
  missing_ingredients: [],
  nutrition_state: 'none',
  servings: 4,
  title: 'Pancakes',
  url,
  ...overrides,
})
const flour: RecipeIngredientCandidate = {
  default_quantity: 100,
  default_unit: 'g',
  food_item_id: 'flour',
  name: 'Vetemjöl',
  nutrients: { calories: 350, protein: 10 },
  portions: [{ base_equivalent: 60, id: 'flour-dl', label_unit: 'dl' }],
  remembered: false,
  source: 'manual',
}
const egg: RecipeIngredientCandidate = {
  ...flour,
  food_item_id: 'egg',
  name: 'Ägg',
  nutrients: { calories: 140, protein: 12 },
  portions: [{ base_equivalent: 50, id: 'egg-st', label_unit: 'st' }],
  suggested: { food_item_portion_id: 'egg-st', portion_count: 4 },
}
const answer = (overrides: Partial<RecipeIngredients> = {}): RecipeIngredients => ({
  lines: [
    {
      adds_nothing: false,
      amount: 3,
      candidates: [flour],
      line: '3 dl vetemjöl',
      name: 'vetemjöl',
      unit: 'dl',
    },
    { adds_nothing: false, amount: 4, candidates: [egg], line: '4 ägg', name: 'ägg' },
    { adds_nothing: true, amount: 1, candidates: [], line: '1 dl vatten', name: 'vatten', unit: 'dl' },
  ],
  servings: 4,
  title: 'Pancakes',
  ...overrides,
})
const imported = (overrides: Partial<FoodItemDetail> = {}) =>
  ({
    default_quantity: 4,
    default_unit: 'portion',
    id: 'p',
    name: 'Pancakes',
    portions: [{ base_equivalent: 4, food_item_id: 'p', id: 'whole', label_unit: 'recipe' }],
    ...overrides,
  }) as unknown as FoodItemDetail

// A radio button tells of a change only in the document.
const root = document.body.appendChild(document.createElement('div'))
const onAdd = vi.fn()
const settle = () => act(() => new Promise<void>((resolve) => setTimeout(resolve, 0)))
const change = async (element: HTMLInputElement | HTMLSelectElement, value: string, event = 'input') => {
  act(() => {
    element.value = value
    element.dispatchEvent(new Event(event, { bubbles: true }))
  })
  await settle()
}
const all = <T extends HTMLElement>(selector: string) => [...root.querySelectorAll<T>(selector)]
const visible = (element: HTMLElement) => !element.closest('[hidden]')
const button = (text: string, at = 0) =>
  all<HTMLButtonElement>('button').filter((b) => b.textContent === text && visible(b))[at]
const press = async (text: string, at = 0) => {
  act(() => button(text, at).click())
  await settle()
}
const choose = async (label: string) => {
  const radio = all('.recipe-card-choices label').find((l) => l.textContent?.trim() === label)
  act(() => radio?.querySelector('input')?.click())
  await settle()
}
const rows = () =>
  all('.recipe-ingredient').map((row) => [
    row.querySelector('.recipe-ingredient-text')?.textContent,
    row.querySelector('.recipe-ingredient-energy')?.textContent,
  ])
const count = () => root.querySelector('.recipe-ingredients-count')?.textContent
const values = () =>
  all('.recipe-card-values > div')
    .filter(visible)
    .map((row) => row.textContent)
const amounts = () => all<HTMLInputElement>('.recipe-ingredient-amount')
const open = async (lines: RecipeIngredients = answer(), recipe = preview()) => {
  mocks.previewRecipeApi.mockResolvedValue(recipe)
  mocks.matchRecipeIngredientsApi.mockResolvedValue(lines)
  act(() => render(h(RecipeCard, { inline: true, mealLabel: 'Lunch', onAdd, onClose: () => {}, url }), root))
  await settle()
  await choose('Match the ingredients')
}

describe('matching the ingredients', () => {
  beforeEach(() => {
    mocks.importRecipeApi.mockResolvedValue(imported())
  })
  afterEach(() => {
    act(() => render(null, root))
    vi.resetAllMocks()
  })

  it('has a row for each line there is something to count in, with the best food filled in', async () => {
    await open()
    expect(mocks.matchRecipeIngredientsApi).toHaveBeenCalledExactlyOnceWith(url)
    expect(rows()).toEqual([
      ['3 dl vetemjöl', ''],
      ['4 ägg', '280 kcal'],
    ])
    expect(all<HTMLInputElement>('.food').map((input) => input.value)).toEqual(['Vetemjöl', 'Ägg'])
    expect(amounts().map((input) => [input.value, input.placeholder])).toEqual([
      ['', 'How much is 3 dl?'],
      ['4', 'How much is 4?'],
    ])
    expect(all<HTMLSelectElement>('select').map((s) => s.selectedOptions[0].textContent)).toEqual(['g', 'st'])
    expect(count()).toBe('1 of 2 ingredients is not counted yet, so the numbers are at least these.')
    expect(values()).toEqual(['Calories≥ 70 kcal', 'Protein≥ 6.0 g'])
  })

  it('counts an amount that is typed, and sends the matches', async () => {
    await open()
    await change(amounts()[0], '180')
    expect(rows()[0]).toEqual(['3 dl vetemjöl', '630 kcal'])
    expect(count()).toBe('All 2 ingredients are counted.')
    expect(values()).toEqual(['Calories228 kcal', 'Protein10.5 g'])
    await press('+')
    expect(values()[0]).toBe('Calories455 kcal')
    await press('Add to Lunch')
    expect(mocks.importRecipeApi).toHaveBeenCalledExactlyOnceWith({
      ingredients: [
        { food_item_id: 'flour', line: '3 dl vetemjöl', quantity: 180, unit: 'g' },
        { food_item_id: 'egg', food_item_portion_id: 'egg-st', line: '4 ägg', portion_count: 4 },
      ],
      url,
    })
    expect(onAdd).toHaveBeenCalledWith(imported(), { quantity: 2, unit: 'portion' })
  })

  it('counts in the unit that is chosen', async () => {
    await open()
    await change(amounts()[0], '3')
    await change(all<HTMLSelectElement>('select')[0], 'flour-dl', 'change')
    expect(rows()[0]).toEqual(['3 dl vetemjöl', '630 kcal'])
  })

  it('leaves a line out and takes it back', async () => {
    await open()
    await change(amounts()[0], '180')
    const toggle = button('Leave out', 1)
    toggle.focus()
    await press('Leave out', 1)
    expect(all('.recipe-ingredient')[1].textContent).toBe('4 äggTake back')
    expect(document.activeElement).toBe(toggle)
    expect(all('.food')).toHaveLength(1)
    expect(count()).toContain('1 of 2')
    expect(values()[0]).toBe('Calories≥ 158 kcal')
    await press('Take back')
    expect(rows()[1]).toEqual(['4 ägg', '280 kcal'])
    expect(count()).toBe('All 2 ingredients are counted.')
  })

  it('works out the amount of another food, and refuses one without energy', async () => {
    mocks.fetchFoodItemDetailApi.mockImplementation(async (id: string) => ({
      calories: id === 'spelt' ? 340 : undefined,
      default_quantity: 1,
      default_unit: 'dl',
      id,
      name: `Food ${id}`,
      portions: [],
    }))
    await open()
    await change(all<HTMLInputElement>('.food')[0], 'spelt')
    expect(mocks.fetchFoodItemDetailApi).toHaveBeenCalledWith('spelt')
    expect(amounts()[0].value).toBe('3')
    expect(rows()[0]).toEqual(['3 dl vetemjöl', '1020 kcal'])

    await change(all<HTMLInputElement>('.food')[0], 'herbs')
    expect(root.querySelector('[role="alert"]')?.textContent).toBe(
      'This food has no energy value. Pick another or leave the line out.',
    )
    expect(rows()[0]).toEqual(['3 dl vetemjöl', ''])
    expect(amounts()).toHaveLength(1)
  })

  it('says before it is added that a food has a minimum', async () => {
    const { lines } = answer()
    const partlyKnown = { ...egg, minimum_fields: ['calories'] }
    await open(answer({ lines: [{ ...lines[1], candidates: [partlyKnown] }] }))
    expect(count()).toBe(
      'The ingredient is counted. A food among them has minimum values, so the numbers are at least these.',
    )
    expect(values()).toEqual(['Calories≥ 70 kcal', 'Protein6.0 g'])
  })

  it('has no amount to add while no line is counted', async () => {
    await open()
    await press('Leave out')
    await press('Leave out')
    expect(count()).toBe('No ingredient is counted yet.')
    expect(values()).toEqual([])
    expect(button('Add to Lunch')).toBeUndefined()
    expect(button('Cancel')).toBeDefined()
  })

  it('counts a recipe that does not say how many it makes as shares of the whole', async () => {
    mocks.importRecipeApi.mockResolvedValue(
      imported({ default_quantity: 1, default_unit: 'recipe', portions: [] }),
    )
    await open(answer({ servings: undefined }), preview({ servings: undefined }))
    expect(all('[role="tab"]').map((tab) => tab.textContent)).toEqual(['Share'])
    await press('½')
    expect(values()[0]).toBe('Calories≥ 140 kcal')
    await press('Add to Lunch')
    expect(onAdd).toHaveBeenCalledWith(expect.anything(), { quantity: 0.5, unit: 'recipe' })
  })

  it('keeps what was matched when another way is tried', async () => {
    await open()
    await change(amounts()[0], '180')
    await choose('Log by name, without numbers')
    await press('Add to Lunch')
    expect(mocks.importRecipeApi).toHaveBeenCalledExactlyOnceWith({ url })
    await choose('Match the ingredients')
    expect(amounts()[0].value).toBe('180')
    expect(mocks.matchRecipeIngredientsApi).toHaveBeenCalledOnce()
  })

  it('says why the lines could not be read, and tries again', async () => {
    await open()
    act(() => render(null, root))
    mocks.previewRecipeApi.mockResolvedValue(preview())
    mocks.matchRecipeIngredientsApi.mockRejectedValue(new Error('The page could not be read'))
    act(() =>
      render(h(RecipeCard, { inline: true, mealLabel: 'Lunch', onAdd, onClose: () => {}, url }), root),
    )
    await settle()
    await choose('Match the ingredients')
    expect(root.querySelector('[role="alert"]')?.textContent).toBe('The page could not be read')
    expect(button('Cancel')).toBeDefined()
    mocks.matchRecipeIngredientsApi.mockResolvedValue(answer())
    await press('Try again')
    expect(rows()).toHaveLength(2)
  })

  it.each([
    ['without ingredients', preview({ ingredients: [] })],
    ['with numbers', preview({ nutrition_state: 'main_only', per_portion: { calories: 1 } })],
  ])('is not offered for a recipe %s', async (_, recipe) => {
    await open(answer(), recipe)
    expect(root.textContent).not.toContain('Match the ingredients')
    expect(mocks.matchRecipeIngredientsApi).not.toHaveBeenCalled()
  })
})
