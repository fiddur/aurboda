import { beforeEach, describe, expect, test, vi } from 'vitest'

import type { McpServer } from './helpers.ts'

const queries = vi.hoisted(() => ({
  computeActivityDetailMetrics: vi.fn(),
  getActivityFullDetail: vi.fn(),
  getActivityNeighbors: vi.fn(),
  getRecentActivities: vi.fn(),
  queryActivities: vi.fn(),
  queryActivityItemHistory: vi.fn(),
  queryTags: vi.fn(),
}))
const { activityShowsTrack, getActivityById, listRunningActivities } = vi.hoisted(() => ({
  activityShowsTrack: vi.fn(),
  getActivityById: vi.fn(),
  listRunningActivities: vi.fn(),
}))

vi.mock('../db/index.ts', async (importOriginal) => ({
  ...(await importOriginal<object>()),
  getActivityById,
  getAllActivityTypeNames: vi.fn(async () => ['running', 'sleep']),
}))
vi.mock('../services/queries/index.ts', async (importOriginal) => ({
  ...(await importOriginal<object>()),
  ...queries,
}))
vi.mock('../services/activity-features.ts', async (importOriginal) => ({
  ...(await importOriginal<object>()),
  firstActivityFeatures: vi.fn(async () => null),
}))
vi.mock('../services/activity-people.ts', async (importOriginal) => ({
  ...(await importOriginal<object>()),
  activityPeopleOf: vi.fn(async () => []),
}))
vi.mock('../services/notes.ts', async (importOriginal) => ({
  ...(await importOriginal<object>()),
  listJournalEntryRefs: vi.fn(async () => []),
}))
vi.mock('../services/segments.ts', async (importOriginal) => ({
  ...(await importOriginal<object>()),
  activitySegmentEfforts: vi.fn(async () => []),
}))
vi.mock('../services/tracks.ts', async (importOriginal) => ({
  ...(await importOriginal<object>()),
  activityShowsTrack,
}))
vi.mock('../services/activity-timers.ts', async (importOriginal) => ({
  ...(await importOriginal<object>()),
  listRunningActivities,
}))

const { registerActivityQueryTools } = await import('./activity-query-tools.ts')

type ToolHandler = (
  params: Record<string, unknown>,
) => Promise<{ content: { text: string }[]; isError?: boolean }>

const ID = '6f1c3b2a-4d5e-4f60-8a7b-9c0d1e2f3a4b'
const TZ = 'Europe/Stockholm'
const RANGE = { end: '2026-01-11T00:00:00Z', start: '2026-01-10T00:00:00Z' }

const call = async (name: string, params: Record<string, unknown> = {}) => {
  const tools = new Map<string, ToolHandler>()
  const server = {
    tool: (tool: string, _description: string, _shape: unknown, handler: ToolHandler) =>
      tools.set(tool, handler),
  } as unknown as McpServer
  registerActivityQueryTools(server, 'alice')
  const { content, isError } = await tools.get(name)!({ tz: TZ, ...params })
  return isError ? { error: content[0]!.text } : JSON.parse(content[0]!.text)
}

beforeEach(() => vi.clearAllMocks())

describe('query_activities', () => {
  test('queries every type with the filters, or the tags without any', async () => {
    queries.queryActivities.mockResolvedValue([{ id: ID }])
    queries.queryTags.mockResolvedValue([{ start_time: '2026-01-10T08:00:00Z', tag: 'coffee' }])

    expect(await call('query_activities', { ...RANGE, category: 'long', tags_only: false })).toEqual({
      data: [{ id: ID }],
      success: true,
      tz: TZ,
    })
    expect(queries.queryActivities.mock.calls[0]).toEqual(
      expect.arrayContaining([['running', 'sleep'], new Date(RANGE.start), new Date(RANGE.end), 'long']),
    )
    expect(queries.queryTags).not.toHaveBeenCalled()

    expect(await call('query_activities', { ...RANGE, tags_only: true })).toEqual({
      data: [{ start_time: '2026-01-10T09:00:00+01:00', tag: 'coffee' }],
      success: true,
      tz: TZ,
    })
    expect(queries.queryTags).toHaveBeenCalledWith(
      'alice',
      new Date(RANGE.start),
      new Date(RANGE.end),
      undefined,
    )
  })

  test('refuses a filter with tags_only', async () => {
    expect(await call('query_activities', { ...RANGE, tags_only: true, types: ['running'] })).toEqual({
      error: 'tags_only does not take types.',
    })
    expect(queries.queryTags).not.toHaveBeenCalled()
  })
})

