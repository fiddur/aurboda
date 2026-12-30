import { activityImpactInputSchema } from '@aurboda/api-spec'
import { beforeEach, describe, expect, test, vi } from 'vitest'

import type { McpServer } from './helpers.ts'

import { impactData } from '../test/impact-fixture.ts'
import { registerCorrelationTools } from './correlation-tools.ts'

vi.mock('../services/correlations/activity-impact.ts', () => ({ getActivityImpact: vi.fn() }))
vi.mock('../services/correlations/discovery.ts', () => ({ getCorrelationSelectors: vi.fn() }))
vi.mock('../services/correlations/impact-metrics.ts', async (importOriginal) => ({
  ...(await importOriginal<object>()),
  getImpactMetrics: vi.fn(),
}))

const { getActivityImpact } = await import('../services/correlations/activity-impact.ts')
const { getCorrelationSelectors } = await import('../services/correlations/discovery.ts')
const { getImpactMetrics } = await import('../services/correlations/impact-metrics.ts')

type ToolHandler = (params: Record<string, unknown>) => Promise<{ content: Array<{ text: string }> }>

const impactTool = (): ToolHandler => {
  const tools = new Map<string, ToolHandler>()
  const server = {
    tool: (name: string, _desc: string, _shape: unknown, handler: ToolHandler) => {
      tools.set(name, handler)
    },
  } as unknown as McpServer
  registerCorrelationTools(server, 'tester')
  return tools.get('get_activity_impact')!
}

const toolNamed = (name: string): ToolHandler => {
  const tools = new Map<string, ToolHandler>()
  const server = {
    tool: (toolName: string, _desc: string, _shape: unknown, handler: ToolHandler) => {
      tools.set(toolName, handler)
    },
  } as unknown as McpServer
  registerCorrelationTools(server, 'tester')
  return tools.get(name)!
}

describe('get_activity_impact', () => {
  beforeEach(() => {
    vi.clearAllMocks()
    vi.mocked(getActivityImpact).mockResolvedValue(impactData())
  })

  test('start and end fix the analysed period', async () => {
    await impactTool()({
      activity: 'yoga',
      activity_type: 'activity_type',
      end: '2026-03-01T00:00:00Z',
      start: '2026-01-01T00:00:00Z',
    })
    expect(getActivityImpact).toHaveBeenCalledWith(
      'tester',
      'yoga',
      'activity_type',
      30,
      90,
      undefined,
      new Date('2026-03-01T00:00:00Z'),
      new Date('2026-01-01T00:00:00Z'),
      undefined,
      [],
      {},
      { excludeFlagged: true },
    )
  })

  test('control passes through', async () => {
    await impactTool()({ activity: 'yoga', activity_type: 'activity_type', control: 'same_time' })
    expect(vi.mocked(getActivityImpact).mock.calls[0][10]).toMatchObject({ control: 'same_time' })
  })

  test('breakdown, buckets, filters and dimensions pass through with the tool timezone', async () => {
    await impactTool()({
      activity: 'yoga',
      activity_type: 'activity_type',
      breakdown: 'sleep',
      duration_buckets: [20, 45],
      filters: [{ dimension: 'time_of_day', keys: ['6-12'] }],
      include_dimensions: true,
      time_buckets: [6, 12, 22],
      tz: 'Europe/Stockholm',
    })
    expect(vi.mocked(getActivityImpact).mock.calls[0][10]).toEqual({
      breakdown: 'sleep',
      durationBuckets: [20, 45],
      filters: [{ dimension: 'time_of_day', keys: ['6-12'] }],
      includeDimensions: true,
      timeBuckets: [6, 12, 22],
      tz: 'Europe/Stockholm',
    })
  })

  test('the type and year dimensions are valid tool input; an unknown one is not', async () => {
    const base = { activity: 'running', activity_type: 'activity_type' }
    expect(
      activityImpactInputSchema.safeParse({
        ...base,
        breakdown: 'year',
        filters: [{ dimension: 'type', keys: ['trail_running'] }],
      }).success,
    ).toBe(true)
    expect(activityImpactInputSchema.safeParse({ ...base, breakdown: 'weather' }).success).toBe(false)

    await impactTool()({ ...base, breakdown: 'type', filters: [{ dimension: 'year', keys: ['2024'] }] })
    expect(vi.mocked(getActivityImpact).mock.calls[0][10]).toMatchObject({
      breakdown: 'type',
      filters: [{ dimension: 'year', keys: ['2024'] }],
    })
  })

  test('bad bucket limits are an error', async () => {
    const duration = await impactTool()({
      activity: 'yoga',
      activity_type: 'activity_type',
      duration_buckets: [30, 15],
    })
    expect(duration.content[0].text).toMatch(/strictly ascending/)
    const time = await impactTool()({ activity: 'yoga', activity_type: 'activity_type', time_buckets: [25] })
    expect(time.content[0].text).toMatch(/0 to 23/)
    expect(getActivityImpact).not.toHaveBeenCalled()
  })

  test('field_groups pass through, normalised', async () => {
    await impactTool()({
      activity: 'yoga',
      activity_type: 'activity_type',
      breakdown: 'field:session_name',
      field_groups: [' flow', 'Yin', 'flów'],
    })
    expect(vi.mocked(getActivityImpact).mock.calls[0][10]).toMatchObject({
      breakdown: 'field:session_name',
      fieldGroups: ['flow', 'Yin'],
    })
  })

  test('field_groups without a field breakdown is an error', async () => {
    const result = await impactTool()({
      activity: 'yoga',
      activity_type: 'activity_type',
      breakdown: 'duration',
      field_groups: ['flow'],
    })
    expect(result.content[0].text).toMatch(/needs a breakdown by a data field/)
    expect(getActivityImpact).not.toHaveBeenCalled()
  })

  test('a duration breakdown of meal_sensitivity is an error', async () => {
    const result = await impactTool()({
      activity: 'flag-1',
      activity_type: 'meal_sensitivity',
      breakdown: 'duration',
    })
    expect(result.content[0].text).toMatch(/meal is a point in time/)
    expect(getActivityImpact).not.toHaveBeenCalled()
  })

  test('one bound alone or a reversed period is an error', async () => {
    const onlyEnd = await impactTool()({
      activity: 'yoga',
      activity_type: 'activity_type',
      end: '2026-03-01T00:00:00Z',
    })
    expect(onlyEnd.content[0].text).toBe('Give both start and end, or neither.')
    const reversed = await impactTool()({
      activity: 'yoga',
      activity_type: 'activity_type',
      end: '2026-01-01T00:00:00Z',
      start: '2026-03-01T00:00:00Z',
    })
    expect(reversed.content[0].text).toBe('start must be before end.')
    expect(getActivityImpact).not.toHaveBeenCalled()
  })
})

