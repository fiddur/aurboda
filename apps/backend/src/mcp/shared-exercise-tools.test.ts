import { beforeEach, describe, expect, test, vi } from 'vitest'

import type { McpServer } from './helpers.ts'

vi.mock('../db/index.ts', async (importOriginal) => ({
  ...(await importOriginal<object>()),
  getSharedExerciseById: vi.fn(),
  listSharedExercises: vi.fn(),
}))
vi.mock('../services/shared-exercises.ts', async (importOriginal) => ({
  ...(await importOriginal<object>()),
  serializeSharedExercise: ({ id }: { id: string }, webHost: string, user: string) => ({ id, user, webHost }),
}))

const { getSharedExerciseById, listSharedExercises } = await import('../db/index.ts')
const { registerSharedExerciseTools } = await import('./shared-exercise-tools.ts')

type ToolHandler = (
  params: Record<string, unknown>,
) => Promise<{ content: { text: string }[]; isError?: boolean }>

const ID = '1b4e28ba-2fa1-41d2-883f-0016d3cca427'
const record = { id: ID } as NonNullable<Awaited<ReturnType<typeof getSharedExerciseById>>>
const serialized = { id: ID, user: 'alice', webHost: 'https://aurboda.test' }

const list = async (params: Record<string, unknown> = {}) => {
  const tools = new Map<string, ToolHandler>()
  const server = {
    tool: (name: string, _description: string, _shape: unknown, handler: ToolHandler) =>
      tools.set(name, handler),
  } as unknown as McpServer
  registerSharedExerciseTools(server, 'alice', 'https://aurboda.test')
  const { content, isError } = await tools.get('list_shared_exercises')!(params)
  return isError ? { error: content[0]!.text } : JSON.parse(content[0]!.text)
}

describe('list_shared_exercises', () => {
  beforeEach(() => vi.resetAllMocks())

  test('lists them all without an id', async () => {
    vi.mocked(listSharedExercises).mockResolvedValue([record])
    expect(await list()).toEqual([serialized])
    expect(listSharedExercises).toHaveBeenCalledWith('alice')
    expect(getSharedExerciseById).not.toHaveBeenCalled()
  })

  test('answers one by id, as a tool error when there is none', async () => {
    vi.mocked(getSharedExerciseById).mockResolvedValueOnce(record).mockResolvedValueOnce(null)
    expect(await list({ id: ID })).toEqual(serialized)
    expect(await list({ id: ID })).toEqual({ error: 'Shared exercise not found' })
    expect(getSharedExerciseById).toHaveBeenCalledWith('alice', ID)
    expect(listSharedExercises).not.toHaveBeenCalled()
  })
})
