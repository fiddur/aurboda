import { McpServer } from '@modelcontextprotocol/sdk/server/mcp.js'
import { describe, expect, test, vi } from 'vitest'

import { createFakeOAuthDb } from '../test/fake-oauth-db.ts'
import { registerConnectedAppTools } from './connected-app-tools.ts'
import { toolAnnotations } from './tool-annotations.ts'
import { registeredTools } from './tool-catalogue.ts'

const setup = async (scope: string | null = null) => {
  const { centralDb, tokens } = createFakeOAuthDb()
  await centralDb.createOAuthClient({
    client_id: 'aur_claude',
    client_name: 'Claude',
    redirect_uris: ['https://client.test/cb'],
    token_endpoint_auth_method: 'none',
  })
  await centralDb.saveOAuthToken({
    client_id: 'aur_claude',
    created_at: new Date('2026-12-01T12:00:00Z'),
    expires_at: null,
    parent_token: null,
    revoked: false,
    scope,
    token: 'the-stored-token',
    token_type: 'access',
    username: 'alice',
  })
  const audit = vi.fn()
  const server = new McpServer({ name: 'test', version: '1' })
  registerConnectedAppTools(server, 'alice', { audit, centralDb })
  const call = async (name: string, params: Record<string, unknown> = {}) => {
    const handler = registeredTools(server)[name].handler as unknown as (
      params: Record<string, unknown>,
      extra: unknown,
    ) => Promise<{ content: { text: string }[]; isError?: boolean }>
    const result = await handler(params, {})
    return { isError: result.isError ?? false, text: result.content[0].text }
  }
  return { audit, call, tokens }
}

describe('connected app tools', () => {
  test('list_connected_apps lists them without their tokens', async () => {
    const { call } = await setup()
    const { text } = await call('list_connected_apps')
    expect(JSON.parse(text)).toEqual({
      apps: [
        {
          client_id: 'aur_claude',
          connected_at: '2026-12-01T12:00:00.000Z',
          name: 'Claude',
          scopes: null,
          website: null,
        },
      ],
      success: true,
    })
    expect(text).not.toContain('the-stored-token')
  })

  test('list_connected_apps says that an MCP client may only read', async () => {
    const { call } = await setup('read')
    expect(JSON.parse((await call('list_connected_apps')).text).apps).toMatchObject([{ scopes: ['read'] }])
  })

  test('disconnect_app ends its tokens and audits it, or says there is none', async () => {
    const { audit, call, tokens } = await setup()
    expect((await call('disconnect_app', { client_id: 'aur_claude' })).isError).toBe(false)
    expect(tokens[0].revoked).toBe(true)
    expect(audit).toHaveBeenCalledExactlyOnceWith('alice', 'Connected app disconnected', {
      client_id: 'aur_claude',
    })
    expect(await call('disconnect_app', { client_id: 'aur_claude' })).toEqual({
      isError: true,
      text: 'No such connected app',
    })
  })

  test('listing is read-only and disconnecting destructive', () => {
    expect(toolAnnotations('list_connected_apps')).toMatchObject({ readOnlyHint: true })
    expect(toolAnnotations('disconnect_app')).toMatchObject({ destructiveHint: true, readOnlyHint: false })
  })
})
