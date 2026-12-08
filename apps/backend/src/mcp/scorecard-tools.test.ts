import type { Scorecard } from '@aurboda/api-spec'

import { describe, expect, test, vi } from 'vitest'

import type { ScorecardService } from '../services/scorecard/index.ts'
import type { McpServer } from './helpers.ts'

import { scorecardTemplates } from '../services/scorecard/templates.ts'
import { definition } from '../test/fake-scorecard-deps.ts'
import { registerScorecardTools } from './scorecard-tools.ts'

type ToolHandler = (
  params: Record<string, unknown>,
) => Promise<{ content: Array<{ text: string }>; isError?: boolean }>

const scorecard: Scorecard = {
  areas: [],
  areas_scored: 0,
  areas_total: 0,
  at: '2026-06-15T12:00:00.000Z',
  created_at: '2026-06-01T00:00:00.000Z',
  id: '11111111-1111-4111-8111-111111111111',
  name: 'Mine',
  score: null,
  updated_at: '2026-06-01T00:00:00.000Z',
}

const setup = (overrides: Partial<ScorecardService> = {}) => {
  const service: ScorecardService = {
    get: vi.fn(async () => scorecard),
    remove: vi.fn(async () => ({ data: null, success: true as const })),
    restorable: vi.fn(async () => false),
    restore: vi.fn(async () => ({ data: scorecard, success: true as const })),
    set: vi.fn(async () => ({ data: scorecard, success: true as const })),
    templates: vi.fn(() => [...scorecardTemplates]),
    ...overrides,
  }
  const tools = new Map<string, { description: string; handler: ToolHandler }>()
  const server = {
    tool: (name: string, description: string, _shape: unknown, handler: ToolHandler) =>
      tools.set(name, { description, handler }),
  } as unknown as McpServer
  registerScorecardTools(server, 'alice', service)
  const call = async (name: string, params: Record<string, unknown> = {}) => tools.get(name)!.handler(params)
  const text = async (name: string, params: Record<string, unknown> = {}) =>
    (await call(name, params)).content[0]!.text
  return { call, service, text, tools }
}

describe('scorecard MCP tools', () => {
  test('registers the five tools, each saying rows read existing data where it matters', () => {
    const { tools } = setup()
    expect([...tools.keys()].sort()).toEqual([
      'delete_scorecard',
      'get_scorecard',
      'list_scorecard_templates',
      'restore_scorecard',
      'set_scorecard',
    ])
    expect(tools.get('set_scorecard')!.description).toContain('reads a result Aurboda already has')
    expect(tools.get('get_scorecard')!.description).toContain('existing metrics')
  })

  test('get_scorecard passes `at` as a date', async () => {
    const { service, text } = setup()
    expect(JSON.parse(await text('get_scorecard', { at: '2026-05-01T00:00:00Z' }))).toEqual({ scorecard })
    expect(service.get).toHaveBeenCalledWith('alice', new Date('2026-05-01T00:00:00Z'))
    await text('get_scorecard')
    expect(service.get).toHaveBeenLastCalledWith('alice', undefined)
    expect(service.restorable).not.toHaveBeenCalled()
  })

  test('get_scorecard without one says whether a deleted one can be restored', async () => {
    const { service, text } = setup({ get: vi.fn(async () => null), restorable: vi.fn(async () => true) })
    expect(JSON.parse(await text('get_scorecard'))).toEqual({ restorable: true, scorecard: null })
    expect(service.restorable).toHaveBeenCalledWith('alice')
  })

  test('set_scorecard saves for the user and reports a refusal as a tool error', async () => {
    const { service, text } = setup()
    const body = definition()
    expect(JSON.parse(await text('set_scorecard', body))).toEqual({ scorecard })
    expect(service.set).toHaveBeenCalledWith('alice', body)
    const refused = setup({
      set: vi.fn(async () => ({
        error: 'Duplicate row id "r"',
        status: 400 as const,
        success: false as const,
      })),
    })
    const result = await refused.call('set_scorecard', body)
    expect(result).toMatchObject({ content: [{ text: 'Duplicate row id "r"' }], isError: true })
  })

  test('delete, restore and templates', async () => {
    const { text } = setup()
    expect(JSON.parse(await text('delete_scorecard'))).toEqual({ deleted: true })
    expect(JSON.parse(await text('restore_scorecard'))).toEqual({ scorecard })
    expect(JSON.parse(await text('list_scorecard_templates')).templates[0].id).toBe('galpin')
    const none = setup({
      remove: vi.fn(async () => ({ error: 'No scorecard', status: 404 as const, success: false as const })),
    })
    expect((await none.call('delete_scorecard')).isError).toBe(true)
  })
})
