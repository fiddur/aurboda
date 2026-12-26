import type { RegisteredTool } from '@modelcontextprotocol/sdk/server/mcp.js'

import { type CallToolResult, McpError } from '@modelcontextprotocol/sdk/types.js'

import { logHiddenError, routeErrorMessage } from '../http-error.ts'
import { errorResponse, type McpServer } from './helpers.ts'
import { registeredTools } from './tool-catalogue.ts'

/** The message a tool may answer a caught error with; one kept from the caller is logged. */
export const toolErrorMessage = (tool: string, error: unknown, fallback?: string): string => {
  logHiddenError(`MCP tool ${tool}`, error)
  return routeErrorMessage(error, fallback)
}

type ToolRun = (...args: unknown[]) => CallToolResult | Promise<CallToolResult>

const guardTool = (name: string, tool: RegisteredTool): void => {
  if (typeof tool.handler !== 'function') return
  const run = tool.handler as ToolRun
  tool.update({
    callback: async (...args: unknown[]) => {
      try {
        return await run(...args)
      } catch (error) {
        if (error instanceof McpError) throw error
        return errorResponse(toolErrorMessage(name, error))
      }
    },
  })
}

/** The SDK answers a throwing tool with the error's own message, whatever threw it. */
export const guardToolErrors = (server: McpServer): void => {
  for (const [name, tool] of Object.entries(registeredTools(server))) guardTool(name, tool)
}
