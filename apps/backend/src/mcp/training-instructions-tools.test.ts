import { describe, expect, test, vi } from 'vitest'

import type { TrainingInstructionsService } from '../services/training-instructions.ts'
import type { McpServer } from './helpers.ts'

import { terseDescription } from './tool-catalogue.ts'
import { registerTrainingInstructionsTools } from './training-instructions-tools.ts'

type ToolHandler = (params: Record<string, unknown>) => Promise<{ content: Array<{ text: string }> }>

const stored = { text: 'Upper/lower, four days. Bad left knee.', updated_at: '2026-12-15T08:00:00.000Z' }

const setup = () => {
  const service: TrainingInstructionsService = {
    get: vi.fn(async () => stored),
    set: vi.fn(async (_user: string, text: string) => ({ text, updated_at: stored.updated_at })),
  }
  const tools = new Map<string, { description: string; handler: ToolHandler }>()
  const server = {
    tool: (name: string, description: string, _shape: unknown, handler: ToolHandler) =>
      tools.set(name, { description, handler }),
  } as unknown as McpServer
  registerTrainingInstructionsTools(server, 'alice', service)
  const call = async (name: string, params: Record<string, unknown> = {}) =>
    (await tools.get(name)!.handler(params)).content[0]!.text
  return { call, service, tools }
}

describe('training instructions MCP tools', () => {
  test('registers get and set', () => {
    expect([...setup().tools.keys()].sort()).toEqual([
      'get_training_instructions',
      'set_training_instructions',
    ])
  })

  test('get_training_instructions reads them for the user', async () => {
    const { call, service } = setup()
    expect(JSON.parse(await call('get_training_instructions'))).toEqual(stored)
    expect(service.get).toHaveBeenCalledWith('alice')
  })

  test('set_training_instructions replaces them for the user', async () => {
    const { call, service } = setup()
    expect(JSON.parse(await call('set_training_instructions', { text: 'Full body, twice a week.' }))).toEqual(
      {
        text: 'Full body, twice a week.',
        updated_at: stored.updated_at,
      },
    )
    expect(service.set).toHaveBeenCalledWith('alice', 'Full body, twice a week.')
  })

  test('the short description of get_training_instructions says to read it before planning', () => {
    const { description } = setup().tools.get('get_training_instructions')!
    expect(description).toContain('create_strength_plan')
  })

  test('set_training_instructions says it replaces the whole text', () => {
    const { description } = setup().tools.get('set_training_instructions')!
    expect(terseDescription(description)).toContain('10000 characters')
    expect(description).toContain('replaces the whole text')
  })
})
