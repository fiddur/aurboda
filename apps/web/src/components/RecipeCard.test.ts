// @vitest-environment jsdom
import type { FoodItemDetail, RecipePreview } from '@aurboda/api-spec'

import { h, render } from 'preact'
import { act } from 'preact/test-utils'
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'

const mocks = vi.hoisted(() => ({
  importRecipeApi: vi.fn(),
  previewRecipeApi: vi.fn(),
}))

// react-query's own build imports React, which only the bundler maps to Preact.
vi.mock('@tanstack/react-query', async () => {
  const { useEffect, useState } = await import('preact/hooks')
  return {
    useMutation: ({ mutationFn }: { mutationFn: (v: unknown) => Promise<unknown> }) => {
      const [state, setState] = useState<{ error?: unknown; isPending: boolean }>({ isPending: false })
      const mutate = (vars: unknown, options: { onSuccess: (result: unknown) => void }) => {
        setState({ isPending: true })
        mutationFn(vars).then(
          (result) => {
            setState({ isPending: false })
            options.onSuccess(result)
          },
          (error: unknown) => setState({ error, isPending: false }),
        )
      }
      return { ...state, mutate }
    },
    useQuery: ({ queryFn }: { queryFn: () => Promise<unknown> }) => {
      const [state, setState] = useState<{ data?: unknown; error?: unknown }>({})
      useEffect(() => {
        queryFn().then(
          (data) => setState({ data }),
          (error: unknown) => setState({ error }),
        )
      }, [])
      return state
    },
    useQueryClient: () => ({ invalidateQueries: async () => {} }),
  }
})
vi.mock('../state/api', () => mocks)

import { RecipeCard } from './RecipeCard'

const url = 'https://byggvir.example/r/buns'
const preview = (overrides: Partial<RecipePreview> = {}): RecipePreview => ({
  format: 'byggvir',
  host: 'byggvir.example',
  image_url: 'https://byggvir.example/buns.jpg',
  ingredients: [],
  minimum_fields: ['fat'],
  missing_ingredients: [],
  nutrition_state: 'full',
  per_100_g: { calories: 300, fat: 10, protein: 8 },
  per_portion: { calories: 150, fat: 5, protein: 4 },
  portion_weight_g: 50,
  servings: 12,
  servings_text: 'buns',
  title: 'Buns <b>best</b>',
  total_weight_g: 600,
  url,
  weight_basis: 'ingredients',
  ...overrides,
})
const noNumbers = (overrides: Partial<RecipePreview> = {}) =>
  preview({
    minimum_fields: [],
    nutrition_state: 'none',
    per_100_g: undefined,
    per_portion: undefined,
    ...overrides,
  })

const whole = { base_equivalent: 12, food_item_id: 'f', id: 'r-id', label_unit: 'recipe' }
const detail = {
  default_quantity: 1,
  default_unit: 'buns',
  id: 'f',
  name: 'Buns',
  portions: [whole],
} as unknown as FoodItemDetail

const root = document.createElement('div')
const onAdd = vi.fn()
const onClose = vi.fn()
const settle = () => act(() => new Promise<void>((resolve) => setTimeout(resolve, 0)))
const open = async (recipe?: RecipePreview) => {
  if (recipe) mocks.previewRecipeApi.mockResolvedValue(recipe)
  act(() => render(h(RecipeCard, { mealLabel: 'Lunch', onAdd, onClose, url }), root))
  await settle()
}
const dialog = () => document.querySelector('[role="dialog"]') as HTMLElement
const button = (text: string) =>
  [...dialog().querySelectorAll('button')].find((b) => b.textContent === text) as HTMLButtonElement
const click = async (element: HTMLElement) => {
  act(() => element.click())
  await settle()
}
const type = (input: HTMLInputElement, value: string) =>
  act(() => {
    input.value = value
    input.dispatchEvent(new Event('input', { bubbles: true }))
  })
const values = () => [...dialog().querySelectorAll('.recipe-card-values > div')].map((row) => row.textContent)
const amountInput = () => dialog().querySelector('.recipe-card-amount input') as HTMLInputElement

