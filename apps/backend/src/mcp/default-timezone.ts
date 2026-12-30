import type { RegisteredTool } from '@modelcontextprotocol/sdk/server/mcp.js'
import type { CallToolResult } from '@modelcontextprotocol/sdk/types.js'

import { ianaTimezoneSchema } from '@aurboda/api-spec'
import { getObjectShape } from '@modelcontextprotocol/sdk/server/zod-compat.js'
import { z } from 'zod'

import type { McpServer } from './helpers.ts'

import { registeredTools } from './tool-catalogue.ts'

/** There `tz` is the setting itself, and leaving it out leaves it as it is. */
const TZ_IS_THE_SETTING = new Set(['update_user_settings'])

const TZ_DESCRIPTION = 'IANA time zone, e.g. "Europe/Stockholm"; the account\'s own when left out.'

/** An empty one is none. Only the plain string shows in the JSON schema. */
const optionalTimezone = z
  .string()
  .transform((value) => value || undefined)
  .pipe(ianaTimezoneSchema.optional())
  .optional()
  .meta({ description: TZ_DESCRIPTION })

type ToolRun = (args: Record<string, unknown>, extra: unknown) => Promise<CallToolResult>

const defaultToolTimezone = (tool: RegisteredTool, getTimezone: () => Promise<string>): void => {
  const shape = getObjectShape(tool.inputSchema)
  if (!shape?.tz || typeof tool.handler !== 'function') return
  const run = tool.handler as ToolRun
  tool.update({
    callback: async (args: Record<string, unknown>, extra: unknown) =>
      run({ ...args, tz: args.tz ?? (await getTimezone()) }, extra),
    paramsSchema: { ...shape, tz: optionalTimezone },
  })
}

/** Makes `tz` optional in every tool that takes one, checked the same way, and the account's own zone when left out. */
export const defaultTimezone = (server: McpServer, getTimezone: () => Promise<string>): void => {
  let zone: Promise<string> | undefined
  const zoneOnce = () => (zone ??= getTimezone())
  for (const [name, tool] of Object.entries(registeredTools(server))) {
    if (!TZ_IS_THE_SETTING.has(name)) defaultToolTimezone(tool, zoneOnce)
  }
}
