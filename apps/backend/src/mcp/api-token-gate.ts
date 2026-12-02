import type { McpServer } from './helpers.ts'

import { SESSION_ONLY_MESSAGE } from '../api/session-only.ts'
import { registeredTools } from './tool-catalogue.ts'

/** The tools that change a way into the account: the recovery address is one. */
export const SESSION_ONLY_TOOLS = new Set(['set_my_email'])

/** For a request that came with an API token: the REST twin of these tools is `sessionOnly`. */
export const refuseSessionOnlyTools = (server: McpServer): void => {
  const result = { content: [{ text: SESSION_ONLY_MESSAGE, type: 'text' as const }], isError: true }
  for (const [name, tool] of Object.entries(registeredTools(server))) {
    if (SESSION_ONLY_TOOLS.has(name)) tool.update({ callback: async () => result })
  }
}
