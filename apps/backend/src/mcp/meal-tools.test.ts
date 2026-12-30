import { importCronometerBodySchema } from '@aurboda/api-spec'
import { beforeEach, describe, expect, test, vi } from 'vitest'

import type { McpServer } from './helpers.ts'

import { registerMealTools } from './meal-tools.ts'

vi.mock('../services/meals.ts', () => ({
  addMeal: vi.fn(),
  deleteMealById: vi.fn(),
  getMeal: vi.fn(),
  queryFrequentFoodItems: vi.fn(),
  queryFrequentMeals: vi.fn(),
  queryMeals: vi.fn(),
  updateMealById: vi.fn(),
}))
vi.mock('../services/cronometer-import.ts', () => ({ importCronometer: vi.fn() }))

const { importCronometer } = await import('../services/cronometer-import.ts')
const { queryFrequentFoodItems, queryFrequentMeals } = await import('../services/meals.ts')

type ToolResult = { content: Array<{ text: string }>; isError?: boolean }
type ToolHandler = (params: Record<string, unknown>) => Promise<ToolResult>

const tools = (): Map<string, ToolHandler> => {
  const registered = new Map<string, ToolHandler>()
  const server = {
    tool: (name: string, _desc: string, _shape: unknown, handler: ToolHandler) => {
      registered.set(name, handler)
    },
  } as unknown as McpServer
  registerMealTools(server, 'tester')
  return registered
}

const call = (name: string, params: Record<string, unknown>) => tools().get(name)!(params)

beforeEach(() => {
  vi.clearAllMocks()
})

describe('import_cronometer', () => {
  test('imports the export for the user', async () => {
    const data = { days: 1, days_completed: 1, errors: [], food_items: 2, meals: 1 }
    vi.mocked(importCronometer).mockResolvedValue({ data })
    const params = { daily_summary_csv: 'Date,Completed', servings_csv: 'Day,Group,Food Name' }

    const result = await call('import_cronometer', params)

    expect(JSON.parse(result.content[0].text)).toEqual({ data, success: true })
    expect(importCronometer).toHaveBeenCalledWith('tester', params)
  })

  test('answers an error for a file that is not the export', async () => {
    vi.mocked(importCronometer).mockResolvedValue({
      error: 'Not a Cronometer servings export: no Day column',
    })

    const result = await call('import_cronometer', { servings_csv: 'x' })

    expect(result.isError).toBe(true)
    expect(result.content[0].text).toContain('Not a Cronometer servings export')
  })

  test('needs the servings export', () => {
    expect(importCronometerBodySchema.safeParse({ daily_summary_csv: 'x' }).success).toBe(false)
    expect(importCronometerBodySchema.safeParse({ servings_csv: '' }).success).toBe(false)
  })
})

describe('query_frequent_foods', () => {
  const frequentFoods = async (params: Record<string, unknown>) =>
    (await call('query_frequent_foods', { tz: 'UTC', ...params })).content[0].text

  beforeEach(() => {
    vi.mocked(queryFrequentMeals).mockResolvedValue({ data: [], success: true })
    vi.mocked(queryFrequentFoodItems).mockResolvedValue({ data: [], success: true })
  })

  test('each kind has its own default length', async () => {
    const answer = { data: [], success: true, tz: 'UTC' }
    expect(JSON.parse(await frequentFoods({ kind: 'meals', meal_type: 'breakfast' }))).toEqual(answer)
    expect(queryFrequentMeals).toHaveBeenCalledWith('tester', {
      limit: 6,
      meal_type: 'breakfast',
      since_days: 90,
    })
    expect(JSON.parse(await frequentFoods({ kind: 'food_items' }))).toEqual(answer)
    expect(queryFrequentFoodItems).toHaveBeenCalledWith('tester', { limit: 10, since_days: 90 })
  })

  test.each([
    [{ kind: 'meals' }, 'kind "meals" needs meal_type.'],
    [{ kind: 'meals', limit: 21, meal_type: 'lunch' }, 'Too big: expected number to be <=20 at limit'],
  ])('refuses %j', async (params, error) => {
    expect(await frequentFoods(params)).toBe(error)
    expect(queryFrequentMeals).not.toHaveBeenCalled()
  })
})
