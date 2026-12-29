import { ARCHIVE_IMPORT_ITEMS_MAX_LIMIT, ARCHIVE_IMPORTS_MAX_LIMIT } from '@aurboda/api-spec'
import { describe, expect, test } from 'vitest'

import type { McpServer } from './helpers.ts'

import { fakeArchiveImport } from '../test/fake-archive-import-deps.ts'
import { registerArchiveImportTools } from './archive-import-tools.ts'

type ToolResult = { content: Array<{ text: string }>; isError?: boolean }
type ToolHandler = (params: Record<string, unknown>) => Promise<ToolResult>

const setup = () => {
  const fake = fakeArchiveImport()
  const registered = new Map<string, { description: string; handler: ToolHandler }>()
  const server = {
    tool: (name: string, description: string, _shape: unknown, handler: ToolHandler) => {
      registered.set(name, { description, handler })
    },
  } as unknown as McpServer
  registerArchiveImportTools(server, 'tester', fake.deps)
  const call = async (name: string, params: Record<string, unknown> = {}) => {
    const result = await registered.get(name)!.handler(params)
    return result.isError ? { error: result.content[0].text } : JSON.parse(result.content[0].text)
  }
  return { call, fake, registered }
}

const CSV = 'Activity ID,Activity Date,Filename\n1,"Mar 4, 2019, 7:12:34 AM",\n'
const UNKNOWN = '1b4e28ba-2fa1-41d2-883f-0016d3cca427'

describe('archive import tools', () => {
  test('registers the six tools, explaining the flow', () => {
    const { registered } = setup()
    expect([...registered.keys()].sort()).toEqual([
      'check_archive_import_paths',
      'complete_archive_import',
      'import_archive_file',
      'list_archive_import_sources',
      'list_archive_imports',
      'start_archive_import',
    ])
    expect(registered.get('import_archive_file')!.description).toContain('4 MB')
    expect(registered.get('start_archive_import')!.description).toContain('check_archive_import_paths')
  })

  test('runs an import end to end', async () => {
    const { call, fake } = setup()
    expect((await call('list_archive_import_sources')).data[0].id).toBe('strava')

    const run = (await call('start_archive_import', { source: 'strava' })).data
    const index = await call('import_archive_file', {
      content_base64: Buffer.from(CSV).toString('base64'),
      id: run.id,
      path: 'activities.csv',
    })
    expect(index.data).toMatchObject({ outcome: 'indexed', run: { counts: { indexed: 1 } } })
    expect(
      (await call('check_archive_import_paths', { id: run.id, paths: ['activities.csv'] })).data,
    ).toEqual({
      needed: ['activities.csv'],
    })

    const completed = (await call('complete_archive_import', { id: run.id })).data
    expect(completed).toMatchObject({ counts: { imported: 1 }, status: 'completed' })
    expect(fake.activities).toHaveLength(1)

    expect((await call('list_archive_imports', { id: run.id })).data.status).toBe('completed')
    expect((await call('list_archive_imports', { limit: 20 })).data).toHaveLength(1)
    expect((await call('list_archive_imports', { id: run.id, items: true, limit: 10 })).data).toEqual([
      expect.objectContaining({ key: 'row:1', outcome: 'imported' }),
    ])
  })

  test('answers an unknown import as a tool error', async () => {
    const { call } = setup()
    expect(await call('list_archive_imports', { id: UNKNOWN })).toEqual({ error: 'Import not found' })
    expect(await call('list_archive_imports', { id: UNKNOWN, items: true })).toEqual({
      error: 'Import not found',
    })
    expect(await call('complete_archive_import', { id: UNKNOWN })).toEqual({ error: 'Import not found' })
  })

  test('list_archive_imports filters the items by outcome and takes more of them than of imports', async () => {
    const { call } = setup()
    const run = (await call('start_archive_import', { source: 'strava' })).data
    const items = { id: run.id, items: true, limit: ARCHIVE_IMPORT_ITEMS_MAX_LIMIT }
    expect((await call('list_archive_imports', { ...items, outcome: 'failed' })).data).toEqual([])
    expect((await call('list_archive_imports', { source: 'oura' })).data).toEqual([])
    expect(await call('list_archive_imports', { limit: ARCHIVE_IMPORTS_MAX_LIMIT + 1 })).toEqual({
      error: 'limit is at most 50 for a list of imports, and 500 for items.',
    })
  })

  test.each([
    [{ items: true }, 'items needs id.'],
    [{ outcome: 'failed' }, 'A list of imports does not take outcome.'],
    [{ id: UNKNOWN, limit: 5, outcome: 'failed' }, 'id without items does not take limit or outcome.'],
    [{ id: UNKNOWN, items: true, source: 'strava' }, 'items does not take source.'],
  ])('list_archive_imports refuses %j', async (params, error) => {
    expect(await setup().call('list_archive_imports', params)).toEqual({ error })
  })
})
