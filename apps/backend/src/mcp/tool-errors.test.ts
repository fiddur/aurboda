import { McpServer } from '@modelcontextprotocol/sdk/server/mcp.js'
import { ErrorCode, McpError } from '@modelcontextprotocol/sdk/types.js'
import { AxiosError, AxiosHeaders } from 'axios'
import { afterEach, beforeEach, describe, expect, type MockInstance, test, vi } from 'vitest'
import { z } from 'zod'

import { httpError } from '../http-error.ts'
import { errorResponse, jsonResponse } from './helpers.ts'
import { registeredTools } from './tool-catalogue.ts'
import { guardToolErrors, toolErrorMessage } from './tool-errors.ts'

const pgError = () =>
  Object.assign(new Error('relation "tags" does not exist'), {
    code: '42P01',
    routine: 'parserOpenTable',
    severity: 'ERROR',
  })

let logged: MockInstance<typeof console.error>

beforeEach(() => {
  logged = vi.spyOn(console, 'error').mockImplementation(() => {})
})

afterEach(() => logged.mockRestore())

const serverWith = (handler: (...args: unknown[]) => Promise<ReturnType<typeof jsonResponse>>) => {
  const server = new McpServer({ name: 'test', version: '1.0.0' })
  server.tool('with_input', 'Takes input', { id: z.string() }, (args, extra) => handler(args, extra))
  server.registerTool('without_input', { description: 'Takes none' }, (extra) => handler(extra))
  guardToolErrors(server)
  return server
}

const run = (server: McpServer, name: string, ...args: unknown[]) =>
  (registeredTools(server)[name].handler as (...args: unknown[]) => Promise<unknown>)(...args)

const throwing = (error: unknown) =>
  serverWith(async () => {
    throw error
  })

describe('guardToolErrors', () => {
  test('answers a database error with a generic message and logs it under the tool name', async () => {
    const error = pgError()
    expect(await run(throwing(error), 'with_input', {}, {})).toEqual(errorResponse('Internal server error'))
    expect(logged.mock.calls).toEqual([['MCP tool with_input failed:', error]])
  })

  test.each([
    ['a plain Error', new Error('User has no Oura OAuth token')],
    ['an httpError', httpError(404, 'Activity not found')],
  ])('answers %s with its own message, unlogged', async (_name, error) => {
    expect(await run(throwing(error), 'with_input', {}, {})).toEqual(errorResponse(error.message))
    expect(logged).not.toHaveBeenCalled()
  })

  test('rethrows an McpError', async () => {
    const error = new McpError(ErrorCode.UrlElicitationRequired, 'Open the page')
    await expect(run(throwing(error), 'with_input', {}, {})).rejects.toBe(error)
  })

  test('returns a result untouched and forwards the arguments', async () => {
    const result = jsonResponse({ success: true })
    const handler = vi.fn(async () => result)
    const server = serverWith(handler)
    const args = { id: 'a' }
    const extra = { requestId: 1 }

    expect(await run(server, 'with_input', args, extra)).toBe(result)
    expect(await run(server, 'without_input', extra)).toBe(result)
    expect(handler.mock.calls).toEqual([[args, extra], [extra]])
  })

  test('keeps the input schema of the tools it wraps', () => {
    expect(registeredTools(serverWith(vi.fn())).with_input.inputSchema).toBeDefined()
  })
})

describe('toolErrorMessage', () => {
  test('keeps a message written for the caller, unlogged', () => {
    expect(toolErrorMessage('sync_source oura', new Error('Oura is not connected'), 'Sync failed')).toBe(
      'Oura is not connected',
    )
    expect(logged).not.toHaveBeenCalled()
  })

  test('replaces a database message with the fallback and logs the error', () => {
    const error = pgError()
    expect(toolErrorMessage('merge_food_items', error, 'Merge failed')).toBe('Merge failed')
    expect(toolErrorMessage('get_trend', error)).toBe('Internal server error')
    expect(logged.mock.calls).toEqual([
      ['MCP tool merge_food_items failed:', error],
      ['MCP tool get_trend failed:', error],
    ])
  })

  test('logs an Axios error by its stack, without the request it carries', () => {
    const headers = new AxiosHeaders({ Authorization: 'Bearer secret-token' })
    const error = new AxiosError('connect ECONNREFUSED 10.0.3.7:80', 'ECONNREFUSED', { headers })
    expect(toolErrorMessage('sync_source oura', error)).toBe('Internal server error')
    expect(logged.mock.calls).toEqual([['MCP tool sync_source oura failed:', error.stack]])
  })
})
