import { SESSION_ONLY_TOOLS } from '@aurboda/api-spec'

import type { McpServer } from './helpers.ts'

import { SESSION_ONLY_MESSAGE } from '../api/session-only.ts'
import { registeredTools } from './tool-catalogue.ts'

const sessionOnlyTools = new Set<string>(SESSION_ONLY_TOOLS)

/** For a request that came with an API token: the REST twin of these tools is `sessionOnly`. */
export const refuseSessionOnlyTools = (server: McpServer): void => {
  const result = { content: [{ text: SESSION_ONLY_MESSAGE, type: 'text' as const }], isError: true }
  for (const [name, tool] of Object.entries(registeredTools(server))) {
    if (sessionOnlyTools.has(name)) tool.update({ callback: async () => result })
  }
}
