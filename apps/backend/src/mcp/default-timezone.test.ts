import { ianaTimezoneSchema, tzSchema } from '@aurboda/api-spec'
import { McpServer } from '@modelcontextprotocol/sdk/server/mcp.js'
import { describe, expect, test, vi } from 'vitest'
import { z } from 'zod'

import { defaultTimezone } from './default-timezone.ts'
import { jsonResponse } from './helpers.ts'
import { fullToolDefinition, registeredTools } from './tool-catalogue.ts'

const setup = (getTimezone = vi.fn(async () => 'Europe/Stockholm')) => {
  const server = new McpServer({ name: 'test', version: '1.0.0' })
  const echo = async (args: unknown) => jsonResponse(args)
  server.tool('required', 'Takes tz', { id: z.string(), tz: tzSchema }, echo)
  server.tool(
    'optional',
    'May take tz',
    { tz: ianaTimezoneSchema.optional().meta({ description: 'Defaults to UTC.' }) },
    echo,
  )
  server.tool('update_user_settings', 'The setting', { tz: ianaTimezoneSchema.nullable().optional() }, echo)
  server.tool('without', 'Takes none', { id: z.string() }, echo)
  const before = { ...registeredTools(server).without }
  defaultTimezone(server, getTimezone)
  const tools = registeredTools(server)
  const call = async (name: string, args: Record<string, unknown>) => {
    const { handler, inputSchema } = tools[name]!
    const parsed = (inputSchema as z.ZodType).parse(args)
    const run = handler as unknown as (
      args: unknown,
      extra: unknown,
    ) => Promise<{ content: { text: string }[] }>
    return JSON.parse((await run(parsed, {})).content[0]!.text) as unknown
  }
  const schemaOf = (name: string) => fullToolDefinition(name, tools[name]!).input_schema
  return { before, call, getTimezone, schemaOf, tools }
}

describe('defaultTimezone', () => {
  test('makes tz optional, and says what it is when left out', () => {
    const { schemaOf } = setup()
    const tz = {
      description: 'IANA time zone, e.g. "Europe/Stockholm"; the account\'s own when left out.',
      type: 'string',
    }
    expect(schemaOf('required')).toMatchObject({ properties: { tz }, required: ['id'] })
    expect(schemaOf('optional')).toMatchObject({ properties: { tz } })
  })

  test.each([[{}], [{ tz: '' }]])("fills in the account's zone for %j", async (args) => {
    const { call } = setup()
    expect(await call('required', { id: 'a', ...args })).toEqual({ id: 'a', tz: 'Europe/Stockholm' })
    expect(await call('optional', args)).toEqual({ tz: 'Europe/Stockholm' })
  })

  test("keeps a given zone, without asking for the account's", async () => {
    const { call, getTimezone } = setup()
    expect(await call('required', { id: 'a', tz: 'Asia/Tokyo' })).toEqual({ id: 'a', tz: 'Asia/Tokyo' })
    expect(await call('optional', { tz: 'Asia/Tokyo' })).toEqual({ tz: 'Asia/Tokyo' })
    expect(getTimezone).not.toHaveBeenCalled()
  })

  test.each(['required', 'optional'])('%s: a zone that does not exist is refused, and why', async (name) => {
    await expect(setup().call(name, { id: 'a', tz: 'Mars/Olympus' })).rejects.toThrow(
      'tz must be a valid IANA timezone',
    )
  })

  test('leaves update_user_settings and a tool without tz alone', async () => {
    const { before, call, getTimezone, tools } = setup()
    expect(await call('update_user_settings', {})).toEqual({})
    expect(await call('update_user_settings', { tz: null })).toEqual({ tz: null })
    expect(tools.without!.handler).toBe(before.handler)
    expect(tools.without!.inputSchema).toBe(before.inputSchema)
    expect(getTimezone).not.toHaveBeenCalled()
  })

  test('asks once for several calls', async () => {
    const { call, getTimezone } = setup()
    await Promise.all([call('required', { id: 'a' }), call('optional', {})])
    expect(getTimezone).toHaveBeenCalledTimes(1)
  })
})
