// @vitest-environment jsdom
import type { FoodItemDetail, RecipePreview, RecipeSaved, RecipeSource } from '@aurboda/api-spec'

import { h, render } from 'preact'
import { act } from 'preact/test-utils'
import { afterEach, describe, expect, it, vi } from 'vitest'

const mocks = vi.hoisted(() => ({
  importRecipeApi: vi.fn(),
  invalidateQueries: vi.fn(async () => {}),
  previewRecipeApi: vi.fn(),
}))

// react-query's own build imports React, which only the bundler maps to Preact.
vi.mock('@tanstack/react-query', async () => {
  const { useState } = await import('preact/hooks')
  return {
    useMutation: ({ mutationFn }: { mutationFn: () => Promise<unknown> }) => {
      const idle = { isPending: false }
      const [state, setState] = useState<{ data?: unknown; error?: unknown; isPending: boolean }>(idle)
      const mutate = () => {
        setState({ isPending: true })
        mutationFn().then(
          (data) => setState({ data, isPending: false }),
          (error: unknown) => setState({ error, isPending: false }),
        )
      }
      return { ...state, mutate, reset: () => setState(idle) }
    },
    useQueryClient: () => ({ invalidateQueries: mocks.invalidateQueries }),
  }
})
vi.mock('../../state/api', () => mocks)

import { RecipeSourceBlock } from './RecipeSourceBlock'

const source: RecipeSource = {
  fetched_at: '2026-12-26T10:00:00.000Z',
  format: 'byggvir',
  host: 'byggvir.example',
  minimum_fields: [],
  nutrition_state: 'at_least',
  url: 'https://byggvir.example/r/buns',
}

const numbers = { minimum_fields: [], nutrition_state: 'full' as const, per_portion: { calories: 310 } }
const answer = (saved: Partial<RecipeSaved> | null = {}): RecipePreview => ({
  ...numbers,
  format: 'byggvir',
  host: source.host,
  ingredients: [],
  missing_ingredients: [],
  per_portion: { calories: 352 },
  ...(saved && {
    saved: {
      ...numbers,
      changed: false,
      changed_fields: [],
      edited_by_hand: false,
      fetched_at: source.fetched_at,
      food_item_id: 'f',
      name: 'Buns',
      page_status: 'read',
      ...saved,
    },
  }),
  title: 'Buns',
  url: 'https://byggvir.example/r/new-buns',
})

const root = document.createElement('div')
const onRefreshed = vi.fn()
const settle = () => act(() => new Promise<void>((resolve) => setTimeout(resolve, 0)))
const show = (overrides: Partial<RecipeSource> = {}) => {
  const props = { foodItemId: 'f', onRefreshed, source: { ...source, ...overrides } }
  act(() => render(h(RecipeSourceBlock, props), root))
}
const line = () => root.querySelector('.fi-attribution')?.textContent
const press = async (text: string) => {
  const button = [...root.querySelectorAll('button')].find((b) => b.textContent === text)
  act(() => button?.click())
  await settle()
}
const check = async (preview: RecipePreview, overrides: Partial<RecipeSource> = {}) => {
  mocks.previewRecipeApi.mockResolvedValue(preview)
  show(overrides)
  await press('Check for changes')
}
const status = () => root.querySelector('[role="status"]')?.textContent

describe('RecipeSourceBlock', () => {
  afterEach(() => {
    act(() => render(null, root))
    vi.clearAllMocks()
  })

  it('names the site with a link, the label, when it was read and the credit', () => {
    show()
    expect(root.querySelector('a')?.getAttribute('href')).toBe(source.url)
    expect(root.querySelector('a')?.getAttribute('rel')).toBe('noopener noreferrer')
    expect(line()).toBe(
      'From byggvir.example. Nutrition from Livsmedelsverket, CC BY 4.0. At least, read 2026-12-26.',
    )
    expect(mocks.previewRecipeApi).not.toHaveBeenCalled()
  })

  it.each([
    [{ format: 'schema_org', nutrition_state: 'main_only' }, 'Main nutrients only'],
    [{ nutrition_state: 'typed' }, 'Typed numbers'],
    [{ nutrition_state: 'matched' }, 'Worked out from its ingredients'],
  ] as const)("does not credit Byggvir's source for other numbers", (overrides, label) => {
    show(overrides)
    expect(line()).toBe(`From byggvir.example. ${label}, read 2026-12-26.`)
  })

  it('shows nothing for a food that is no recipe', () => {
    act(() => render(h(RecipeSourceBlock, { foodItemId: 'f', onRefreshed, source: undefined }), root))
    expect(root.innerHTML).toBe('')
  })

  it('says when nothing changed', async () => {
    await check(answer())
    expect(mocks.previewRecipeApi).toHaveBeenCalledExactlyOnceWith(source.url)
    expect(status()).toBe('No changes at byggvir.example.')
  })

  it('says that a change of the ingredients is not noticed for a food worked out from them', async () => {
    await check(answer(), { nutrition_state: 'matched' })
    expect(status()).toBe(
      'The numbers come from the ingredients you matched, so changes to them at byggvir.example are not noticed.',
    )
  })

  it.each([
    ['no saved recipe', null],
    ['another food', { food_item_id: 'other' }],
  ])('says that the address has another recipe when it leads to %s', async (_, saved) => {
    await check(answer(saved))
    expect(status()).toBe('byggvir.example now has another recipe at that address.')
  })

  it('says when the page is gone', async () => {
    await check(answer({ page_status: 'gone' }))
    expect(status()?.trim()).toBe(
      'This recipe is no longer at byggvir.example. Your saved food works as before.',
    )
  })

  it('shows a failed check', async () => {
    mocks.previewRecipeApi.mockRejectedValue(new Error('Too many recipes read at once.'))
    show()
    await press('Check for changes')
    expect(root.querySelector('[role="alert"]')?.textContent).toBe('Too many recipes read at once.')
  })

  it('takes the new numbers by the stored address, reloads the food and says that meals keep theirs', async () => {
    const food = { id: 'f' } as FoodItemDetail
    mocks.importRecipeApi.mockResolvedValue(food)
    await check(answer({ changed: true, changed_fields: ['calories'] }))
    expect(root.textContent).toContain('310 kcal per portion before, 352 kcal now.')
    await press('Use the new numbers')
    expect(mocks.importRecipeApi).toHaveBeenCalledExactlyOnceWith({
      refresh: true,
      url: source.url,
    })
    expect(mocks.invalidateQueries).toHaveBeenCalledWith({ queryKey: ['foodItem', 'f'] })
    expect(onRefreshed).toHaveBeenCalledWith(food)
    expect(root.querySelector('.recipe-change')).toBeNull()
    expect(status()).toContain('Meals already logged keep theirs')
  })

  it('closes the notice when the stored numbers are kept', async () => {
    await check(answer({ changed: true }))
    await press('Keep mine')
    expect(root.querySelector('.recipe-change')).toBeNull()
    expect(mocks.importRecipeApi).not.toHaveBeenCalled()
  })
})
