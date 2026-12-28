import { SESSION_ONLY_TOOLS } from '@aurboda/api-spec'

import type { McpServer } from './helpers.ts'

import { SESSION_ONLY_MCP_CLIENT_MESSAGE, SESSION_ONLY_MESSAGE } from '../api/session-only.ts'
import { isApiToken } from '../services/api-tokens.ts'
import { isOAuthAccessToken } from '../services/oauth.ts'
import { registeredTools } from './tool-catalogue.ts'

export type McpCredentialKind = 'oauth' | 'api_token' | 'session'

export const mcpCredentialKind = (token: string): McpCredentialKind => {
  if (isOAuthAccessToken(token)) return 'oauth'
  return isApiToken(token) ? 'api_token' : 'session'
}

export const sessionOnlyRefusals: Record<Exclude<McpCredentialKind, 'session'>, string> = {
  api_token: SESSION_ONLY_MESSAGE,
  oauth: SESSION_ONLY_MCP_CLIENT_MESSAGE,
}

const sessionOnlyTools = new Set<string>(SESSION_ONLY_TOOLS)

export const isSessionOnlyTool = (name: string): boolean => sessionOnlyTools.has(name)

/** For a request whose credential is not a session token: the REST twin of these tools is `sessionOnly`. */
export const refuseSessionOnlyTools = (server: McpServer, message: string): void => {
  const result = { content: [{ text: message, type: 'text' as const }], isError: true }
  for (const [name, tool] of Object.entries(registeredTools(server))) {
    if (sessionOnlyTools.has(name)) tool.update({ callback: async () => result })
  }
}
