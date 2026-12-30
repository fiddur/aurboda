import type { createMcpRouter } from '../mcp.ts'

type McpDeps = NonNullable<Parameters<typeof createMcpRouter>[1]>

/** What makes the MCP server register every tool it has. None of it runs. */
export const everyMcpDep: McpDeps = {
  accountDeleter: {} as never,
  accountEmail: {} as never,
  accountPlans: {} as never,
  adminUsers: {} as never,
  autosharePreviewDeps: {} as never,
  centralDb: { isAdmin: async () => true } as never,
  changelog: [],
  oidcProviders: {} as never,
  postUpdateResender: {} as never,
  publicTagModeration: {} as never,
  relayActions: {} as never,
  requestDumpLink: async () => {
    throw new Error('not available in a test')
  },
  runNotificationAction: {} as never,
  sessionRevocation: {} as never,
  signInSettings: {} as never,
  skipAutoshare: {} as never,
  webPush: {} as never,
}