describe('RecipeCard', () => {
  beforeEach(() => {
    mocks.importRecipeApi.mockResolvedValue(detail)
  })
  afterEach(() => {
    act(() => render(null, root))
    vi.resetAllMocks()
  })

  it('shows in the page without a dialog, a close button or a grab of the focus', async () => {
    mocks.previewRecipeApi.mockResolvedValue(preview())
    act(() => render(h(RecipeCard, { inline: true, mealLabel: 'Lunch', onAdd, onClose, url }), root))
    await settle()
    expect(document.querySelector('[role="dialog"]')).toBeNull()
    expect(root.querySelector('section h2')?.textContent).toBe('Buns <b>best</b>')
    expect(root.querySelector('[aria-label="Close"]')).toBeNull()
    expect(document.activeElement).toBe(document.body)
    document.dispatchEvent(new KeyboardEvent('keydown', { key: 'Escape' }))
    expect(onClose).not.toHaveBeenCalled()
    const buttons = [...root.querySelectorAll('button')]
    await click(buttons.find((b) => b.textContent === 'Cancel') as HTMLButtonElement)
    expect(onClose).toHaveBeenCalledWith('closed')
  })

  it('says it is reading until the page has answered', async () => {
    mocks.previewRecipeApi.mockReturnValue(new Promise(() => {}))
    await open()
    expect(dialog().textContent).toContain('Reading the recipe…')
    expect(mocks.previewRecipeApi).toHaveBeenCalledWith(url)
  })

  it("shows the server's refusal and closes", async () => {
    mocks.previewRecipeApi.mockRejectedValue(new Error('No recipe was found on the page'))
    await open()
    expect(dialog().querySelector('[role="alert"]')?.textContent).toBe('No recipe was found on the page')
    await click(button('Close'))
    expect(onClose).toHaveBeenCalledExactlyOnceWith('unread')
  })

  it('shows the title as text, a real link, the credit and minimums with ≥', async () => {
    await open(preview())
    expect(dialog().querySelector('h2')?.textContent).toBe('Buns <b>best</b>')
    const link = dialog().querySelector('.recipe-card-site a')
    expect(link?.getAttribute('href')).toBe(url)
    expect(link?.getAttribute('rel')).toBe('noopener noreferrer')
    expect(values()).toEqual(['Calories150 kcal', 'Protein4.0 g', 'Fat≥ 5.0 g'])
    expect(dialog().querySelector('.recipe-card-credit')?.textContent).toBe(
      'From byggvir.example. Nutrition from Livsmedelsverket, CC BY 4.0',
    )
  })

  it.each([
    [preview(), 'Full nutrition, 3 values'],
    [preview({ nutrition_state: 'at_least' }), 'At least'],
    [preview({ format: 'schema_org', nutrition_state: 'main_only' }), 'Main nutrients only'],
    [noNumbers(), 'No nutrition on the page'],
  ])('labels how far the numbers reach', async (recipe, label) => {
    await open(recipe)
    expect(dialog().querySelector('.recipe-card-state')?.textContent).toBe(label)
  })

  it('lists what an "at least" recipe did not count', async () => {
    await open(
      preview({
        missing_ingredients: [
          { name: 'stardust', reason: 'no_values' },
          { name: 'moss', reason: 'no_weight' },
        ],
        nutrition_state: 'at_least',
      }),
    )
    expect(dialog().textContent).toContain('Not counted: stardust, moss')
  })

  it('shows only an https picture', async () => {
    await open(preview({ image_url: 'http://byggvir.example/buns.jpg' }))
    expect(dialog().querySelector('img')).toBeNull()
  })

  it('imports the recipe and adds the chosen amount', async () => {
    await open(preview())
    await click(button('+'))
    expect(values()[0]).toBe('Calories300 kcal')
    await click(button('Add to Lunch'))
    expect(mocks.importRecipeApi).toHaveBeenCalledWith({ url })
    expect(onAdd).toHaveBeenCalledWith(detail, { quantity: 2, unit: 'buns' })
  })

  it('adds a share of the whole recipe', async () => {
    await open(preview())
    await click(button('Share'))
    await click(button('⅓'))
    expect(values()[0]).toBe('Calories600 kcal')
    await click(button('Add to Lunch'))
    expect(onAdd).toHaveBeenCalledWith(detail, { portion: whole, portion_count: 0.3333 })
  })

  it('notes in the grams tab that the weight is of the ingredients', async () => {
    await open(preview())
    expect(dialog().textContent).not.toContain('Weighed as ingredients')
    await click(button('Grams'))
    expect(amountInput().value).toBe('50')
    expect(dialog().textContent).toContain('Weighed as ingredients')
  })

  it('cannot add without an amount', async () => {
    await open(preview())
    type(amountInput(), '')
    expect(button('Add to Lunch').disabled).toBe(true)
  })

  it('stays open with a message when the food has no unit for the amount', async () => {
    mocks.importRecipeApi.mockResolvedValue({ ...detail, portions: [] })
    await open(preview({ food_item_id: 'f' }))
    expect(dialog().textContent).toContain('Already in your foods')
    await click(button('Share'))
    await click(button('Add to Lunch'))
    expect(dialog().querySelector('[role="alert"]')?.textContent).toContain('no unit for this amount')
    expect(onAdd).not.toHaveBeenCalled()
  })

  it('disables the button while importing and shows a failed import', async () => {
    let refuse: (error: Error) => void = () => {}
    mocks.importRecipeApi.mockReturnValue(new Promise((_resolve, reject) => (refuse = reject)))
    await open(preview())
    await click(button('Add to Lunch'))
    expect(button('Adding…').disabled).toBe(true)
    refuse(new Error('The page could not be read'))
    await settle()
    expect(dialog().querySelector('[role="alert"]')?.textContent).toBe('The page could not be read')
    expect(button('Add to Lunch').disabled).toBe(false)
  })

  it('logs a recipe without numbers by its name', async () => {
    await open(noNumbers())
    expect(values()).toEqual([])
    expect(dialog().querySelector('.recipe-card-credit')?.textContent).toBe('From byggvir.example')
    await click(button('Add to Lunch'))
    expect(mocks.importRecipeApi).toHaveBeenCalledWith({ url })
    expect(onAdd).toHaveBeenCalledWith(detail, { quantity: 1, unit: 'buns' })
  })

  it('sends typed numbers, leaving out those not typed', async () => {
    await open(noNumbers())
    await click(dialog().querySelectorAll<HTMLInputElement>('input[type="radio"]')[1])
    expect(button('Add to Lunch').disabled).toBe(true)
    const [calories, protein] = dialog().querySelectorAll<HTMLInputElement>('.recipe-card-typed input')
    type(calories, '240')
    type(protein, '0')
    await click(button('Add to Lunch'))
    expect(mocks.importRecipeApi).toHaveBeenCalledWith({ nutrients: { calories: 240, protein: 0 }, url })
  })

  it('offers no typing for a recipe already in the foods, whose import ignores it', async () => {
    await open(noNumbers({ food_item_id: 'f' }))
    expect(dialog().querySelector('input[type="radio"]')).toBeNull()
  })

  it('closes on Escape', async () => {
    await open(preview())
    act(() => void document.dispatchEvent(new KeyboardEvent('keydown', { key: 'Escape' })))
    expect(onClose).toHaveBeenCalledExactlyOnceWith('closed')
  })
})
