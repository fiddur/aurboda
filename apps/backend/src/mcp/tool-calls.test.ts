import { describe, expect, test } from 'vitest'

import { currentToolCall, mapToolCalls, trimToolCallArguments } from './tool-calls.ts'

const message = (name: string, args: unknown, id = 1) => ({
  id,
  jsonrpc: '2.0',
  method: 'tools/call',
  params: { arguments: args, name },
})

const current = (body: unknown) => mapToolCalls(body, currentToolCall)

describe('currentToolCall over a body', () => {
  test.each(['add_food_item', 'update_food_item'])('moves the nutrients of %s into nutrients', (tool) => {
    expect(current(message(tool, { calories: 120, name: 'Oats', vitamin_c: 1 }))).toEqual(
      message(tool, { name: 'Oats', nutrients: { calories: 120, vitamin_c: 1 } }),
    )
  })

  test('keeps what nutrients has already', () => {
    expect(
      current(message('add_food_item', { calories: 1, fat: 2, name: 'Oats', nutrients: { calories: 120 } })),
    ).toEqual(message('add_food_item', { name: 'Oats', nutrients: { calories: 120, fat: 2 } }))
  })

  test('changes only the calls of a batch that need it', () => {
    const list = { id: 1, jsonrpc: '2.0', method: 'tools/list' }
    const other = message('add_metric', { calories: 5 }, 2)
    const result = current([list, other, message('add_food_item', { fat: 2, name: 'Oats' }, 3)]) as unknown[]
    expect(result).toEqual([
      list,
      other,
      message('add_food_item', { name: 'Oats', nutrients: { fat: 2 } }, 3),
    ])
    expect(result[1]).toBe(other)
  })

  test('gives a call by an old name the tool that took over, and its arguments', () => {
    expect(
      current([
        message('sync_strava', { full_resync: true, start_date: '2026-01-01' }),
        message('sync_wahoo', undefined, 2),
        message('list_nextcloud_folders', [1], 3),
      ]),
    ).toEqual([
      message('sync_source', { full_resync: true, provider: 'strava' }),
      message('sync_source', { provider: 'wahoo' }, 2),
      message('list_nextcloud', [1], 3),
    ])
  })

  test('has describe_tools describe the tool that took over, once', () => {
    expect(
      current(message('describe_tools', { names: ['sync_oura', 'get_trend', 'sync_garmin', 'sync_source'] })),
    ).toEqual(message('describe_tools', { names: ['sync_source', 'get_trend'] }))
  })

  test.each([
    ['describe_tools without an old name', message('describe_tools', { names: ['get_trend', 5] })],
    ['describe_tools with names that are no list', message('describe_tools', { names: 'sync_oura' })],
    ['a name every object has', message('constructor', {})],
    ['a call with nutrients only', message('add_food_item', { name: 'Oats', nutrients: { fat: 2 } })],
    [
      'nutrients that are not an object, for the schema to refuse',
      message('add_food_item', { fat: 2, nutrients: 5 }),
    ],
    ['another tool', message('add_metric', { calories: 5 })],
    ['another method', { ...message('add_food_item', { fat: 2 }), method: 'prompts/get' }],
    ['arguments that are not an object', message('add_food_item', [1])],
    ['a call without params', { id: 1, jsonrpc: '2.0', method: 'tools/call' }],
    ['a string', 'tools/call'],
    ['null', null],
    ['no body', undefined],
  ])('returns %s as it was', (_name, body) => {
    expect(current(body)).toBe(body)
  })
})

describe('trimToolCallArguments', () => {
  test('trims the arguments of a single tools/call', () => {
    expect(
      trimToolCallArguments({
        id: 1,
        jsonrpc: '2.0',
        method: 'tools/call',
        params: { arguments: { activity_type: 'yoga ', title: ' Flow ' }, name: 'add_activity' },
      }),
    ).toEqual({
      id: 1,
      jsonrpc: '2.0',
      method: 'tools/call',
      params: { arguments: { activity_type: 'yoga', title: 'Flow' }, name: 'add_activity' },
    })
  })

  test('trims every tools/call in a batch and leaves other messages alone', () => {
    const initialize = {
      id: 1,
      jsonrpc: '2.0',
      method: 'initialize',
      params: { clientInfo: { name: ' c ' } },
    }
    expect(
      trimToolCallArguments([
        initialize,
        {
          id: 2,
          jsonrpc: '2.0',
          method: 'tools/call',
          params: { arguments: { q: ' oat ' }, name: 'search' },
        },
      ]),
    ).toEqual([
      initialize,
      { id: 2, jsonrpc: '2.0', method: 'tools/call', params: { arguments: { q: 'oat' }, name: 'search' } },
    ])
  })

  test('keeps untrimmed keys as sent', () => {
    expect(
      trimToolCallArguments({
        id: 1,
        jsonrpc: '2.0',
        method: 'tools/call',
        params: {
          arguments: { content: ' # Title\n', name: ' Rule ', rule_regex: ' ^x ' },
          name: 'update_article',
        },
      }),
    ).toEqual({
      id: 1,
      jsonrpc: '2.0',
      method: 'tools/call',
      params: {
        arguments: { content: ' # Title\n', name: 'Rule', rule_regex: ' ^x ' },
        name: 'update_article',
      },
    })
  })

  test('leaves a tools/call without arguments and a non-object body untouched', () => {
    const noArgs = { id: 1, jsonrpc: '2.0', method: 'tools/call', params: { name: 'get_latest_sleep' } }
    expect(trimToolCallArguments(noArgs)).toBe(noArgs)
    expect(trimToolCallArguments(' x ')).toBe(' x ')
  })
})
