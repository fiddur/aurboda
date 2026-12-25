import { NO_ACCOUNT_RECORD_ERROR } from '@aurboda/api-spec'
import { McpServer } from '@modelcontextprotocol/sdk/server/mcp.js'
import { describe, expect, test, vi } from 'vitest'

import type { SessionRevocation } from '../services/session-revocation.ts'

import { registerAdminSessionTools } from './admin-session-tools.ts'
import { refuseSessionOnlyTools } from './api-token-gate.ts'
import { registeredTools } from './tool-catalogue.ts'

const setup = (isAdmin = true) => {
  const signOutUser = vi.fn<SessionRevocation['signOutUser']>(async (username) => {
    if (username === 'alice') return { ok: true }
    return { error: username === 'rowless' ? 'no_account' : 'not_found', ok: false }
  })
  const server = new McpServer({ name: 'test', version: '1' })
  registerAdminSessionTools(server, 'root', { isAdmin: async () => isAdmin }, { signOutUser })
  const call = async (username: string) => {
    const handler = registeredTools(server).revoke_user_sessions.handler as unknown as (
      params: { username: string },
      extra: unknown,
    ) => Promise<{ content: { text: string }[]; isError?: boolean }>
    return handler({ username }, {})
  }
  return { call, server, signOutUser }
}

describe('revoke_user_sessions', () => {
  test("ends the user's sessions for an admin", async () => {
    const { call, signOutUser } = setup()
    expect(JSON.parse((await call('alice')).content[0].text)).toEqual({ success: true })
    expect(signOutUser).toHaveBeenCalledWith('alice', 'root')
  })

  test.each([
    ['nobody', 'User not found'],
    ['rowless', NO_ACCOUNT_RECORD_ERROR],
  ])('is an error for %s', async (username, message) => {
    const result = await setup().call(username)
    expect(result.isError).toBe(true)
    expect(result.content[0].text).toContain(message)
  })

  test('is refused to a user who is not an admin', async () => {
    const { call, signOutUser } = setup(false)
    expect((await call('alice')).isError).toBe(true)
    expect(signOutUser).not.toHaveBeenCalled()
  })

  test('is refused to an API token or a connected MCP client', async () => {
    const { call, server, signOutUser } = setup()
    refuseSessionOnlyTools(server, 'refused')
    expect((await call('alice')).content[0].text).toBe('refused')
    expect(signOutUser).not.toHaveBeenCalled()
  })
})
