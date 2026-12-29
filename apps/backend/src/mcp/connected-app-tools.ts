import { z } from 'zod'

import { disconnectClient, listConnections, type OAuthDeps } from '../services/oauth.ts'
import { errorResponse, jsonResponse, type McpServer } from './helpers.ts'

export interface ConnectedAppToolsDeps extends OAuthDeps {
  audit: (user: string, message: string, details: Record<string, unknown>) => void
}

const ABOUT =
  'A connected app is an app the user allowed to use this account from its consent page: an MCP client such as Claude, which has the whole account or may only read it, as the user chose, or an app that signs people in with their account and may do only what its scopes say.'

export const registerConnectedAppTools = (server: McpServer, user: string, deps: ConnectedAppToolsDeps) => {
  server.tool(
    'list_connected_apps',
    `List the apps and MCP clients connected to this account, newest first: client_id, name, website, scopes (what the user allowed it: null for an MCP client that has the whole account, "read" for one that may only read, or the scopes of an app) and when connected. ${ABOUT} Their tokens are never listed.`,
    {},
    async () => jsonResponse({ apps: await listConnections(deps, user), success: true }),
  )

  server.tool(
    'disconnect_app',
    `Disconnect an app or MCP client from this account, by its client_id from list_connected_apps. Every token it holds stops working at once, and it has to ask the user again to connect; disconnecting the MCP client you are called from ends your own access. What the app already published or stored stays. ${ABOUT}`,
    { client_id: z.string().min(1).describe('The client ID, from list_connected_apps') },
    async ({ client_id }) => {
      if (!(await disconnectClient(deps, user, client_id))) return errorResponse('No such connected app')
      deps.audit(user, 'Connected app disconnected', { client_id })
      return jsonResponse({ success: true })
    },
  )
}
