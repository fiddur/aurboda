import { beforeEach, describe, expect, test, vi } from 'vitest'

import type { Activity } from '../db/types.ts'
import type * as MutationsModule from './mutations.ts'

import * as db from '../db/index.ts'
import { listRunningActivities, startActivity, stopActivity, stopOverdueTimers } from './activity-timers.ts'
import { addActivity, updateActivity } from './mutations.ts'

vi.mock('../db/index.ts', () => ({
  getActivityById: vi.fn(),
  getActivityTypeDefinition: vi.fn(),
  getRunningActivities: vi.fn(),
}))

vi.mock('./mutations.ts', async (importOriginal) => ({
  ...(await importOriginal<typeof MutationsModule>()),
  addActivity: vi.fn(),
  updateActivity: vi.fn(),
}))

const ID = '6f1c3b2a-4d5e-4f60-8a7b-9c0d1e2f3a4b'
const NOW = new Date('2026-12-06T10:00:00Z')
const START = new Date('2026-12-06T09:00:00Z')

const TIMER_ID = '0b9f3c1e-2a4d-4e5f-8a6b-7c8d9e0f1a2b'

const meditation = {
  color: '#8b5cf6',
  display_category: 'meditation' as const,
  display_name: 'Meditation',
  is_builtin: false,
  name: 'meditation',
  show_on_timeline: true,
  timers: [
    {
      at_length: 'stop' as const,
      bells: [{ every_s: 120, sound: { sound: 'gong' as const, strikes: 1 } }],
      count_in_s: 10,
      count_in_ticks: true,
      end_sound: { sound: 'bell' as const, strikes: 3 },
      id: TIMER_ID,
      length_s: 720,
      start_sound: { sound: 'gong' as const, strikes: 1 },
      vibrate: false,
    },
  ],
}

const row = (overrides: Partial<Activity> = {}): Activity => ({
  activity_type: 'meditation',
  data: { in_progress: true },
  id: ID,
  source: 'aurboda',
  start_time: START,
  ...overrides,
})

beforeEach(() => {
  vi.clearAllMocks()
  vi.mocked(updateActivity).mockImplementation(async (_user, id, input) => ({
    activity_type: 'meditation',
    end_time: input.end_time?.toISOString(),
    id,
    start_time: START.toISOString(),
    success: true,
  }))
})

describe('startActivity', () => {
  test('adds the activity running, from now when no start is given', async () => {
    vi.mocked(addActivity).mockResolvedValue({ id: ID, success: true })

    await startActivity('alice', { activity_type: 'meditation', data: { mood: 3 }, id: ID }, undefined, NOW)

    expect(addActivity).toHaveBeenCalledWith(
      'alice',
      { activity_type: 'meditation', data: { in_progress: true, mood: 3 }, id: ID, start_time: NOW },
      undefined,
    )
  })

  test('keeps a given start, and sets in_progress over one the caller passed', async () => {
    vi.mocked(addActivity).mockResolvedValue({ id: ID, success: true })

    await startActivity(
      'alice',
      { activity_type: 'meditation', data: { in_progress: false }, start_time: START },
      undefined,
      NOW,
    )

    expect(vi.mocked(addActivity).mock.calls[0]?.[1]).toMatchObject({
      data: { in_progress: true },
      start_time: START,
    })
  })

  test('answers the refusal addActivity gives', async () => {
    vi.mocked(addActivity).mockResolvedValue({
      error: 'An activity with this id was deleted',
      error_code: 'activity_deleted',
      success: false,
    })

    expect(await startActivity('alice', { activity_type: 'meditation', id: ID })).toMatchObject({
      error_code: 'activity_deleted',
      success: false,
    })
  })
})

describe('startActivity with a timer', () => {
  test("writes the timer's facts into the data", async () => {
    vi.mocked(db.getActivityTypeDefinition).mockResolvedValue(meditation)
    vi.mocked(addActivity).mockResolvedValue({ id: ID, success: true })

    await startActivity('alice', { activity_type: 'meditation', id: ID, timer_id: TIMER_ID }, undefined, NOW)

    expect(addActivity).toHaveBeenCalledWith(
      'alice',
      {
        activity_type: 'meditation',
        data: { in_progress: true, planned_length_s: 720, stops_at_length: true, timer_id: TIMER_ID },
        id: ID,
        start_time: NOW,
      },
      undefined,
    )
    expect(db.getActivityTypeDefinition).toHaveBeenCalledWith('alice', 'meditation')
  })

  test('refuses a timer the type does not have, adding nothing', async () => {
    vi.mocked(db.getActivityTypeDefinition).mockResolvedValue({ ...meditation, timers: [] })

    const result = await startActivity('alice', { activity_type: 'meditation', timer_id: TIMER_ID })

    expect(result).toMatchObject({ success: false })
    expect(result.error).toContain(TIMER_ID)
    expect(addActivity).not.toHaveBeenCalled()
  })

  test('refuses a timer on an unknown type', async () => {
    vi.mocked(db.getActivityTypeDefinition).mockResolvedValue(null)

    expect(await startActivity('alice', { activity_type: 'nope', timer_id: TIMER_ID })).toMatchObject({
      success: false,
    })
    expect(addActivity).not.toHaveBeenCalled()
  })

  test('looks up no type without a timer', async () => {
    vi.mocked(addActivity).mockResolvedValue({ id: ID, success: true })

    await startActivity('alice', { activity_type: 'meditation' }, undefined, NOW)

    expect(db.getActivityTypeDefinition).not.toHaveBeenCalled()
  })
})

