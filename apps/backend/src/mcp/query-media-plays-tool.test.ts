import { describe, expect, test, vi } from 'vitest'

import type { McpServer } from './helpers.ts'

const { getMediaPlaysWithKinds } = vi.hoisted(() => ({ getMediaPlaysWithKinds: vi.fn() }))

vi.mock('../services/media-artist-kinds.ts', () => ({
  getMediaPlaysWithKinds,
  getMediaPlayWithKind: vi.fn(),
}))

const { registerQueryTools } = await import('./query-tools.ts')

type ToolHandler = (params: Record<string, unknown>) => Promise<{ content: Array<{ text: string }> }>

const queryMediaPlays = (): ToolHandler => {
  const tools = new Map<string, ToolHandler>()
  const server = {
    tool: (name: string, _desc: string, _shape: unknown, handler: ToolHandler) => {
      tools.set(name, handler)
    },
  } as unknown as McpServer
  registerQueryTools(server, 'tester', async () => false)
  return tools.get('query_media_plays')!
}

describe('MCP query_media_plays', () => {
  test('passes the artist, the order and the limit on', async () => {
    getMediaPlaysWithKinds.mockResolvedValue([])
    const result = await queryMediaPlays()({
      artist: 'The Paper Lanterns',
      end: '2026-01-11T00:00:00Z',
      limit: 5,
      order: 'desc',
      start: '2026-01-10T00:00:00Z',
    })

    expect(JSON.parse(result.content[0].text)).toMatchObject({ data: [], success: true })
    expect(getMediaPlaysWithKinds).toHaveBeenCalledWith(
      'tester',
      { end: new Date('2026-01-11T00:00:00Z'), start: new Date('2026-01-10T00:00:00Z') },
      { artist: 'The Paper Lanterns', limit: 5, order: 'desc' },
    )
  })
})