describe('get_recent_activities', () => {
  test("lists five of today's by default", async () => {
    queries.getRecentActivities.mockResolvedValue({ activities: [], tz: TZ })
    expect(await call('get_recent_activities')).toEqual({
      data: { activities: [], tz: TZ },
      success: true,
      tz: TZ,
    })
    expect(queries.getRecentActivities).toHaveBeenCalledWith(
      'alice',
      { limit: 5, window: 'today' },
      { tz: TZ },
    )
  })

  test('window running lists the timers under activities, and takes no filter', async () => {
    listRunningActivities.mockResolvedValue([{ id: ID, start_time: '2026-12-06T09:00:00.000Z' }])
    expect(await call('get_recent_activities', { window: 'running' })).toEqual({
      activities: [{ id: ID, start_time: '2026-12-06T10:00:00+01:00' }],
      tz: TZ,
    })
    expect(await call('get_recent_activities', { limit: 5, window: 'running' })).toEqual({
      error: 'window "running" does not take limit.',
    })
    expect(listRunningActivities).toHaveBeenCalledTimes(1)
    expect(queries.getRecentActivities).not.toHaveBeenCalled()
  })
})

describe('get_activity', () => {
  test('gives the detail view when none is asked for', async () => {
    getActivityById.mockResolvedValue(null)
    expect(await call('get_activity', { id: `merged:${ID}`, metrics: 'all' })).toEqual({
      error: 'Activity not found',
    })
    expect(getActivityById).toHaveBeenCalledWith('alice', ID, true)
  })

  test.each([
    [{}, { includeGps: true, metrics: undefined }],
    [
      { include_gps: false, metrics: 'heart_rate, power' },
      { includeGps: false, metrics: ['heart_rate', 'power'] },
    ],
  ])('the detail view reads the series that %j asks for', async (params, options) => {
    const window = { data: { avg_hr: 140 }, end_time: new Date(RANGE.end), start_time: new Date(RANGE.start) }
    getActivityById.mockResolvedValue({ ...window, activity_type: 'running', id: ID, source: 'garmin' })
    queries.computeActivityDetailMetrics.mockResolvedValue({ max_hr: 171 })
    queries.getActivityFullDetail.mockResolvedValue({ metrics: {} })
    activityShowsTrack.mockResolvedValue(true)

    expect(await call('get_activity', { id: ID, ...params })).toMatchObject({
      data: { activity_type: 'running', data: window.data, has_track: true, id: ID, max_hr: 171 },
      success: true,
    })
    expect(queries.getActivityFullDetail).toHaveBeenCalledWith(
      'alice',
      expect.objectContaining({ ...window, id: ID }),
      options,
    )
  })

  test.each([
    [{ same_field: 'session_name' }, 'view "detail" does not take same_field.'],
    [{ include_gps: true, view: 'neighbors' }, 'view "neighbors" does not take include_gps.'],
    [{ view: 'item_history' }, 'view "item_history" needs field.'],
    [{ metrics: 'all', view: 'track' }, 'view "track" does not take metrics.'],
  ])('refuses %j before it reads anything', async (params, error) => {
    expect(await call('get_activity', { id: ID, ...params })).toEqual({ error })
    for (const read of [getActivityById, queries.getActivityNeighbors, queries.queryActivityItemHistory]) {
      expect(read).not.toHaveBeenCalled()
    }
  })
})
