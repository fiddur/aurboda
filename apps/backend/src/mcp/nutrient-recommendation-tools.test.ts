import { beforeEach, describe, expect, test, vi } from 'vitest'

import type { McpServer } from './helpers.ts'

vi.mock('../services/nutrient-recommendations.ts', () => ({
  clearUserNutrientRecommendation: vi.fn(async () => ({ cleared: true, effective: null })),
  getEffectiveRecommendations: vi.fn(),
  setUserNutrientRecommendation: vi.fn(async () => null),
}))
vi.mock('../services/queries/meal-period-summary.ts', () => ({ getMealPeriodSummary: vi.fn() }))

const { clearUserNutrientRecommendation, setUserNutrientRecommendation } =
  await import('../services/nutrient-recommendations.ts')
const { registerNutrientRecommendationTools } = await import('./nutrient-recommendation-tools.ts')

type ToolHandler = (
  params: Record<string, unknown>,
) => Promise<{ content: { text: string }[]; isError?: boolean }>

const set = async (params: Record<string, unknown>) => {
  const tools = new Map<string, ToolHandler>()
  const server = {
    tool: (name: string, _description: string, _shape: unknown, handler: ToolHandler) =>
      tools.set(name, handler),
  } as unknown as McpServer
  registerNutrientRecommendationTools(server, 'alice')
  const { content, isError } = await tools.get('set_nutrient_recommendation')!({
    nutrient_name: 'protein',
    ...params,
  })
  return isError ? { error: content[0]!.text } : JSON.parse(content[0]!.text)
}

beforeEach(() => vi.clearAllMocks())

describe('set_nutrient_recommendation', () => {
  test.each([
    { recommended_low: 50 },
    { recommended_high: null, recommended_low: null },
    { recommended_high: 90 },
  ])('passes on the bounds that were given: %j', async (bounds) => {
    expect(await set(bounds)).toEqual({ data: null, success: true })
    expect(setUserNutrientRecommendation).toHaveBeenCalledWith('alice', 'protein', bounds)
    expect(clearUserNutrientRecommendation).not.toHaveBeenCalled()
  })

  test('reset: false is as if it was left out', async () => {
    await set({ recommended_low: 50, reset: false })
    expect(setUserNutrientRecommendation).toHaveBeenCalledWith('alice', 'protein', { recommended_low: 50 })
  })

  test('reset goes back to the central default', async () => {
    expect(await set({ reset: true })).toEqual({ cleared: true, data: null, success: true })
    expect(clearUserNutrientRecommendation).toHaveBeenCalledWith('alice', 'protein')
    expect(setUserNutrientRecommendation).not.toHaveBeenCalled()
  })

  test.each([
    [{}, 'Give recommended_low, recommended_high or both; use reset: true to revert'],
    [{ reset: false }, 'Give recommended_low, recommended_high or both; use reset: true to revert'],
    [{ recommended_low: null, reset: true }, 'reset does not take recommended_low.'],
  ])('%j is refused, and changes nothing', async (params, error) => {
    expect(await set(params)).toEqual({ error })
    expect(clearUserNutrientRecommendation).not.toHaveBeenCalled()
    expect(setUserNutrientRecommendation).not.toHaveBeenCalled()
  })
})
