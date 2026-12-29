import { describe, expect, test, vi } from 'vitest'

import type { CentralDb } from '../services/central-db.ts'
import type { McpServer } from './helpers.ts'

import { registerImportTools } from './import-tools.ts'

type ToolHandler = (
  params: Record<string, unknown>,
) => Promise<{ content: { text: string }[]; isError?: boolean }>

const ID = '1b4e28ba-2fa1-41d2-883f-0016d3cca427'
const job = { id: ID, status: 'running' }

const setup = (isAdmin = true) => {
  const centralDb = {
    getImportJobById: vi.fn(async (id: string) => (id === ID ? job : null)),
    isAdmin: vi.fn(async () => isAdmin),
    listImportJobs: vi.fn(async () => [job]),
  }
  const tools = new Map<string, ToolHandler>()
  const server = {
    tool: (name: string, _description: string, _shape: unknown, handler: ToolHandler) =>
      tools.set(name, handler),
  } as unknown as McpServer
  registerImportTools(server, 'alice', centralDb as unknown as CentralDb)
  const call = async (params: Record<string, unknown> = {}) => {
    const { content, isError } = await tools.get('list_import_jobs')!(params)
    return isError ? { error: content[0]!.text } : JSON.parse(content[0]!.text)
  }
  return { call, centralDb }
}

describe('list_import_jobs', () => {
  test('lists the recent jobs, ten unless told otherwise', async () => {
    const { call, centralDb } = setup()
    expect(await call()).toEqual({ data: [job], success: true })
    expect(centralDb.listImportJobs).toHaveBeenCalledWith(undefined, 10)
    await call({ limit: 100, source: 'livsmedelsverket' })
    expect(centralDb.listImportJobs).toHaveBeenLastCalledWith('livsmedelsverket', 100)
  })

  test('answers one job by id', async () => {
    const { call, centralDb } = setup()
    expect(await call({ id: ID })).toEqual({ data: job, success: true })
    expect(await call({ id: 'other' })).toEqual({ error: 'Import job not found' })
    expect(await call({ id: ID, limit: 5 })).toEqual({ error: 'id does not take limit.' })
    expect(centralDb.listImportJobs).not.toHaveBeenCalled()
  })

  test.each([{}, { id: ID }])('is for admins, given %j', async (params) => {
    const { call, centralDb } = setup(false)
    expect(await call(params)).toEqual({ error: 'Admin permission required' })
    expect(centralDb.getImportJobById).not.toHaveBeenCalled()
    expect(centralDb.listImportJobs).not.toHaveBeenCalled()
  })
})
