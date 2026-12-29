import { beforeEach, describe, expect, test, vi } from 'vitest'

import type { McpServer } from './helpers.ts'

const queries = vi.hoisted(() => ({
  queryMuscleGroupHistory: vi.fn(),
  queryMuscleGroupOverview: vi.fn(),
  queryMuscleRecovery: vi.fn(),
  queryMuscleRecoveryHistory: vi.fn(),
  queryStrengthScore: vi.fn(),
  queryStrengthScoreHistory: vi.fn(),
}))

vi.mock('../db/index.ts', async (importOriginal) => ({
  ...(await importOriginal<object>()),
  getActivityTypeNames: vi.fn(async () => ['running', 'sleep']),
}))
vi.mock('../services/activity-type-definitions.ts', async (importOriginal) => ({
  ...(await importOriginal<object>()),
  listActivityTypeDefinitions: vi.fn(async () => [{ name: 'running' }]),
}))
vi.mock('../services/queries/index.ts', async (importOriginal) => ({
  ...(await importOriginal<object>()),
  ...queries,
}))

const { registerActivityTypeTools } = await import('./activity-type-tools.ts')

type ToolHandler = (
  params: Record<string, unknown>,
) => Promise<{ content: { text: string }[]; isError?: boolean }>

const STRENGTH = { activity_type: 'strength_training', field: 'sets.exercise' }
const PERIOD = { end: '2026-03-01T00:00:00Z', start: '2026-02-01T00:00:00Z' }
const DATES = { end: new Date(PERIOD.end), start: new Date(PERIOD.start) }

const call = async (name: string, params: Record<string, unknown> = {}) => {
  const tools = new Map<string, ToolHandler>()
  const server = {
    tool: (tool: string, _description: string, _shape: unknown, handler: ToolHandler) =>
      tools.set(tool, handler),
  } as unknown as McpServer
  registerActivityTypeTools(server, 'alice')
  const { content, isError } = await tools.get(name)!(params)
  return isError ? { error: content[0]!.text } : JSON.parse(content[0]!.text)
}

beforeEach(() => {
  vi.clearAllMocks()
  for (const [name, query] of Object.entries(queries)) {
    query.mockResolvedValue({ data: { read: name }, success: true })
  }
})

test('list_activity_types answers the definitions, or only the names', async () => {
  expect(await call('list_activity_types')).toEqual([{ name: 'running' }])
  expect(await call('list_activity_types', { names_only: true })).toEqual({
    data: ['running', 'sleep'],
    success: true,
  })
})

describe('get_muscle_groups', () => {
  test('lists them all, or answers the history of one', async () => {
    expect(await call('get_muscle_groups', STRENGTH)).toEqual({ read: 'queryMuscleGroupOverview' })
    expect(queries.queryMuscleGroupOverview).toHaveBeenCalledWith(
      'alice',
      'strength_training',
      'sets.exercise',
    )

    expect(await call('get_muscle_groups', { ...STRENGTH, ...PERIOD, muscle_group: 'chest' })).toEqual({
      read: 'queryMuscleGroupHistory',
    })
    expect(queries.queryMuscleGroupHistory).toHaveBeenCalledWith(
      'alice',
      'strength_training',
      'sets.exercise',
      'chest',
      DATES,
    )
  })

  test('refuses a period without a group, and one that ends before it starts', async () => {
    expect(await call('get_muscle_groups', { ...STRENGTH, start: PERIOD.start })).toEqual({
      error: 'A list of muscle groups does not take start.',
    })
    expect(
      await call('get_muscle_groups', {
        ...STRENGTH,
        end: PERIOD.start,
        muscle_group: 'chest',
        start: PERIOD.end,
      }),
    ).toHaveProperty('error')
    expect(queries.queryMuscleGroupOverview).not.toHaveBeenCalled()
    expect(queries.queryMuscleGroupHistory).not.toHaveBeenCalled()
  })
})

describe.each([
  {
    history: queries.queryMuscleRecoveryHistory,
    moment: queries.queryMuscleRecovery,
    step: 'step_hours',
    tool: 'get_muscle_recovery',
  },
  {
    history: queries.queryStrengthScoreHistory,
    moment: queries.queryStrengthScore,
    step: 'step_days',
    tool: 'get_strength_score',
  },
])('$tool', ({ history, moment, step, tool }) => {
  test('answers one moment by default, or a period', async () => {
    await call(tool, { ...STRENGTH, at: PERIOD.end })
    expect(moment).toHaveBeenCalledWith('alice', 'strength_training', 'sets.exercise', DATES.end)
    expect(history).not.toHaveBeenCalled()

    await call(tool, { ...STRENGTH, ...PERIOD, [step]: 12, view: 'history' })
    expect(history).toHaveBeenCalledWith('alice', 'strength_training', 'sets.exercise', {
      ...DATES,
      [step]: 12,
    })
    expect(moment).toHaveBeenCalledTimes(1)
  })

  test('refuses the parameters of the other view, and a period that ends before it starts', async () => {
    expect(await call(tool, { ...STRENGTH, [step]: 12 })).toEqual({
      error: `view "moment" does not take ${step}.`,
    })
    expect(await call(tool, { ...STRENGTH, at: PERIOD.end, view: 'history' })).toEqual({
      error: 'view "history" does not take at.',
    })
    expect(await call(tool, { ...STRENGTH, end: PERIOD.start, start: PERIOD.end, view: 'history' })).toEqual({
      error: 'start must be before end',
    })
    expect(moment).not.toHaveBeenCalled()
    expect(history).not.toHaveBeenCalled()
  })
})
