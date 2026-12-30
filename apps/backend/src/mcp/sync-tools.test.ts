import { beforeEach, describe, expect, test, vi } from 'vitest'

import type { McpServer } from './helpers.ts'

vi.mock('../services/sync-states.ts', async (importOriginal) => ({
  ...(await importOriginal<typeof SyncStates>()),
  getVisibleSyncStates: vi.fn(async () => []),
}))

vi.mock('../db/index.ts', async (importOriginal) => ({
  ...(await importOriginal<typeof Db>()),
  getOutboundSyncHistory: vi.fn(),
  getPendingOutboundSync: vi.fn(),
  getWahooHistory: vi.fn(async () => ({ complete: false, next_page: 4 })),
}))

vi.mock('../services/garmin-resync-detail.ts', async (importOriginal) => ({
  ...(await importOriginal<typeof GarminResync>()),
  resyncGarminActivityDetail: vi.fn(),
}))

vi.mock('../integrations/garmin/sync.ts', () => ({
  garminDetailResync: vi.fn(() => 'resync-fn'),
  hasGarminConnection: vi.fn(),
  syncAllGarminData: vi.fn(),
}))

import type * as Db from '../db/index.ts'
import type * as GarminResync from '../services/garmin-resync-detail.ts'
import type * as SyncStates from '../services/sync-states.ts'

import { getOutboundSyncHistory, getPendingOutboundSync } from '../db/index.ts'
import { garminDetailResync } from '../integrations/garmin/sync.ts'
import { resyncGarminActivityDetail } from '../services/garmin-resync-detail.ts'
import { registerSyncTools } from './sync-tools.ts'

type ToolHandler = (params: Record<string, unknown>) => Promise<{ content: Array<{ text: string }> }>

const buildFakeServer = (): { server: McpServer; tools: Map<string, ToolHandler> } => {
  const tools = new Map<string, ToolHandler>()
  const server = {
    tool: (name: string, _desc: string, _shape: unknown, handler: ToolHandler) => {
      tools.set(name, handler)
    },
  } as unknown as McpServer
  return { server, tools }
}

describe('MCP reprocess_garmin_pushes tool', () => {
  const register = (reprocess?: (user: string, since?: Date) => Promise<number>) => {
    const { server, tools } = buildFakeServer()
    registerSyncTools(server, 'alice', { reprocessGarminPushes: reprocess })
    return tools.get('reprocess_garmin_pushes')!
  }

  test('queues the pushes since the given time and answers the count', async () => {
    const reprocess = vi.fn(async () => 12)
    const result = await register(reprocess)({ since: '2026-11-10T00:00:00Z' })
    expect(reprocess).toHaveBeenCalledWith('alice', new Date('2026-11-10T00:00:00Z'))
    expect(JSON.parse(result.content[0]!.text)).toEqual({ queued: 12, success: true })
  })

  test('leaves the default start to the service', async () => {
    const reprocess = vi.fn(async () => 0)
    await register(reprocess)({})
    expect(reprocess).toHaveBeenCalledWith('alice', undefined)
  })

  test('says so when push processing is not wired', async () => {
    const result = await register()({})
    expect(result.content[0]!.text).toContain('not available')
  })
})

describe('MCP resync_garmin_activity_detail tool', () => {
  beforeEach(() => vi.clearAllMocks())

  const register = (garmin?: object) => {
    const { server, tools } = buildFakeServer()
    registerSyncTools(server, 'alice', { garmin: garmin as never })
    return tools.get('resync_garmin_activity_detail')!
  }

  test('re-syncs through the shared service and answers the points', async () => {
    vi.mocked(resyncGarminActivityDetail).mockResolvedValue({ points: 42, status: 'synced' })
    const garmin = {}

    const result = await register(garmin)({ id: 'merged:a1' })

    expect(garminDetailResync).toHaveBeenCalledWith(garmin, expect.any(Object))
    expect(resyncGarminActivityDetail).toHaveBeenCalledWith('alice', 'a1', 'resync-fn')
    expect(JSON.parse(result.content[0]!.text)).toEqual({ points: 42, success: true })
  })

  test('answers why it could not, as the REST route does', async () => {
    vi.mocked(resyncGarminActivityDetail).mockResolvedValue({ status: 'no_file' })

    const result = (await register({})({ id: 'a1' })) as {
      content: Array<{ text: string }>
      isError?: boolean
    }

    expect(result.isError).toBe(true)
    expect(result.content[0]!.text).toBe('Garmin has no activity file for this activity.')
  })

  test('passes no re-sync without a Garmin client', async () => {
    vi.mocked(resyncGarminActivityDetail).mockResolvedValue({ status: 'not_configured' })

    await register()({ id: 'a1' })

    expect(resyncGarminActivityDetail).toHaveBeenCalledWith('alice', 'a1', undefined)
  })
})

describe('MCP get_sync_status tool', () => {
  const statusOf = async (provider: string) => {
    const { server, tools } = buildFakeServer()
    registerSyncTools(server, 'alice')
    const response = await tools.get('get_sync_status')!({ provider })
    return JSON.parse(response.content[0].text)
  }

  test('tells how far the Wahoo history has been listed', async () => {
    expect(await statusOf('wahoo')).toEqual({
      states: { wahoo: [] },
      success: true,
      wahoo_history: { history_complete: false, history_next_page: 4 },
    })
  })

  test('leaves the Wahoo history out for another provider', async () => {
    expect(await statusOf('oura')).toEqual({ states: { oura: [] }, success: true })
  })
})

describe('MCP get_outbound_sync tool', () => {
  beforeEach(() => vi.clearAllMocks())

  const entry = {
    created_at: new Date('2026-11-10T10:00:00Z'),
    entity_id: 'a1',
    entity_type: 'activity',
    fail_count: 0,
    hc_record_type: 'ExerciseSessionRecord',
    id: 'q1',
    operation: 'insert' as const,
    payload: {},
    status: 'pending' as const,
  }

  const outbound = async (params: Record<string, unknown>) => {
    const { server, tools } = buildFakeServer()
    registerSyncTools(server, 'alice')
    const response = await tools.get('get_outbound_sync')!({ tz: 'UTC', ...params })
    return JSON.parse(response.content[0]!.text)
  }

  test.each([{}, { view: 'pending' }])('answers what is pending, with the total, for %j', async (params) => {
    vi.mocked(getPendingOutboundSync).mockResolvedValue({ entries: [entry], total_pending: 7 })
    expect(await outbound({ ...params, limit: 1 })).toMatchObject({
      count: 1,
      data: [{ id: 'q1' }],
      success: true,
      total_pending: 7,
    })
    expect(getPendingOutboundSync).toHaveBeenCalledWith('alice', 1)
    expect(getOutboundSyncHistory).not.toHaveBeenCalled()
  })

  test('answers the history, each view with a default limit of its own', async () => {
    const failed = { ...entry, fail_count: 2, fail_reason: 'denied', status: 'failed' as const }
    vi.mocked(getOutboundSyncHistory).mockResolvedValue([failed])
    const answer = await outbound({ view: 'history' })
    expect(answer).toMatchObject({
      count: 1,
      data: [{ fail_reason: 'denied', status: 'failed' }],
      success: true,
    })
    expect(answer).not.toHaveProperty('total_pending')
    expect(getOutboundSyncHistory).toHaveBeenCalledWith('alice', undefined)
    expect(getPendingOutboundSync).not.toHaveBeenCalled()
  })
})
