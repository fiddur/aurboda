import { beforeEach, describe, expect, test, vi } from 'vitest'

import type { McpServer } from './helpers.ts'

const queries = vi.hoisted(() => ({
  assembleScreentimeBuckets: vi.fn(),
  getTopApps: vi.fn(),
  getUncategorizedApps: vi.fn(),
  queryProductivity: vi.fn(),
}))
const { getProductivityBucketed } = vi.hoisted(() => ({ getProductivityBucketed: vi.fn() }))

vi.mock('../db/index.ts', async (importOriginal) => ({
  ...(await importOriginal<object>()),
  getProductivityBucketed,
}))
vi.mock('../services/queries/index.ts', async (importOriginal) => ({
  ...(await importOriginal<object>()),
  ...queries,
}))

const { registerScreenTimeTools } = await import('./screen-time-tools.ts')

type ToolHandler = (
  params: Record<string, unknown>,
) => Promise<{ content: { text: string }[]; isError?: boolean }>

const TZ = 'Europe/Stockholm'
const RANGE = { end: '2026-01-11T00:00:00Z', start: '2026-01-10T00:00:00Z' }
const DATES = { end: new Date(RANGE.end), start: new Date(RANGE.start) }

const screenTime = async (params: Record<string, unknown> = {}) => {
  const tools = new Map<string, ToolHandler>()
  const server = {
    tool: (tool: string, _description: string, _shape: unknown, handler: ToolHandler) =>
      tools.set(tool, handler),
  } as unknown as McpServer
  registerScreenTimeTools(server, 'alice')
  const { content, isError } = await tools.get('query_screen_time')!({ ...RANGE, tz: TZ, ...params })
  return isError ? { error: content[0]!.text } : JSON.parse(content[0]!.text)
}

beforeEach(() => vi.clearAllMocks())

describe('query_screen_time', () => {
  test('answers the records by default', async () => {
    queries.queryProductivity.mockResolvedValue({ data: [{ activity: 'Editor' }] })
    expect(await screenTime()).toEqual({ data: [{ activity: 'Editor' }], success: true, tz: TZ })
    expect(queries.queryProductivity).toHaveBeenCalledWith('alice', DATES.start, DATES.end, undefined)
  })

  test('buckets answers the time per category with the range in tz', async () => {
    getProductivityBucketed.mockResolvedValue(['row'])
    queries.assembleScreentimeBuckets.mockReturnValue([{ start: RANGE.start }])
    expect(await screenTime({ bucket: '1d', view: 'buckets' })).toEqual({
      bucket: '1d',
      buckets: [{ start: '2026-01-10T01:00:00+01:00' }],
      end: '2026-01-11T01:00:00+01:00',
      start: '2026-01-10T01:00:00+01:00',
      success: true,
      tz: TZ,
    })
    expect(getProductivityBucketed).toHaveBeenCalledWith(
      'alice',
      DATES.start,
      DATES.end,
      expect.any(String),
      TZ,
    )
    expect(queries.assembleScreentimeBuckets).toHaveBeenCalledWith(['row'], 86_400_000)
  })

  test('the two lists of apps have their own default length', async () => {
    await screenTime({ view: 'top_apps' })
    expect(queries.getTopApps).toHaveBeenCalledWith('alice', DATES, 10)
    await screenTime({ view: 'uncategorized_apps' })
    expect(queries.getUncategorizedApps).toHaveBeenCalledWith('alice', DATES, { limit: 50, titles: 5 })
  })

  test.each([
    [{ limit: 5 }, 'view "records" does not take limit.'],
    [{ view: 'buckets' }, 'view "buckets" needs bucket.'],
    [{ titles: 3, view: 'top_apps' }, 'view "top_apps" does not take titles.'],
    [{ bucket: '1d', view: 'uncategorized_apps' }, 'view "uncategorized_apps" does not take bucket.'],
    [{ limit: 51, view: 'top_apps' }, 'Too big: expected number to be <=50 at limit'],
  ])('refuses %j before it reads anything', async (params, error) => {
    expect(await screenTime(params)).toEqual({ error })
    for (const read of [...Object.values(queries), getProductivityBucketed]) {
      expect(read).not.toHaveBeenCalled()
    }
  })
})
