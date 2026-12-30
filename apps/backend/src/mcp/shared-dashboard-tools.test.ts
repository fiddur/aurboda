import {
  type DashboardConfig,
  defaultDashboardConfig,
  JOURNAL_AGGREGATION_ERROR,
  JOURNAL_BREAKDOWN_ERROR,
} from '@aurboda/api-spec'
import { beforeEach, describe, expect, test, vi } from 'vitest'

import type { McpServer } from './helpers.ts'

vi.mock('../db/index.ts', () => ({
  createSharedDashboard: vi.fn(),
  deleteSharedDashboard: vi.fn(),
  getSharedDashboardById: vi.fn(),
  listSharedDashboards: vi.fn(),
  updateSharedDashboard: vi.fn(),
  upsertUserSettings: vi.fn(),
}))
vi.mock('../services/settings.ts', () => ({ getSettings: vi.fn(), getUserTimezone: vi.fn() }))
vi.mock('../services/shared-dashboard-data.ts', () => ({ resolveDashboardView: vi.fn() }))
vi.mock('../services/data-presence.ts', () => ({ queryDataPresence: vi.fn() }))

const {
  createSharedDashboard,
  getSharedDashboardById,
  listSharedDashboards,
  updateSharedDashboard,
  upsertUserSettings,
} = await import('../db/index.ts')
const { getSettings } = await import('../services/settings.ts')
const { registerSharedDashboardTools } = await import('./shared-dashboard-tools.ts')

type ToolResult = { content: Array<{ text: string }>; isError?: boolean }
type ToolHandler = (params: Record<string, unknown>) => Promise<ToolResult>

const setup = () => {
  const tools = new Map<string, ToolHandler>()
  const server = {
    tool: (name: string, _description: string, _shape: unknown, handler: ToolHandler) =>
      tools.set(name, handler),
  } as unknown as McpServer
  registerSharedDashboardTools(server, 'alice')
  return (name: string, params: Record<string, unknown>) => tools.get(name)!(params)
}

const journalTrend = (config: Record<string, unknown>): DashboardConfig =>
  ({
    sections: [
      {
        id: 's',
        title: 'Journal',
        type: 'charts',
        widgets: [{ config: { source_type: 'journal', ...config }, id: 'trend', type: 'trend_chart' }],
      },
    ],
    version: 1,
  }) as DashboardConfig

const ID = '00000000-0000-4000-8000-000000000001'

describe('a journal chart saved on a shared dashboard through MCP', () => {
  beforeEach(() => vi.clearAllMocks())

  test('create_shared_dashboard refuses a journal chart the chart tools refuse, without creating', async () => {
    const result = await setup()('create_shared_dashboard', {
      config: journalTrend({ aggregation: 'mean' }),
      name: 'Journal',
    })

    expect(result).toEqual({ content: [{ text: JOURNAL_AGGREGATION_ERROR, type: 'text' }], isError: true })
    expect(createSharedDashboard).not.toHaveBeenCalled()
  })

  test('update_shared_dashboard refuses a journal chart the chart tools refuse, without updating', async () => {
    vi.mocked(getSharedDashboardById).mockResolvedValue({ id: ID } as Awaited<
      ReturnType<typeof getSharedDashboardById>
    >)

    const result = await setup()('update_shared_dashboard', {
      config: journalTrend({ breakdown_fields: ['mood'] }),
      id: ID,
    })

    expect(result).toEqual({ content: [{ text: JOURNAL_BREAKDOWN_ERROR, type: 'text' }], isError: true })
    expect(updateSharedDashboard).not.toHaveBeenCalled()
  })
})

const text = (result: ToolResult) => JSON.parse(result.content[0].text)

const monthly: DashboardConfig = { period: { granularity: 'month' }, sections: [], version: 1 }

describe('the home dashboard layout through MCP', () => {
  beforeEach(() => vi.clearAllMocks())

  test('get_dashboard_layout answers the stored layout', async () => {
    vi.mocked(getSettings).mockResolvedValue({ dashboard: monthly } as Awaited<
      ReturnType<typeof getSettings>
    >)

    expect(text(await setup()('get_dashboard_layout', {}))).toEqual(monthly)
  })

  test('get_dashboard_layout answers the default layout when none is stored', async () => {
    vi.mocked(getSettings).mockResolvedValue({} as Awaited<ReturnType<typeof getSettings>>)

    expect(text(await setup()('get_dashboard_layout', {}))).toEqual(defaultDashboardConfig)
  })

  test('set_dashboard_layout stores the layout and answers it', async () => {
    const result = await setup()('set_dashboard_layout', monthly)

    expect(text(result)).toEqual(monthly)
    expect(upsertUserSettings).toHaveBeenCalledWith('alice', { dashboard: monthly })
  })

  test('set_dashboard_layout refuses a journal chart the chart tools refuse, without saving', async () => {
    const result = await setup()('set_dashboard_layout', journalTrend({ aggregation: 'mean' }))

    expect(result).toEqual({ content: [{ text: JOURNAL_AGGREGATION_ERROR, type: 'text' }], isError: true })
    expect(upsertUserSettings).not.toHaveBeenCalled()
  })

  test('reset_dashboard_layout forgets the stored layout and answers the default', async () => {
    const result = await setup()('reset_dashboard_layout', {})

    expect(text(result)).toEqual(defaultDashboardConfig)
    expect(upsertUserSettings).toHaveBeenCalledWith('alice', {}, ['dashboard'])
  })
})

describe('list_shared_dashboards', () => {
  beforeEach(() => vi.clearAllMocks())

  test('answers one shared dashboard by id, and all of them without', async () => {
    const record = {
      config: monthly,
      created_at: new Date('2026-10-01T00:00:00Z'),
      id: ID,
      is_private: false,
      is_public: false,
      name: 'October',
      period_fixed: null,
      period_from: null,
      period_lock: 'latest' as const,
      slug: 'oct',
      updated_at: new Date('2026-10-02T00:00:00Z'),
    }
    vi.mocked(getSharedDashboardById).mockResolvedValue(record)
    vi.mocked(listSharedDashboards).mockResolvedValue([record])

    const one = text(await setup()('list_shared_dashboards', { id: ID }))
    expect(one).toEqual({
      config: monthly,
      created_at: '2026-10-01T00:00:00.000Z',
      id: ID,
      name: 'October',
      period_fixed: null,
      period_from: null,
      period_lock: 'latest',
      slug: 'oct',
      updated_at: '2026-10-02T00:00:00.000Z',
      visibility: 'unlisted',
    })
    expect(getSharedDashboardById).toHaveBeenCalledWith('alice', ID)
    expect(listSharedDashboards).not.toHaveBeenCalled()
    expect(text(await setup()('list_shared_dashboards', {}))).toEqual([one])
    expect(listSharedDashboards).toHaveBeenCalledWith('alice')
  })

  test('is a tool error for a dashboard the user does not have', async () => {
    vi.mocked(getSharedDashboardById).mockResolvedValue(null)

    expect(await setup()('list_shared_dashboards', { id: ID })).toEqual({
      content: [{ text: 'Shared dashboard not found', type: 'text' }],
      isError: true,
    })
  })
})