describe('extra metrics', () => {
  beforeEach(() => {
    vi.clearAllMocks()
    vi.mocked(getActivityImpact).mockResolvedValue(impactData())
  })

  test('get_activity_impact passes metrics through', async () => {
    await impactTool()({ activity: 'yoga', activity_type: 'activity_type', metrics: ['body_battery'] })
    expect(vi.mocked(getActivityImpact).mock.calls[0][9]).toEqual(['body_battery'])
  })

  test('a cumulative metric is an error', async () => {
    const res = await impactTool()({ activity: 'yoga', activity_type: 'activity_type', metrics: ['steps'] })
    expect(res.content[0].text).toMatch(/steps is a running total/)
    const hrv = await toolNamed('get_hrv_activities_correlation')({ metrics: ['steps'] })
    expect(hrv.content[0].text).toMatch(/steps is a running total/)
    expect(getActivityImpact).not.toHaveBeenCalled()
  })
})

describe('list_correlation_selectors', () => {
  const list = async (params: Record<string, unknown>) =>
    (await toolNamed('list_correlation_selectors')({ tz: 'UTC', ...params })).content[0].text

  beforeEach(() => {
    vi.clearAllMocks()
    vi.mocked(getCorrelationSelectors).mockResolvedValue({ metrics: [] } as never)
    vi.mocked(getImpactMetrics).mockResolvedValue([])
  })

  test('lists the selectors by default, or the metrics of an impact analysis over 30 days', async () => {
    expect(JSON.parse(await list({}))).toEqual({ data: { metrics: [] }, success: true, tz: 'UTC' })
    expect(getCorrelationSelectors).toHaveBeenCalledWith('tester')
    expect(getImpactMetrics).not.toHaveBeenCalled()

    await list({ kind: 'impact_metrics' })
    expect(getImpactMetrics).toHaveBeenLastCalledWith('tester', 30)
    await list({ kind: 'impact_metrics', period_days: 90 })
    expect(getImpactMetrics).toHaveBeenLastCalledWith('tester', 90)
  })

  test('refuses a period for the selectors', async () => {
    expect(await list({ period_days: 90 })).toBe('kind "selectors" does not take period_days.')
    expect(getCorrelationSelectors).not.toHaveBeenCalled()
  })
})
