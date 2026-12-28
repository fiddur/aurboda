// @vitest-environment jsdom
import type { FoodItemDetail, RecipePreview, RecipeSaved } from '@aurboda/api-spec'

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
const saved = (overrides: Partial<RecipeSaved> = {}): RecipeSaved => ({
  changed: false,
  changed_fields: [],
  edited_by_hand: false,
  fetched_at: '2026-12-26T10:00:00.000Z',
  food_item_id: 'f',
  minimum_fields: ['fat'],
  name: 'Buns',
  nutrition_state: 'full',
  page_status: 'read',
  per_portion: { calories: 130, fat: 5, protein: 4 },
  portion_weight_g: 40,
  servings: 10,
  servings_text: 'rolls',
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
    mocks.fetchFoodItemDetailApi.mockResolvedValue({ ...detail, portions: [] })
    await open(preview({ saved: saved() }))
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

  it('offers no typing for a recipe already in the foods', async () => {
    mocks.fetchFoodItemDetailApi.mockResolvedValue(detail)
    await open(
      noNumbers({
        ingredients: ['1 egg'],
        saved: saved({ nutrition_state: 'none', per_portion: undefined }),
      }),
    )
    expect(dialog().querySelector('input[type="radio"]')).toBeNull()
    await click(button('Add to Lunch'))
    expect(onAdd).toHaveBeenCalledWith(detail, { quantity: 1, unit: 'buns' })
  })

  describe('for a recipe already in the foods', () => {
    const notice = () => dialog().querySelector('.recipe-change')
    const changed = (overrides: Partial<RecipeSaved> = {}) =>
      preview({ saved: saved({ changed: true, changed_fields: ['calories'], ...overrides }) })

    it('counts in the stored numbers and adds the food without an import', async () => {
      mocks.fetchFoodItemDetailApi.mockResolvedValue(detail)
      await open(preview({ saved: saved() }))
      expect(dialog().textContent).toContain('Already in your foods.')
      expect(notice()).toBeNull()
      expect(values()[0]).toBe('Calories130 kcal')
      expect(button('rolls')).toBeDefined()
      await click(button('Grams'))
      expect(amountInput().value).toBe('40')
      await click(button('Share'))
      await click(button('All'))
      expect(values()[0]).toBe('Calories1300 kcal')
      await click(button('Add to Lunch'))
      expect(mocks.fetchFoodItemDetailApi).toHaveBeenCalledExactlyOnceWith('f')
      expect(mocks.importRecipeApi).not.toHaveBeenCalled()
      expect(onAdd).toHaveBeenCalledWith(detail, { portion: whole, portion_count: 1 })
    })

    it('labels and credits the stored numbers, not those of the page', async () => {
      await open(preview({ saved: saved({ nutrition_state: 'none', per_portion: { calories: 90 } }) }))
      expect(dialog().querySelector('.recipe-card-state')?.textContent).toBe('No nutrition on the page')
      expect(dialog().querySelector('.recipe-card-credit')?.textContent).toBe('From byggvir.example')
    })

    it('says what changed, and keeps the stored numbers when asked to', async () => {
      await open(changed({ changed_fields: ['calories', 'protein'] }))
      expect([...(notice()?.querySelectorAll('p') ?? [])].map((p) => p.textContent)).toEqual([
        'This recipe has changed at byggvir.example since you saved it.',
        '130 kcal per portion before, 150 kcal now.',
        'Protein changed.',
        'Number of portions: 12 now, 10 before.',
      ])
      await click(button('Keep mine'))
      expect(notice()).toBeNull()
      expect(values()[0]).toBe('Calories130 kcal')
      expect(mocks.importRecipeApi).not.toHaveBeenCalled()
      expect(document.activeElement).toBe(dialog())
    })

    it('takes the new numbers and shows them without the notice', async () => {
      await open(changed())
      mocks.previewRecipeApi.mockResolvedValue(
        preview({ saved: saved({ per_portion: { calories: 150 }, servings: undefined }) }),
      )
      await click(button('Use the new numbers'))
      expect(mocks.importRecipeApi).toHaveBeenCalledExactlyOnceWith({ refresh: true, url })
      expect(mocks.previewRecipeApi).toHaveBeenCalledTimes(2)
      expect(notice()).toBeNull()
      expect(values()).toEqual(['Calories150 kcal'])
      expect(button('Share')).toBeUndefined()
      expect(onAdd).not.toHaveBeenCalled()
    })

    it('shows a failed refresh in the notice and changes nothing', async () => {
      mocks.importRecipeApi.mockRejectedValue(new Error('The page could not be read'))
      await open(changed())
      await click(button('Use the new numbers'))
      expect(notice()?.querySelector('[role="alert"]')?.textContent).toBe('The page could not be read')
      expect(button('Use the new numbers').disabled).toBe(false)
      expect(values()[0]).toBe('Calories130 kcal')
    })

    it('can be added while the notice is there', async () => {
      mocks.fetchFoodItemDetailApi.mockResolvedValue(detail)
      await open(changed())
      await click(button('Add to Lunch'))
      expect(onAdd).toHaveBeenCalledWith(detail, { quantity: 1, unit: 'buns' })
    })

    it('says that the new numbers replace edits made by hand', async () => {
      await open(changed({ edited_by_hand: true }))
      expect(notice()?.textContent).toContain(
        'You have edited this food by hand. The new numbers replace your edits.',
      )
    })

    it('offers no numbers when the page has none any more', async () => {
      await open(
        noNumbers({ saved: saved({ changed: true, changed_fields: ['calories'], edited_by_hand: true }) }),
      )
      expect(notice()?.textContent).toBe(
        'This recipe has changed at byggvir.example since you saved it.The page has no numbers any more.',
      )
      expect(notice()?.querySelector('button')).toBeNull()
      expect(values()[0]).toBe('Calories130 kcal')
    })

    it.each([
      ['gone', 'This recipe is no longer at byggvir.example. Your saved food works as before.'],
      ['unreadable', 'byggvir.example could not be read just now. Your saved food works as before.'],
      [
        'needs_sign_in',
        'Sign in to byggvir.example again to check this recipe. Your saved food works as before.',
      ],
    ] as const)('can be added while its page is %s', async (page_status, text) => {
      mocks.fetchFoodItemDetailApi.mockResolvedValue(detail)
      await open(preview({ saved: saved({ page_status }) }))
      expect(notice()?.textContent?.trim()).toBe(text)
      expect(notice()?.querySelector('a')?.getAttribute('href')).toBe(
        page_status === 'needs_sign_in' ? '/recipe-sites' : undefined,
      )
      await click(button('Add to Lunch'))
      expect(onAdd).toHaveBeenCalledWith(detail, { quantity: 1, unit: 'buns' })
      expect(mocks.importRecipeApi).not.toHaveBeenCalled()
    })
  })

  it('closes on Escape', async () => {
    await open(preview())
    act(() => void document.dispatchEvent(new KeyboardEvent('keydown', { key: 'Escape' })))
    expect(onClose).toHaveBeenCalledExactlyOnceWith('closed')
  })
})
