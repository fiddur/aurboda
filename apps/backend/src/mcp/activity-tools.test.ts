import { beforeEach, describe, expect, test, vi } from 'vitest'

import type { McpServer } from './helpers.ts'

import * as timers from '../services/activity-timers.ts'
import * as mutations from '../services/mutations.ts'
import { registerActivityTools } from './activity-tools.ts'

vi.mock('../services/activity-timers.ts', () => ({
  listRunningActivities: vi.fn(),
  startActivity: vi.fn(),
  stopActivity: vi.fn(),
}))

vi.mock('../services/mutations.ts', () => ({
  addActivity: vi.fn(),
  deleteActivity: vi.fn(),
  mergeActivities: vi.fn(),
  restoreActivity: vi.fn(),
  updateActivity: vi.fn(),
}))

vi.mock('../services/track-backfill.ts', () => ({
  backfillUserTracks: vi.fn(),
  defaultTrackBackfillDeps: {},
}))

type ToolHandler = (
  params: Record<string, unknown>,
) => Promise<{ content: Array<{ text: string }>; isError?: boolean }>

const ID = '6f1c3b2a-4d5e-4f60-8a7b-9c0d1e2f3a4b'

const setup = () => {
  const tools = new Map<string, ToolHandler>()
  const server = {
    tool: (name: string, _description: string, _shape: unknown, handler: ToolHandler) =>
      tools.set(name, handler),
  } as unknown as McpServer
  registerActivityTools(server, 'alice')
  const call = async (name: string, params: Record<string, unknown> = {}) => {
    const result = await tools.get(name)!(params)
    const text = result.content[0]!.text
    return result.isError ? { error: text } : JSON.parse(text)
  }
  return { call, tools }
}

beforeEach(() => vi.clearAllMocks())

describe('activity timer tools', () => {
  test('registers start_activity, stop_activity and list_running_activities', () => {
    const names = [...setup().tools.keys()]
    expect(names).toEqual(
      expect.arrayContaining(['start_activity', 'stop_activity', 'list_running_activities']),
    )
  })

  test('start_activity starts the timer with the given id and start', async () => {
    vi.mocked(timers.startActivity).mockResolvedValue({
      activity_type: 'meditation',
      id: ID,
      start_time: '2026-12-06T09:00:00.000Z',
      success: true,
    })

    const result = await setup().call('start_activity', {
      activity_type: 'meditation',
      id: ID,
      start_time: '2026-12-06T09:00:00Z',
      tz: 'UTC',
    })

    expect(result).toMatchObject({ id: ID, success: true, tz: 'UTC' })
    expect(timers.startActivity).toHaveBeenCalledWith(
      'alice',
      {
        activity_type: 'meditation',
        data: undefined,
        id: ID,
        notes: undefined,
        people: undefined,
        start_time: new Date('2026-12-06T09:00:00Z'),
        title: undefined,
      },
      undefined,
    )
  })

  test('start_activity answers a refusal as a tool error', async () => {
    vi.mocked(timers.startActivity).mockResolvedValue({
      error: 'An activity with this id was deleted',
      error_code: 'activity_deleted',
      success: false,
    })

    expect(await setup().call('start_activity', { activity_type: 'meditation', id: ID, tz: 'UTC' })).toEqual({
      error: 'An activity with this id was deleted',
    })
  })

  test('stop_activity stops the activity and answers it', async () => {
    vi.mocked(timers.stopActivity).mockResolvedValue({
      activity: {
        activity_type: 'meditation',
        end_time: '2026-12-06T09:20:00.000Z',
        id: ID,
        start_time: '2026-12-06T09:00:00.000Z',
      },
      success: true,
    })

    const result = await setup().call('stop_activity', {
      data: { mood: 4 },
      end_time: '2026-12-06T09:20:00Z',
      id: ID,
      tz: 'UTC',
    })

    expect(result).toMatchObject({ id: ID, tz: 'UTC' })
    expect(timers.stopActivity).toHaveBeenCalledWith(
      'alice',
      ID,
      { data: { mood: 4 }, end_time: new Date('2026-12-06T09:20:00Z') },
      undefined,
    )
  })

  test('stop_activity answers a refusal as a tool error', async () => {
    vi.mocked(timers.stopActivity).mockResolvedValue({
      error: 'The activity is a point in time, not a running timer',
      error_code: 'not_running',
      status: 409,
      success: false,
    })

    expect(await setup().call('stop_activity', { id: ID, tz: 'UTC' })).toEqual({
      error: 'The activity is a point in time, not a running timer',
    })
  })

  test('list_running_activities lists them under activities', async () => {
    vi.mocked(timers.listRunningActivities).mockResolvedValue([
      {
        activity_type: 'meditation',
        data: { in_progress: true },
        id: ID,
        start_time: '2026-12-06T09:00:00.000Z',
      },
    ])

    const result = await setup().call('list_running_activities', { tz: 'UTC' })

    expect(result.activities).toHaveLength(1)
    expect(result.activities[0]).toMatchObject({ activity_type: 'meditation', id: ID })
  })

  test('add_activity passes a client-chosen id through', async () => {
    vi.mocked(mutations.addActivity).mockResolvedValue({ id: ID, success: true })

    await setup().call('add_activity', {
      activity_type: 'meditation',
      id: ID,
      start_time: '2026-12-06T09:00:00Z',
      tz: 'UTC',
    })

    expect(vi.mocked(mutations.addActivity).mock.calls[0]?.[1]).toMatchObject({ id: ID })
  })
})
