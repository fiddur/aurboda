import { beforeEach, describe, expect, test, vi } from 'vitest'

import type { McpServer } from './helpers.ts'

import { registerSettingsTools } from './settings-tools.ts'

vi.mock('../services/goals.ts', () => ({
  getGoalPreview: vi.fn(async () => ({ current: 3.2, title: 'Running', unit: 'per month' })),
  getGoalsProgress: vi.fn(async () => [{ current: 3 }]),
}))
vi.mock('../services/goal-streaks.ts', () => ({ getGoalStreaks: vi.fn(async () => [{ completed_days: 4 }]) }))
vi.mock('../services/goal-history.ts', () => ({ getGoalHistory: vi.fn() }))

const { getGoalHistory } = await import('../services/goal-history.ts')
const { getGoalStreaks } = await import('../services/goal-streaks.ts')
const { getGoalPreview, getGoalsProgress } = await import('../services/goals.ts')

type ToolHandler = (
  params: Record<string, unknown>,
) => Promise<{ content: { text: string }[]; isError?: boolean }>

const ID = '6f1c3b2a-4d5e-4f60-8a7b-9c0d1e2f3a4b'
const GOAL = { goal_type: 'trend', pattern: 'running', source_type: 'activity_type' }

const getGoals = async (params: Record<string, unknown> = {}) => {
  const tools = new Map<string, ToolHandler>()
  const server = {
    tool: (tool: string, _description: string, _shape: unknown, handler: ToolHandler) =>
      tools.set(tool, handler),
  } as unknown as McpServer
  registerSettingsTools(server, 'alice')
  const { content, isError } = await tools.get('get_goals')!(params)
  return isError ? { error: content[0]!.text } : JSON.parse(content[0]!.text)
}

beforeEach(() => vi.clearAllMocks())

describe('get_goals', () => {
  test('answers the progress by default, or the streaks', async () => {
    expect(await getGoals()).toEqual({ goals: [{ current: 3 }], success: true })
    expect(getGoalStreaks).not.toHaveBeenCalled()
    expect(await getGoals({ view: 'streaks' })).toEqual({ streaks: [{ completed_days: 4 }], success: true })
  })

  test('answers the history of one goal, thirty days by default', async () => {
    vi.mocked(getGoalHistory).mockResolvedValueOnce({ days: [] } as never)
    expect(await getGoals({ id: ID, view: 'history' })).toEqual({ days: [] })
    expect(getGoalHistory).toHaveBeenLastCalledWith('alice', ID, { bucket: 'day', lookback_days: 30 })

    vi.mocked(getGoalHistory).mockResolvedValueOnce(null)
    expect(await getGoals({ bucket: 'month', id: ID, lookback_days: 365, view: 'history' })).toEqual({
      error: 'Goal not found',
    })
    expect(getGoalHistory).toHaveBeenLastCalledWith('alice', ID, { bucket: 'month', lookback_days: 365 })
  })

  test('answers the current value of a goal that is not saved', async () => {
    expect(await getGoals({ goal: GOAL, view: 'preview' })).toEqual({
      current: 3.2,
      success: true,
      title: 'Running',
      unit: 'per month',
    })
    expect(getGoalPreview).toHaveBeenLastCalledWith('alice', GOAL)
  })

  test.each([
    [{ id: ID }, 'view "progress" does not take id.'],
    [{ lookback_days: 7, view: 'streaks' }, 'view "streaks" does not take lookback_days.'],
    [{ bucket: 'month', view: 'history' }, 'view "history" needs id.'],
    [{ goal: GOAL }, 'view "progress" does not take goal.'],
    [{ view: 'preview' }, 'view "preview" needs goal.'],
    [{ goal: GOAL, id: ID, view: 'preview' }, 'view "preview" does not take id.'],
  ])('refuses %j before it reads anything', async (params, error) => {
    expect(await getGoals(params)).toEqual({ error })
    for (const read of [getGoalPreview, getGoalsProgress, getGoalStreaks, getGoalHistory]) {
      expect(read).not.toHaveBeenCalled()
    }
  })
})
