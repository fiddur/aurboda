import { NO_ACCOUNT_RECORD_ERROR } from '@aurboda/api-spec'
import { z } from 'zod'

import type { CentralDb } from '../services/central-db.ts'
import type { SessionRevocation } from '../services/session-revocation.ts'

import { errorResponse, jsonResponse, type McpServer } from './helpers.ts'

export const registerAdminSessionTools = (
  server: McpServer,
  user: string,
  centralDb: Pick<CentralDb, 'isAdmin'>,
  sessionRevocation: Pick<SessionRevocation, 'signOutUser'>,
) => {
  server.tool(
    'revoke_user_sessions',
    "End every session of a user: every browser and the Android app must sign in again. The user's API tokens, connected MCP clients and Health Bridge devices keep working. Needs a session token, not an API token or a connected MCP client. Admin-only.",
    { username: z.string().min(1).describe('Username') },
    async ({ username }) => {
      if (!(await centralDb.isAdmin(user))) return errorResponse('Admin permission required')
      const result = await sessionRevocation.signOutUser(username, user)
      if (result.ok) return jsonResponse({ success: true })
      return errorResponse(result.error === 'not_found' ? 'User not found' : NO_ACCOUNT_RECORD_ERROR)
    },
  )
}