describe('stopActivity', () => {
  test('ends a running activity now and clears in_progress', async () => {
    vi.mocked(db.getActivityById).mockResolvedValue(row())

    const result = await stopActivity('alice', ID, { data: { mood: 4 } }, undefined, NOW)

    expect(updateActivity).toHaveBeenCalledWith(
      'alice',
      ID,
      { data: { in_progress: false, mood: 4 }, end_time: NOW },
      undefined,
    )
    expect(result).toEqual({
      activity: {
        activity_type: 'meditation',
        end_time: NOW.toISOString(),
        id: ID,
        start_time: START.toISOString(),
        title: undefined,
      },
      success: true,
    })
  })

  test('takes a given end', async () => {
    vi.mocked(db.getActivityById).mockResolvedValue(row())
    const end = new Date('2026-12-06T09:30:00Z')

    await stopActivity('alice', ID, { end_time: end }, undefined, NOW)

    expect(vi.mocked(updateActivity).mock.calls[0]?.[2].end_time).toEqual(end)
  })

  test('never ends before the start', async () => {
    vi.mocked(db.getActivityById).mockResolvedValue(row())

    await stopActivity('alice', ID, { end_time: new Date('2026-12-06T08:00:00Z') }, undefined, NOW)

    expect(vi.mocked(updateActivity).mock.calls[0]?.[2].end_time).toEqual(START)
  })

  test('answers an activity already stopped unchanged', async () => {
    const end = new Date('2026-12-06T09:20:00Z')
    vi.mocked(db.getActivityById).mockResolvedValue(row({ data: { in_progress: false }, end_time: end }))

    const result = await stopActivity('alice', ID, {}, undefined, NOW)

    expect(updateActivity).not.toHaveBeenCalled()
    expect(result).toMatchObject({ activity: { end_time: end.toISOString(), id: ID }, success: true })
  })

  test('refuses a point in time with 409 not_running', async () => {
    vi.mocked(db.getActivityById).mockResolvedValue(row({ data: {} }))

    expect(await stopActivity('alice', ID, {}, undefined, NOW)).toMatchObject({
      error_code: 'not_running',
      status: 409,
      success: false,
    })
    expect(updateActivity).not.toHaveBeenCalled()
  })

  test('answers 404 for a missing or deleted activity', async () => {
    vi.mocked(db.getActivityById).mockResolvedValue(null)

    expect(await stopActivity('alice', ID, {}, undefined, NOW)).toEqual({
      error: 'Activity not found',
      status: 404,
      success: false,
    })
    expect(db.getActivityById).toHaveBeenCalledWith('alice', ID)
  })

  test('answers 400 when the update is refused', async () => {
    vi.mocked(db.getActivityById).mockResolvedValue(row())
    vi.mocked(updateActivity).mockResolvedValue({ error: 'Data validation failed: x', success: false })

    expect(await stopActivity('alice', ID, { data: { mood: 'x' } }, undefined, NOW)).toEqual({
      error: 'Data validation failed: x',
      status: 400,
      success: false,
    })
  })
})

describe('stopOverdueTimers', () => {
  const timerData = { in_progress: true, planned_length_s: 720, stops_at_length: true, timer_id: TIMER_ID }

  test('stops a timer past its length at start + length, and leaves the rest running', async () => {
    const OTHER = '7a2b3c4d-5e6f-4a7b-8c9d-0e1f2a3b4c5d'
    const PLAIN = '1a2b3c4d-5e6f-4a7b-8c9d-0e1f2a3b4c5d'
    const rows = [
      row({ data: timerData }),
      row({ data: { ...timerData, stops_at_length: false }, id: OTHER }),
      row({ id: PLAIN }),
    ]
    vi.mocked(db.getRunningActivities).mockResolvedValue(rows)
    vi.mocked(db.getActivityById).mockImplementation(
      async (_user, id) => rows.find((r) => r.id === id) ?? null,
    )

    expect(await stopOverdueTimers('alice', undefined, NOW)).toEqual([ID])
    expect(updateActivity).toHaveBeenCalledTimes(1)
    expect(updateActivity).toHaveBeenCalledWith(
      'alice',
      ID,
      { data: { in_progress: false }, end_time: new Date(START.getTime() + 720_000) },
      undefined,
    )
  })

  test('leaves a timer still within its length', async () => {
    vi.mocked(db.getRunningActivities).mockResolvedValue([
      row({ data: timerData, start_time: new Date(NOW.getTime() - 60_000) }),
    ])

    expect(await stopOverdueTimers('alice', undefined, NOW)).toEqual([])
    expect(updateActivity).not.toHaveBeenCalled()
  })
})

describe('listRunningActivities', () => {
  test('serializes the running rows', async () => {
    vi.mocked(db.getRunningActivities).mockResolvedValue([row({ title: 'Sit' })])

    expect(await listRunningActivities('alice')).toEqual([
      {
        activity_type: 'meditation',
        data: { in_progress: true },
        end_time: undefined,
        id: ID,
        source: 'aurboda',
        start_time: START.toISOString(),
        title: 'Sit',
      },
    ])
  })
})
