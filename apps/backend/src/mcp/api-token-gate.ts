import type { RegisteredTool } from '@modelcontextprotocol/sdk/server/mcp.js'

import {
  isAdminTool,
  SESSION_ONLY_TOOLS,
  type TokenNeed,
  tokenScopesAllow,
  toolNeeds,
} from '@aurboda/api-spec'

import type { McpServer } from './helpers.ts'

import { SESSION_ONLY_MCP_CLIENT_MESSAGE, SESSION_ONLY_MESSAGE } from '../api/session-only.ts'
import { isApiToken } from '../services/api-tokens.ts'
import { isOAuthAccessToken } from '../services/oauth.ts'
import { registeredTools, unlistTool } from './tool-catalogue.ts'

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

/** Leaves the tool out of the list, and answers a call by name with the message. */
const refuseTool = (tool: RegisteredTool, message: string): void => {
  const result = { content: [{ text: message, type: 'text' as const }], isError: true }
  tool.update({ callback: async () => result })
  // The SDK checks the arguments first where there is a schema, and would complain about those instead.
  tool.inputSchema = undefined
  unlistTool(tool)
}

/** For a request whose credential is not a session token: the REST twin of these tools is `sessionOnly`. */
export const refuseSessionOnlyTools = (server: McpServer, message: string): void => {
  for (const [name, tool] of Object.entries(registeredTools(server))) {
    if (sessionOnlyTools.has(name)) refuseTool(tool, message)
  }
}

/** For someone who is not an admin. The tools check that themselves too, but only once the arguments are right. */
export const refuseAdminTools = (server: McpServer): void => {
  for (const [name, tool] of Object.entries(registeredTools(server))) {
    if (isAdminTool(name)) refuseTool(tool, 'Admin permission required')
  }
}

/** Describes the listed tools only, so whoever gets in may call it. */
const ALWAYS_OPEN = new Set(['describe_tools'])

const WITHOUT_TWIN: readonly TokenNeed[] = ['unlisted']

/** The first of the needs of a tool that these scopes do not have, or null when they have them all. */
export const missingNeed = (
  scopes: readonly string[] | null,
  needs: readonly TokenNeed[] | null,
): TokenNeed | null => (needs ?? WITHOUT_TWIN).find((need) => !tokenScopesAllow(scopes, need)) ?? null

export const missingToolNeed = (scopes: readonly string[] | null, tool: string): TokenNeed | null =>
  ALWAYS_OPEN.has(tool) ? null : missingNeed(scopes, toolNeeds(tool))

/**
 * Leaves out the tools that the scopes do not open, and refuses one that is called by name with what `messageOf` says
 * of the need. A tool registered after this is not limited.
 */
export const limitTools = (
  server: McpServer,
  scopes: readonly string[] | null,
  messageOf: (need: TokenNeed) => string,
): void => {
  if (scopes === null) return
  for (const [name, tool] of Object.entries(registeredTools(server))) {
    const missing = missingToolNeed(scopes, name)
    if (missing !== null) refuseTool(tool, messageOf(missing))
  }
}

const RECONNECT_HINT =
  'disconnect this client in Aurboda, in Settings under Connected apps, then connect it again and choose Full access.'

/** Why an MCP client that was connected with Read only is refused where `need` is asked for. */
export const readOnlyClientMessage = (need: TokenNeed): string =>
  need === 'admin'
    ? 'This connection is read only and may not do this. Only an admin can, with a client connected with Full access.'
    : `This connection is read only and may not do this. To let it do more, ${RECONNECT_HINT}`

export const READ_ONLY_CLIENT_INSTRUCTIONS = `This connection is read only: the tools that change something are not listed. To let it do more, its owner has to ${RECONNECT_HINT}`

export const SESSION_ONLY_INSTRUCTIONS =
  'Deleting an account, signing another account out, downloading the whole database, changing the recovery email, pairing a Health Bridge iPhone and changing the sign-in settings can only be done signed in to Aurboda itself, so no tool is listed for them.'
