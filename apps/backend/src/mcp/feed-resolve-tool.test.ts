import { describe, expect, test } from 'vitest'

import type { ResolveFediverse } from '../services/feed-resolve.ts'
import type { McpServer } from './helpers.ts'

import { registerFeedTools } from './feed-tools.ts'
import { toolAnnotations } from './tool-annotations.ts'

type ToolHandler = (
  params: Record<string, unknown>,
) => Promise<{ content: { text: string }[]; isError?: boolean }>

const setup = (resolveFediverse?: ResolveFediverse) => {
  const tools = new Map<string, ToolHandler>()
  const server = {
    tool: (name: string, _desc: string, _shape: unknown, handler: ToolHandler) => {
      tools.set(name, handler)
    },
  } as unknown as McpServer
  registerFeedTools(server, 'fiddur', { resolveFediverse })
  const handler = tools.get('resolve_fediverse_url')
  if (handler == null) throw new Error('no resolve_fediverse_url')
  return handler
}

describe('resolve_fediverse_url', () => {
  const account = {
    actor_uri: 'https://remote.example/users/alice',
    avatar_url: null,
    display_name: null,
    following: null,
    handle: '@alice@remote.example',
    is_self: false,
    url: null,
  }

  test('answers what the address is', async () => {
    const result = await setup(async (user, uri) => {
      expect([user, uri]).toEqual(['fiddur', '@alice@remote.example'])
      return { account, kind: 'account', ok: true }
    })({ uri: '@alice@remote.example' })
    expect(result.isError).toBeFalsy()
    expect(JSON.parse(result.content[0].text)).toEqual({ account, kind: 'account' })
  })

  test('reports a failure, and that it is unavailable without federation', async () => {
    const failed = await setup(async () => ({ error: 'Not a fediverse address.', ok: false, status: 400 }))({
      uri: 'x',
    })
    expect(failed.isError).toBe(true)
    expect(failed.content[0].text).toContain('Not a fediverse address.')
    expect((await setup()({ uri: 'x' })).isError).toBe(true)
  })

  test('is annotated as writing, not destructive, and reaching other servers', () => {
    expect(toolAnnotations('resolve_fediverse_url')).toEqual({
      destructiveHint: false,
      idempotentHint: true,
      openWorldHint: true,
      readOnlyHint: false,
    })
  })
})
