import { describe, expect, test, vi } from 'vitest'

import type { ExerciseTimersService } from '../services/exercise-timers.ts'
import type { McpServer } from './helpers.ts'

import { registerExerciseTimerTools } from './exercise-timer-tools.ts'

type ToolHandler = (params: Record<string, unknown>) => Promise<{ content: Array<{ text: string }> }>

const timer = {
  at_length: 'keep_going' as const,
  bells: [],
  count_in_s: 5,
  count_in_ticks: true,
  end_sound: { sound: 'gong' as const, strikes: 1 },
  id: '00000000-0000-4000-8000-000000000001',
  length_s: null,
  start_sound: { sound: 'beep' as const, strikes: 1 },
  vibrate: false,
}

const setup = () => {
  const service: ExerciseTimersService = {
    clear: vi.fn(async () => ({ cleared: true })),
    list: vi.fn(async () => [{ exercise: 'Plank', timer }]),
    set: vi.fn(async (_user: string, body) => ({ exercise: body.exercise, timer })),
  }
  const tools = new Map<string, { description: string; handler: ToolHandler }>()
  const server = {
    tool: (name: string, description: string, _shape: unknown, handler: ToolHandler) =>
      tools.set(name, { description, handler }),
  } as unknown as McpServer
  registerExerciseTimerTools(server, 'alice', service)
  const call = async (name: string, params: Record<string, unknown> = {}) =>
    JSON.parse((await tools.get(name)!.handler(params)).content[0]!.text)
  return { call, service, tools }
}

describe('exercise timer MCP tools', () => {
  test('registers list and set', () => {
    expect([...setup().tools.keys()].sort()).toEqual(['list_exercise_timers', 'set_exercise_timer'])
  })

  test('list_exercise_timers lists them for the user', async () => {
    const { call, service } = setup()
    expect(await call('list_exercise_timers')).toEqual([{ exercise: 'Plank', timer }])
    expect(service.list).toHaveBeenCalledWith('alice')
  })

  test('set_exercise_timer sets one for the user', async () => {
    const { call, service } = setup()
    const { id: _, ...withoutId } = timer
    expect(await call('set_exercise_timer', { exercise: 'Plank', timer: withoutId })).toEqual({
      exercise: 'Plank',
      timer,
    })
    expect(service.set).toHaveBeenCalledWith('alice', { exercise: 'Plank', timer: withoutId })
    expect(service.clear).not.toHaveBeenCalled()
  })

  test('set_exercise_timer with a null timer removes it for the user', async () => {
    const { call, service } = setup()
    expect(await call('set_exercise_timer', { exercise: 'Plank', timer: null })).toEqual({ cleared: true })
    expect(service.clear).toHaveBeenCalledWith('alice', 'Plank')
    expect(service.set).not.toHaveBeenCalled()
  })

  test('the descriptions point to the default hold timer', () => {
    const { tools } = setup()
    expect(tools.get('list_exercise_timers')!.description).toContain('strength_hold_timer')
    expect(tools.get('set_exercise_timer')!.description).toContain('strength_hold_timer')
  })
})
