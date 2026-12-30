import { beforeEach, describe, expect, test, vi } from 'vitest'

import type { McpServer } from './helpers.ts'

const { getMediaPlaysWithKinds, getMediaPlayWithKind, getMediaSummary, getTopMedia } = vi.hoisted(() => ({
  getMediaPlaysWithKinds: vi.fn(),
  getMediaPlayWithKind: vi.fn(),
  getMediaSummary: vi.fn(),
  getTopMedia: vi.fn(),
}))

vi.mock('../services/media-artist-kinds.ts', () => ({ getMediaPlaysWithKinds, getMediaPlayWithKind }))
vi.mock('../services/queries/index.ts', async (importOriginal) => ({
  ...(await importOriginal<object>()),
  getMediaSummary,
  getTopMedia,
}))

const { registerMediaTools } = await import('./media-tools.ts')

type ToolHandler = (
  params: Record<string, unknown>,
) => Promise<{ content: { text: string }[]; isError?: boolean }>

const RANGE = { end: '2026-01-11T00:00:00Z', start: '2026-01-10T00:00:00Z' }
const DATES = { end: new Date(RANGE.end), start: new Date(RANGE.start) }

const call = async (name: string, params: Record<string, unknown> = {}) => {
  const tools = new Map<string, ToolHandler>()
  const server = {
    tool: (tool: string, _description: string, _shape: unknown, handler: ToolHandler) =>
      tools.set(tool, handler),
  } as unknown as McpServer
  registerMediaTools(server, 'alice')
  const { content, isError } = await tools.get(name)!({ tz: 'UTC', ...params })
  return isError ? { error: content[0]!.text } : JSON.parse(content[0]!.text)
}

beforeEach(() => vi.clearAllMocks())

describe('query_media_plays', () => {
  test('passes the artist, the order and the limit on, oldest first by default', async () => {
    getMediaPlaysWithKinds.mockResolvedValue([])
    const asked = { artist: 'The Paper Lanterns', limit: 5, order: 'desc' }
    expect(await call('query_media_plays', { ...RANGE, ...asked })).toEqual({
      data: [],
      success: true,
      tz: 'UTC',
    })
    expect(getMediaPlaysWithKinds).toHaveBeenLastCalledWith('alice', DATES, asked)

    await call('query_media_plays', RANGE)
    expect(getMediaPlaysWithKinds).toHaveBeenLastCalledWith('alice', DATES, { order: 'asc' })
  })

  test('answers one play by its id', async () => {
    getMediaPlayWithKind.mockResolvedValueOnce({ id: 'a/b' }).mockResolvedValueOnce(null)
    expect(await call('query_media_plays', { id: 'a/b' })).toEqual({
      data: { id: 'a/b' },
      success: true,
      tz: 'UTC',
    })
    expect(getMediaPlayWithKind).toHaveBeenCalledWith('alice', 'a/b')
    expect(await call('query_media_plays', { id: 'gone' })).toEqual({ error: 'Media play not found' })
  })

  test.each([
    [{}, 'A list of plays needs start and end.'],
    [{ start: RANGE.start }, 'A list of plays needs end.'],
    [{ ...RANGE, id: 'a/b' }, 'id does not take end or start.'],
  ])('refuses %j before it reads anything', async (params, error) => {
    expect(await call('query_media_plays', params)).toEqual({ error })
    expect(getMediaPlaysWithKinds).not.toHaveBeenCalled()
    expect(getMediaPlayWithKind).not.toHaveBeenCalled()
  })
})

describe('get_media_summary', () => {
  test('answers the summary by default, or only the most played', async () => {
    getMediaSummary.mockResolvedValue({ total_plays: 4 })
    getTopMedia.mockResolvedValue({ distinct: 1 })
    expect(await call('get_media_summary', { ...RANGE, limit: 1000 })).toMatchObject({
      data: { total_plays: 4 },
    })
    expect(getMediaSummary).toHaveBeenCalledWith('alice', expect.objectContaining({ ...DATES, limit: 1000 }))

    expect(await call('get_media_summary', { ...RANGE, by: 'track', view: 'top' })).toMatchObject({
      data: { distinct: 1 },
    })
    expect(getTopMedia).toHaveBeenCalledWith('alice', DATES, 'track', 10, undefined)
  })

  test.each([
    [{ by: 'track' }, 'view "summary" does not take by.'],
    [{ view: 'top' }, 'view "top" needs by.'],
    [{ by: 'track', kinds: 'music', view: 'top' }, 'view "top" does not take kinds.'],
    [{ by: 'track', limit: 51, view: 'top' }, 'Too big: expected number to be <=50 at limit'],
  ])('refuses %j before it reads anything', async (params, error) => {
    expect(await call('get_media_summary', { ...RANGE, ...params })).toEqual({ error })
    expect(getMediaSummary).not.toHaveBeenCalled()
    expect(getTopMedia).not.toHaveBeenCalled()
  })
})
