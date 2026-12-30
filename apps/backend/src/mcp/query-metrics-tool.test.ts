import { beforeEach, describe, expect, test, vi } from 'vitest'

import type { McpServer } from './helpers.ts'

const queries = vi.hoisted(() => ({ queryMetrics: vi.fn(), queryMetricsBucketed: vi.fn() }))
const CUSTOM = vi.hoisted(() => [{ name: 'ferritin' }])
const { getLatestMetric, listMetrics } = vi.hoisted(() => ({
  getLatestMetric: vi.fn(),
  listMetrics: vi.fn(),
}))

vi.mock('../services/queries/index.ts', async (importOriginal) => ({
  ...(await importOriginal<object>()),
  ...queries,
}))
vi.mock('../services/mutations.ts', async (importOriginal) => ({
  ...(await importOriginal<object>()),
  getCustomMetrics: vi.fn(async () => CUSTOM),
}))
vi.mock('../services/metric-list.ts', async (importOriginal) => ({
  ...(await importOriginal<object>()),
  listMetrics,
}))
vi.mock('../services/reports.ts', async (importOriginal) => ({
  ...(await importOriginal<object>()),
  getLatestMetric,
}))

const { registerMetricTools } = await import('./metric-tools.ts')
const { registerQueryTools } = await import('./query-tools.ts')

type ToolHandler = (
  params: Record<string, unknown>,
) => Promise<{ content: { text: string }[]; isError?: boolean }>

const TZ = 'Europe/Stockholm'
const RANGE = { end: '2026-01-11T00:00:00Z', start: '2026-01-10T00:00:00Z' }
const DATES = [new Date(RANGE.start), new Date(RANGE.end)] as const

const call = async (name: string, params: Record<string, unknown> = {}) => {
  const tools = new Map<string, ToolHandler>()
  const server = {
    tool: (tool: string, _description: string, _shape: unknown, handler: ToolHandler) =>
      tools.set(tool, handler),
  } as unknown as McpServer
  registerQueryTools(server, 'alice', async () => false)
  registerMetricTools(server, 'alice')
  const { content, isError } = await tools.get(name)!({ tz: TZ, ...params })
  return isError ? { error: content[0]!.text } : JSON.parse(content[0]!.text)
}

beforeEach(() => vi.clearAllMocks())

describe('query_metrics', () => {
  test('answers the samples of one metric without a bucket', async () => {
    queries.queryMetrics.mockResolvedValue({ data: [], success: true })
    expect(await call('query_metrics', { ...RANGE, metric: 'steps' })).toEqual({
      data: [],
      success: true,
      tz: TZ,
    })
    expect(queries.queryMetrics).toHaveBeenCalledWith('alice', 'steps', ...DATES, CUSTOM)
    expect(queries.queryMetricsBucketed).not.toHaveBeenCalled()
  })

  test.each([
    [{ metrics: ['steps', 'weight'] }, ['steps', 'weight']],
    [{ metric: 'steps' }, ['steps']],
    [{}, undefined],
  ])('with a bucket and %j aggregates %j', async (asked, metrics) => {
    queries.queryMetricsBucketed.mockResolvedValue({ buckets: [], success: true })
    await call('query_metrics', {
      ...RANGE,
      ...asked,
      bucket: '1h',
      exclude: ['spo2'],
      exclude_flagged: true,
    })
    expect(queries.queryMetricsBucketed).toHaveBeenCalledWith('alice', metrics, ...DATES, '1h', {
      customMetrics: CUSTOM,
      exclude: ['spo2'],
      excludeFlagged: true,
      tz: TZ,
    })
    expect(queries.queryMetrics).not.toHaveBeenCalled()
  })

  test.each([
    [{}, 'A query without bucket needs metric.'],
    [{ exclude: ['x'], metrics: ['steps'] }, 'A query without bucket does not take exclude or metrics.'],
    [{ bucket: '1h', metric: 'steps', metrics: ['weight'] }, 'Give metric or metrics, not both.'],
  ])('refuses %j', async (params, error) => {
    expect(await call('query_metrics', { ...RANGE, ...params })).toEqual({ error })
    expect(queries.queryMetrics).not.toHaveBeenCalled()
    expect(queries.queryMetricsBucketed).not.toHaveBeenCalled()
  })
})

describe('list_metrics', () => {
  test('lists every metric, the custom definitions, or the latest value of one', async () => {
    listMetrics.mockResolvedValue({ metrics: [{ name: 'weight' }] })
    getLatestMetric.mockResolvedValue({ success: true, time: '2026-01-10T08:00:00Z', value: 80 })

    expect(await call('list_metrics')).toEqual({ metrics: [{ name: 'weight' }], tz: TZ })
    expect(await call('list_metrics', { custom_only: true })).toEqual({ data: CUSTOM, success: true })
    expect(await call('list_metrics', { metric: 'ferritin' })).toEqual({
      success: true,
      time: '2026-01-10T09:00:00+01:00',
      tz: TZ,
      value: 80,
    })
    expect(getLatestMetric).toHaveBeenCalledWith('alice', 'ferritin')
    expect(listMetrics).toHaveBeenCalledTimes(1)
  })

  test('refuses a metric with custom_only', async () => {
    expect(await call('list_metrics', { custom_only: true, metric: 'ferritin' })).toEqual({
      error: 'metric does not take custom_only.',
    })
    expect(getLatestMetric).not.toHaveBeenCalled()
  })
})
