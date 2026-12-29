import { beforeEach, describe, expect, test, vi } from 'vitest'

import type { McpServer } from './helpers.ts'

import { httpError } from '../http-error.ts'
import { getChartData } from '../services/chart-data.ts'
import { getChartFirstDay } from '../services/chart-first-day.ts'
import { registerChartTools } from './chart-tools.ts'

vi.mock('../services/chart-data.ts', () => ({ getChartData: vi.fn() }))
vi.mock('../services/chart-first-day.ts', () => ({ getChartFirstDay: vi.fn() }))
vi.mock('../services/settings.ts', () => ({ getUserTimezone: vi.fn(async () => 'Europe/Oslo') }))

type ToolHandler = (params: Record<string, unknown>) => Promise<{ content: Array<{ text: string }> }>

const buildTool = (name: string): ToolHandler => {
  const tools = new Map<string, ToolHandler>()
  const server = {
    tool: (toolName: string, _desc: string, _shape: unknown, handler: ToolHandler) => {
      tools.set(toolName, handler)
    },
  } as unknown as McpServer
  registerChartTools(server, 'tester')
  return tools.get(name)!
}

const call = async (params: Record<string, unknown>, tool = 'get_chart_first_day') =>
  JSON.parse((await buildTool(tool)(params)).content[0].text)

describe('MCP query_chart_data', () => {
  const params = { bucket_size: '1d', pattern: 'weight', source_type: 'metric' }

  test.each([
    ["the user's zone when tz is absent", {}, 'Europe/Oslo', '2026-12-29T00:00:00+01:00'],
    ['the zone asked for', { tz: 'UTC' }, 'UTC', '2026-12-28T23:00:00+00:00'],
  ])('lays the buckets and says when they start in %s', async (_name, given, tz, bucket_start) => {
    vi.mocked(getChartData).mockReset()
    vi.mocked(getChartData).mockResolvedValue({
      buckets: [{ bucket_start: '2026-12-28T23:00:00.000Z', value: 80 }],
    })
    expect(await call({ ...params, ...given }, 'query_chart_data')).toEqual({
      data: { buckets: [{ bucket_start, value: 80 }] },
      success: true,
      tz,
    })
    expect(vi.mocked(getChartData).mock.calls[0]).toEqual(['tester', expect.objectContaining({ tz })])
  })
})

describe('MCP get_chart_first_day', () => {
  beforeEach(() => {
    vi.mocked(getChartFirstDay).mockReset()
  })

  test("answers the source's first day, in the user's zone when tz is absent", async () => {
    vi.mocked(getChartFirstDay).mockResolvedValue('1995-04-02')
    expect(await call({ source_type: 'journal' })).toEqual({
      data: { first_day: '1995-04-02' },
      success: true,
    })
    expect(vi.mocked(getChartFirstDay).mock.calls[0]).toEqual([
      'tester',
      { source_type: 'journal', tz: 'Europe/Oslo' },
    ])
  })

  test('answers no first day for a source without data', async () => {
    vi.mocked(getChartFirstDay).mockResolvedValue(undefined)
    expect(await call({ pattern: 'weight', source_type: 'metric', tz: 'UTC' })).toEqual({
      data: {},
      success: true,
    })
  })

  test('answers a pattern the database refused as a tool error, as query_chart_data does', async () => {
    const refusal = httpError(400, 'Not a valid pattern')
    vi.mocked(getChartFirstDay).mockRejectedValue(refusal)
    vi.mocked(getChartData).mockRejectedValue(refusal)
    const params = { pattern: '(', source_type: 'tag', tz: 'UTC' }
    const expected = { error: 'Not a valid pattern', success: false }
    expect(await call(params)).toEqual(expected)
    expect(await call(params, 'query_chart_data')).toEqual(expected)
  })

  test('refuses journal filters on another source', async () => {
    const body = await call({ journal_q: 'x', pattern: 'weight', source_type: 'metric' })
    expect(body.success).toBe(false)
    expect(getChartFirstDay).not.toHaveBeenCalled()
  })
})
