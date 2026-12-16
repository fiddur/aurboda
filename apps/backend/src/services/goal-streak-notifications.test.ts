import type { GoalHistoryDay, GoalProgress, GoalStreakEntry, GoalStreakReminders } from '@aurboda/api-spec'

import { describe, expect, test, vi } from 'vitest'

import type { GoalRangeStateRecord, NotificationRecord } from '../db/types.ts'
import type { RaiseNotificationInput } from './notifications.ts'

import {
  type GoalStreakNotificationDeps,
  raiseGoalOutOfRangeNotifications,
  raiseGoalStreakNotifications,
} from './goal-streak-notifications.ts'

const zoneId = 'a0000003-0000-4000-8000-000000000003'
const stepsId = 'a0000001-0000-4000-8000-000000000001'

const zoneGoal: GoalProgress = {
  current: 4500,
  goal_type: 'metric',
  id: zoneId,
  losing_tomorrow: 540,
  metric: 'hr_zone_2_sec',
  min: 6480,
  unit: 'sec',
  window: '1w',
}

const stepsGoal: GoalProgress = {
  current: 80000,
  goal_type: 'metric',
  id: stepsId,
  losing_tomorrow: 9000,
  metric: 'steps',
  min: 70000,
  unit: 'count',
  window: '1w',
}

const openZone: GoalStreakEntry = {
  completed_days: 10,
  id: zoneId,
  streak: { days: 11, needed_today: 1980, state: 'open' },
}

const lockedSteps: GoalStreakEntry = {
  completed_days: 2,
  id: stepsId,
  streak: { days: 3, needed_tomorrow: 0, state: 'locked' },
}

const history = (statuses: string): GoalHistoryDay[] =>
  [...statuses].map((c, i) => ({
    date: `2026-03-${String(i + 1).padStart(2, '0')}`,
    partial: false,
    status: c === 'm' ? 'met' : 'below',
    value: 0,
  }))

const row = (dedupe_key: string, data: Record<string, unknown>): NotificationRecord =>
  ({
    actions: [],
    body: null,
    created_at: new Date('2026-05-04T05:00:00Z'),
    data,
    dedupe_key,
    id: dedupe_key,
    in_app: true,
    link: null,
    push: true,
    read_at: null,
    title: 't',
    type: 'goal_streak',
  }) as NotificationRecord

interface Fake {
  deps: GoalStreakNotificationDeps
  raised: RaiseNotificationInput[]
  revised: string[]
  calls: string[]
  rangeStore: Map<string, GoalRangeStateRecord>
  setNow: (iso: string) => void
  setProgress: (progress: GoalProgress[]) => void
  setStreaks: (streaks: GoalStreakEntry[]) => void
}

const fake = (
  overrides: {
    times?: GoalStreakReminders
    enabled?: boolean
    progress?: GoalProgress[]
    streaks?: GoalStreakEntry[]
    unread?: NotificationRecord[]
    history?: Record<string, GoalHistoryDay[]>
    historyError?: Error
    streaksError?: Error
    rangeEnabled?: boolean
    rangeStates?: GoalRangeStateRecord[]
    rangeStore?: Map<string, GoalRangeStateRecord>
    rangeUnread?: NotificationRecord[]
  } = {},
): Fake => {
  let now = new Date('2026-05-04T07:05:00Z')
  let streaks = overrides.streaks ?? [openZone, lockedSteps]
  const raised: RaiseNotificationInput[] = []
  const revised: string[] = []
  const calls: string[] = []
  let progress = overrides.progress ?? [zoneGoal, stepsGoal]
  const rangeStore =
    overrides.rangeStore ?? new Map((overrides.rangeStates ?? []).map((state) => [state.goal_id, state]))
  const deps: GoalStreakNotificationDeps = {
    bestStreaks: new Map(),
    getHistoryDays: async (_user, id) => {
      calls.push(`history:${id}`)
      if (overrides.historyError) throw overrides.historyError
      return overrides.history?.[id] ?? []
    },
    getProgress: async () => {
      calls.push('progress')
      return progress
    },
    getStreaks: async () => {
      calls.push('streaks')
      if (overrides.streaksError) throw overrides.streaksError
      return { progress, streaks }
    },
    getRangeStates: async () => {
      calls.push('range-states')
      return [...rangeStore.values()]
    },
    getTimes: async () => overrides.times ?? { last_call: '18:00', morning: '07:00' },
    getTimezone: async () => 'UTC',
    handledSlots: new Map(),
    isEnabled: async () => overrides.enabled ?? true,
    isRangeEnabled: async () => overrides.rangeEnabled ?? true,
    listUnread: async () => overrides.unread ?? [],
    listUnreadRange: async () => [
      ...(overrides.rangeUnread ?? []),
      ...raised
        .filter((input) => input.type === 'goal_out_of_range' && !revised.includes(input.dedupe_key ?? ''))
        .map((input) => row(input.dedupe_key ?? '', input.data ?? {})),
    ],
    now: () => now,
    progressCache: new Map(),
    raise: async (_user, input) => {
      raised.push(input)
      return null
    },
    rangeCheckedAt: new Map(),
    revise: async (_user, key, patch) => {
      if (patch.mark_read) revised.push(key)
      const stored = raised.find((input) => input.dedupe_key === key)
      return stored === undefined ? null : row(key, stored.data ?? {})
    },
    saveRangeStates: async (_user, save, drop) => {
      calls.push('save-range')
      for (const state of save) rangeStore.set(state.goal_id, state)
      for (const id of drop) rangeStore.delete(id)
    },
  }
  return {
    calls,
    deps,
    raised,
    rangeStore,
    revised,
    setNow: (iso) => (now = new Date(iso)),
    setProgress: (next) => (progress = next),
    setStreaks: (next) => (streaks = next),
  }
}

const historyCalls = (f: Fake): string[] => f.calls.filter((c) => c.startsWith('history'))

describe('raiseGoalStreakNotifications', () => {
  test('the morning raises one nudge with its key, data and link', async () => {
    const f = fake()
    await raiseGoalStreakNotifications(f.deps, 'alice')
    expect(f.raised).toEqual([
      {
        body: 'On target 10 days in a row.',
        data: {
          day: '2026-05-04',
          goals: [{ completed_days: 10, id: zoneId }],
          kind: 'nudge',
          slot: 'morning',
        },
        dedupe_key: 'goal_streak:2026-05-04:morning',
        link: `/goals?history=${zoneId}`,
        title: 'Zone 2: 33 more minutes today for an 11-day streak',
        type: 'goal_streak',
      },
    ])
    expect(f.revised).toEqual([])
  })

  test('several nudged goals link to the goals page', async () => {
    const openSteps: GoalStreakEntry = { completed_days: 4, id: stepsId, streak: { days: 5, state: 'open' } }
    const f = fake({
      progress: [zoneGoal, { ...stepsGoal, current: 60000 }],
      streaks: [openZone, openSteps],
    })
    await raiseGoalStreakNotifications(f.deps, 'alice')
    expect(f.raised.at(-1)).toMatchObject({ link: '/goals', title: '2 streaks to keep today' })
  })

  test('the morning body carries the best when the history has one', async () => {
    const f = fake({ history: { [zoneId]: history('mmmmmmmmmmmmmmmb' + 'm'.repeat(10)) } })
    await raiseGoalStreakNotifications(f.deps, 'alice')
    expect(f.raised.at(-1)?.body).toBe('On target 10 days in a row. Best: 15.')
  })

  test('a second tick in the same window does nothing', async () => {
    const f = fake()
    await raiseGoalStreakNotifications(f.deps, 'alice')
    f.calls.length = 0
    f.setNow('2026-05-04T07:10:00Z')
    await raiseGoalStreakNotifications(f.deps, 'alice')
    expect(f.calls).not.toContain('streaks')
    expect(f.raised).toHaveLength(1)
  })

  test('outside every window nothing is computed', async () => {
    const f = fake()
    f.setNow('2026-05-04T12:00:00Z')
    await raiseGoalStreakNotifications(f.deps, 'alice')
    expect(f.calls).toEqual([])
    expect(f.raised).toEqual([])
  })

  test('a type switched off computes nothing and the slot counts as handled', async () => {
    const f = fake({ enabled: false })
    await raiseGoalStreakNotifications(f.deps, 'alice')
    expect(f.calls).toEqual([])
    expect(f.raised).toEqual([])
    expect(f.deps.handledSlots.get('alice')).toBe('2026-05-04:morning')
  })

  test('the last call marks the morning one read and raises its own', async () => {
    const f = fake()
    await raiseGoalStreakNotifications(f.deps, 'alice')
    f.raised.length = 0
    f.calls.length = 0
    f.setNow('2026-05-04T18:05:00Z')
    await raiseGoalStreakNotifications(f.deps, 'alice')
    expect(f.revised).toEqual(['goal_streak:2026-05-04:morning'])
    expect(f.raised).toEqual([
      expect.objectContaining({
        body: 'On target 10 days in a row.',
        dedupe_key: 'goal_streak:2026-05-04:last_call',
        title: 'Zone 2: 33 more minutes before midnight for day 11',
      }),
    ])
    expect(historyCalls(f)).toEqual([])
  })

  test('the last call with nothing short only marks the morning one read', async () => {
    const f = fake({ streaks: [lockedSteps] })
    f.setNow('2026-05-04T18:05:00Z')
    await raiseGoalStreakNotifications(f.deps, 'alice')
    expect(f.revised).toEqual(['goal_streak:2026-05-04:morning'])
    expect(f.raised).toEqual([])
  })

  test('a failure leaves the slot unhandled, so the next tick retries', async () => {
    const f = fake({ streaksError: new Error('db gone') })
    await expect(raiseGoalStreakNotifications(f.deps, 'alice')).rejects.toThrow('db gone')
    expect(f.deps.handledSlots.has('alice')).toBe(false)
  })

  test('a milestone in the morning, keyed by goal and yesterday', async () => {
    const atFourteen: GoalStreakEntry = {
      completed_days: 14,
      id: stepsId,
      streak: { days: 15, state: 'locked' },
    }
    const f = fake({
      history: { [stepsId]: history('mmmmmmmmmmmmmmmbmmmmb' + 'm'.repeat(14)) },
      streaks: [atFourteen],
    })
    await raiseGoalStreakNotifications(f.deps, 'alice')
    expect(f.raised).toEqual([
      {
        body: 'One more day ties your best of 15.',
        data: { days: 14, goal_id: stepsId, kind: 'milestone' },
        dedupe_key: `goal_streak:milestone:${stepsId}:2026-05-03`,
        link: `/goals?history=${stepsId}`,
        title: 'Steps: 14 days on target in a row',
        type: 'goal_streak',
      },
    ])
  })

  test('a new best raises one notification with the new-best text', async () => {
    const atSixteen: GoalStreakEntry = {
      completed_days: 16,
      id: stepsId,
      streak: { days: 17, state: 'locked' },
    }
    const f = fake({
      history: { [stepsId]: history('m'.repeat(15) + 'b' + 'm'.repeat(16)) },
      streaks: [atSixteen],
    })
    await raiseGoalStreakNotifications(f.deps, 'alice')
    expect(f.raised).toEqual([
      expect.objectContaining({
        body: 'Your previous best was 15.',
        title: 'Steps: 16 days on target in a row, a new best',
      }),
    ])
  })

  test('a run of 14 that is also one past the best gives the new-best text once', async () => {
    const atFourteen: GoalStreakEntry = {
      completed_days: 14,
      id: stepsId,
      streak: { days: 15, state: 'locked' },
    }
    const f = fake({
      history: { [stepsId]: history('m'.repeat(13) + 'b' + 'm'.repeat(14)) },
      streaks: [atFourteen],
    })
    await raiseGoalStreakNotifications(f.deps, 'alice')
    expect(f.raised.map((r) => r.title)).toEqual(['Steps: 14 days on target in a row, a new best'])
  })

  test('no milestone in the last call after the morning plan', async () => {
    const atFourteen: GoalStreakEntry = {
      completed_days: 14,
      id: stepsId,
      streak: { days: 15, state: 'locked' },
    }
    const f = fake({ streaks: [atFourteen] })
    await raiseGoalStreakNotifications(f.deps, 'alice')
    expect(f.raised.map((r) => r.title)).toEqual(['Steps: 14 days on target in a row'])
    f.raised.length = 0
    f.calls.length = 0
    f.setNow('2026-05-04T18:05:00Z')
    await raiseGoalStreakNotifications(f.deps, 'alice')
    expect(f.raised).toEqual([])
    expect(historyCalls(f)).toEqual([])
  })

  test('a morning plan missed entirely: the milestone comes with the last call', async () => {
    const atFourteen: GoalStreakEntry = {
      completed_days: 14,
      id: stepsId,
      streak: { days: 15, state: 'locked' },
    }
    const f = fake({ streaks: [atFourteen] })
    f.deps.handledSlots.set('alice', '2026-05-03:last_call')
    f.setNow('2026-05-04T18:05:00Z')
    await raiseGoalStreakNotifications(f.deps, 'alice')
    expect(f.raised).toEqual([
      expect.objectContaining({
        dedupe_key: `goal_streak:milestone:${stepsId}:2026-05-03`,
        title: 'Steps: 14 days on target in a row',
      }),
    ])
  })

  test('a nudged goal at a milestone is one notification, the milestone told in the nudge', async () => {
    const atSeven: GoalStreakEntry = {
      completed_days: 7,
      id: zoneId,
      streak: { days: 8, needed_today: 660, state: 'open' },
    }
    const f = fake({
      history: { [zoneId]: history('m'.repeat(15) + 'b' + 'm'.repeat(7)) },
      streaks: [atSeven],
    })
    await raiseGoalStreakNotifications(f.deps, 'alice')
    expect(f.raised).toEqual([
      {
        body: '11 more minutes today for an 8-day streak. Best: 15.',
        data: {
          day: '2026-05-04',
          goals: [{ completed_days: 7, id: zoneId }],
          kind: 'nudge',
          slot: 'morning',
        },
        dedupe_key: 'goal_streak:2026-05-04:morning',
        link: `/goals?history=${zoneId}`,
        title: 'Zone 2: 7 days on target in a row',
        type: 'goal_streak',
      },
    ])
  })

  test('a nudged goal at a new best tells it in the nudge; another goal keeps its own milestone', async () => {
    const atSix: GoalStreakEntry = {
      completed_days: 6,
      id: zoneId,
      streak: { days: 7, needed_today: 660, state: 'open' },
    }
    const atFourteen: GoalStreakEntry = {
      completed_days: 14,
      id: stepsId,
      streak: { days: 15, state: 'locked' },
    }
    const f = fake({
      history: { [zoneId]: history('m'.repeat(5) + 'b' + 'm'.repeat(6)) },
      streaks: [atSix, atFourteen],
    })
    await raiseGoalStreakNotifications(f.deps, 'alice')
    expect(f.raised.map((r) => [r.title, r.body])).toEqual([
      ['Steps: 14 days on target in a row', undefined],
      [
        'Zone 2: 6 days on target in a row, a new best',
        '11 more minutes today for a 7-day streak. Your previous best was 5.',
      ],
    ])
  })

  test("a missed morning: the last call tells a nudged goal's milestone", async () => {
    const atSeven: GoalStreakEntry = {
      completed_days: 7,
      id: zoneId,
      streak: { days: 8, needed_today: 660, state: 'open' },
    }
    const f = fake({ streaks: [atSeven], times: { last_call: '18:00', morning: null } })
    f.setNow('2026-05-04T18:05:00Z')
    await raiseGoalStreakNotifications(f.deps, 'alice')
    expect(f.raised.map((r) => [r.dedupe_key, r.title, r.body])).toEqual([
      [
        'goal_streak:2026-05-04:last_call',
        'Zone 2: 7 days on target in a row',
        '11 more minutes before midnight for day 8.',
      ],
    ])
  })

  test('after a restart the last call finds the morning plan and tells no milestone again', async () => {
    const atSeven: GoalStreakEntry = {
      completed_days: 7,
      id: zoneId,
      streak: { days: 8, needed_today: 660, state: 'open' },
    }
    const f = fake({ streaks: [atSeven] })
    await raiseGoalStreakNotifications(f.deps, 'alice')
    f.deps.handledSlots.clear()
    f.setStreaks([{ ...atSeven, streak: { days: 8, needed_tomorrow: 0, state: 'locked' } }])
    f.setNow('2026-05-04T18:05:00Z')
    await raiseGoalStreakNotifications(f.deps, 'alice')
    expect(f.raised.map((r) => r.dedupe_key)).toEqual(['goal_streak:2026-05-04:morning'])
  })

  test('the milestone comes with the last call when the morning is off', async () => {
    const atFourteen: GoalStreakEntry = {
      completed_days: 14,
      id: stepsId,
      streak: { days: 15, state: 'locked' },
    }
    const f = fake({ streaks: [atFourteen], times: { last_call: '18:00', morning: null } })
    f.setNow('2026-05-04T18:05:00Z')
    await raiseGoalStreakNotifications(f.deps, 'alice')
    expect(f.raised.map((r) => r.title)).toEqual(['Steps: 14 days on target in a row'])
  })
})

describe('reading the history for the bests', () => {
  const locked = (completed_days: number): GoalStreakEntry => ({
    completed_days,
    id: stepsId,
    streak: { days: completed_days + 1, state: 'locked' },
  })

  test('a goal neither nudged nor at a milestone reads it once per run, then uses the best it found', async () => {
    const f = fake({
      history: { [stepsId]: history('mmmmmb' + 'm'.repeat(5)) },
      streaks: [locked(5)],
    })
    await raiseGoalStreakNotifications(f.deps, 'alice')
    expect(historyCalls(f)).toEqual([`history:${stepsId}`])
    expect(f.raised).toEqual([])

    f.calls.length = 0
    f.setStreaks([locked(6)])
    f.setNow('2026-05-05T07:05:00Z')
    await raiseGoalStreakNotifications(f.deps, 'alice')
    expect(historyCalls(f)).toEqual([])
    expect(f.raised).toEqual([
      expect.objectContaining({
        body: 'Your previous best was 5.',
        dedupe_key: `goal_streak:milestone:${stepsId}:2026-05-04`,
        title: 'Steps: 6 days on target in a row, a new best',
      }),
    ])
  })

  test('a new run reads it again', async () => {
    const f = fake({ history: { [stepsId]: history('mmmmmb' + 'm'.repeat(5)) }, streaks: [locked(5)] })
    await raiseGoalStreakNotifications(f.deps, 'alice')
    f.calls.length = 0
    f.setStreaks([locked(5)])
    f.setNow('2026-05-05T07:05:00Z')
    await raiseGoalStreakNotifications(f.deps, 'alice')
    expect(historyCalls(f)).toEqual([`history:${stepsId}`])
  })

  test('a milestone and a nudged goal read it even with a best remembered', async () => {
    const f = fake({ streaks: [openZone, locked(6)] })
    await raiseGoalStreakNotifications(f.deps, 'alice')
    expect(historyCalls(f)).toEqual([`history:${zoneId}`, `history:${stepsId}`])

    f.calls.length = 0
    const openZoneNextDay: GoalStreakEntry = {
      completed_days: 11,
      id: zoneId,
      streak: { days: 12, needed_today: 1980, state: 'open' },
    }
    f.setStreaks([openZoneNextDay, locked(7)])
    f.setNow('2026-05-05T07:05:00Z')
    await raiseGoalStreakNotifications(f.deps, 'alice')
    expect(historyCalls(f)).toEqual([`history:${zoneId}`, `history:${stepsId}`])
  })

  test('the last call with the morning off reads none for the nudged goal of a short run', async () => {
    const openSteps: GoalStreakEntry = { completed_days: 3, id: stepsId, streak: { days: 4, state: 'open' } }
    const f = fake({
      progress: [zoneGoal, { ...stepsGoal, current: 60000 }],
      streaks: [openSteps],
      times: { last_call: '18:00', morning: null },
    })
    f.setNow('2026-05-04T18:05:00Z')
    await raiseGoalStreakNotifications(f.deps, 'alice')
    expect(historyCalls(f)).toEqual([])
    expect(f.raised.map((r) => r.dedupe_key)).toEqual(['goal_streak:2026-05-04:last_call'])
  })

  test('a failed history leaves that goal without a best; the nudge and the milestone still go out', async () => {
    const warn = vi.spyOn(console, 'warn').mockImplementation(() => {})
    const f = fake({ historyError: new Error('history gone'), streaks: [openZone, locked(14)] })
    await raiseGoalStreakNotifications(f.deps, 'alice')
    expect(f.raised.map((r) => [r.title, r.body])).toEqual([
      ['Steps: 14 days on target in a row', undefined],
      ['Zone 2: 33 more minutes today for an 11-day streak', 'On target 10 days in a row.'],
    ])
    expect(f.deps.handledSlots.get('alice')).toBe('2026-05-04:morning')
    expect(warn).toHaveBeenCalledTimes(2)
    warn.mockRestore()
  })
})

describe('settling the nudges', () => {
  const todayNudge = row('goal_streak:2026-05-04:morning', {
    day: '2026-05-04',
    goals: [{ completed_days: 10, id: zoneId }],
    kind: 'nudge',
    slot: 'morning',
  })

  test('marks today’s nudge read once none of its goals is open', async () => {
    const f = fake({ progress: [{ ...zoneGoal, current: 7000 }, stepsGoal], unread: [todayNudge] })
    f.setNow('2026-05-04T12:00:00Z')
    await raiseGoalStreakNotifications(f.deps, 'alice')
    expect(f.revised).toEqual(['goal_streak:2026-05-04:morning'])
  })

  test('leaves it while a goal is still open', async () => {
    const f = fake({ unread: [todayNudge] })
    f.setNow('2026-05-04T12:00:00Z')
    await raiseGoalStreakNotifications(f.deps, 'alice')
    expect(f.calls).toEqual(['progress'])
    expect(f.revised).toEqual([])
  })

  test('marks it read when the goal no longer exists', async () => {
    const f = fake({ progress: [stepsGoal], unread: [todayNudge] })
    f.setNow('2026-05-04T12:00:00Z')
    await raiseGoalStreakNotifications(f.deps, 'alice')
    expect(f.revised).toEqual(['goal_streak:2026-05-04:morning'])
  })

  test('computes progress at most once in 15 minutes', async () => {
    const f = fake({ unread: [todayNudge] })
    f.setNow('2026-05-04T12:00:00Z')
    await raiseGoalStreakNotifications(f.deps, 'alice')
    f.setNow('2026-05-04T12:10:00Z')
    await raiseGoalStreakNotifications(f.deps, 'alice')
    f.setNow('2026-05-04T12:15:00Z')
    await raiseGoalStreakNotifications(f.deps, 'alice')
    expect(f.calls).toEqual(['progress', 'progress'])
  })

  test('an earlier day’s nudge is marked read without computing progress', async () => {
    const old = row('goal_streak:2026-05-03:last_call', {
      day: '2026-05-03',
      goals: [{ completed_days: 9, id: zoneId }],
      kind: 'nudge',
      slot: 'last_call',
    })
    const f = fake({ unread: [old] })
    f.setNow('2026-05-04T12:00:00Z')
    await raiseGoalStreakNotifications(f.deps, 'alice')
    expect(f.revised).toEqual(['goal_streak:2026-05-03:last_call'])
    expect(f.calls).toEqual([])
  })

  test('a milestone row is left alone and no unread nudge computes nothing', async () => {
    const milestone = row(`goal_streak:milestone:${zoneId}:2026-05-03`, {
      days: 14,
      goal_id: zoneId,
      kind: 'milestone',
    })
    const f = fake({ unread: [milestone] })
    f.setNow('2026-05-04T12:00:00Z')
    await raiseGoalStreakNotifications(f.deps, 'alice')
    expect(f.revised).toEqual([])
    expect(f.calls).toEqual([])
  })
})

describe('goal out of range', () => {
  const zone5Id = 'a0000002-0000-4000-8000-000000000002'
  const zone5 = (current: number, max: number | null = 600): GoalProgress => ({
    current,
    goal_type: 'metric',
    id: zone5Id,
    losing_tomorrow: 0,
    max: max ?? undefined,
    metric: 'hr_zone_5_sec',
    min: 300,
    unit: 'sec',
    window: '7d',
  })
  const inRange = { goal_id: zone5Id, max: 600, over: false }
  const overKey = (day: string) => `goal_out_of_range:${zone5Id}:${day}`
  const progressCalls = (f: Fake) => f.calls.filter((c) => c === 'progress')

  test('a goal already over when first seen raises nothing and is stored as over', async () => {
    const f = fake({ progress: [zoneGoal, zone5(720)] })
    await raiseGoalOutOfRangeNotifications(f.deps, 'alice')
    expect(f.raised).toEqual([])
    expect([...f.rangeStore.values()]).toEqual([{ goal_id: zone5Id, max: 600, over: true }])
  })

  test('from in range to over raises once, keyed by the window’s first day', async () => {
    const f = fake({ progress: [zoneGoal, zone5(720)], rangeStates: [inRange] })
    await raiseGoalOutOfRangeNotifications(f.deps, 'alice')
    expect(f.raised).toEqual([
      {
        data: { goal_id: zone5Id, kind: 'over', max: 600, value: 720, window_start: '2026-04-28' },
        dedupe_key: overKey('2026-04-28'),
        link: `/goals?history=${zone5Id}`,
        title: 'Zone 5: 12 min, over your 10 min',
        type: 'goal_out_of_range',
      },
    ])
    expect(f.rangeStore.get(zone5Id)).toEqual({ goal_id: zone5Id, max: 600, over: true })
  })

  test('staying over raises nothing more, and progress is read at most once in 15 minutes', async () => {
    const f = fake({ progress: [zone5(720)], rangeStates: [inRange] })
    await raiseGoalOutOfRangeNotifications(f.deps, 'alice')
    f.calls.length = 0
    f.setNow('2026-05-04T07:10:00Z')
    await raiseGoalOutOfRangeNotifications(f.deps, 'alice')
    expect(f.calls).toEqual([])
    f.setNow('2026-05-04T07:20:00Z')
    await raiseGoalOutOfRangeNotifications(f.deps, 'alice')
    expect(f.calls).toEqual(['progress', 'range-states'])
    expect(f.raised).toHaveLength(1)
  })

  test('back in range marks it read; over again in a later window raises again', async () => {
    const f = fake({ progress: [zone5(720)], rangeStates: [inRange] })
    await raiseGoalOutOfRangeNotifications(f.deps, 'alice')
    f.setProgress([zone5(500)])
    f.setNow('2026-05-04T07:20:00Z')
    await raiseGoalOutOfRangeNotifications(f.deps, 'alice')
    expect(f.revised).toEqual([overKey('2026-04-28')])
    expect(f.rangeStore.get(zone5Id)?.over).toBe(false)

    f.setProgress([zone5(720)])
    f.setNow('2026-05-06T07:05:00Z')
    await raiseGoalOutOfRangeNotifications(f.deps, 'alice')
    expect(f.raised.map((r) => r.dedupe_key)).toEqual([overKey('2026-04-28'), overKey('2026-04-30')])
  })

  test.each([
    ['removed', [zoneGoal]],
    ['without its max', [zone5(720, null)]],
  ])('a goal %s gets its notification marked read and its state dropped', async (_name, next) => {
    const f = fake({ progress: [zone5(720)], rangeStates: [inRange] })
    await raiseGoalOutOfRangeNotifications(f.deps, 'alice')
    f.setProgress(next)
    f.setNow('2026-05-04T07:20:00Z')
    await raiseGoalOutOfRangeNotifications(f.deps, 'alice')
    expect(f.revised).toEqual([overKey('2026-04-28')])
    expect(f.rangeStore.has(zone5Id)).toBe(false)
  })

  test('with the type off nothing is read, stored or raised', async () => {
    const f = fake({ progress: [zone5(720)], rangeEnabled: false, rangeStates: [inRange] })
    await raiseGoalOutOfRangeNotifications(f.deps, 'alice')
    expect(f.calls).toEqual([])
    expect(f.raised).toEqual([])
    expect(f.rangeStore.get(zone5Id)).toEqual(inRange)
    expect(f.deps.rangeCheckedAt.has('alice')).toBe(false)
  })

  test('a restart keeps the stored state, so the transition still raises', async () => {
    const before = fake({ progress: [zone5(500)] })
    await raiseGoalOutOfRangeNotifications(before.deps, 'alice')
    expect(before.raised).toEqual([])
    const after = fake({ progress: [zone5(720)], rangeStore: before.rangeStore })
    after.setNow('2026-05-04T07:10:00Z')
    await raiseGoalOutOfRangeNotifications(after.deps, 'alice')
    expect(after.raised.map((r) => r.dedupe_key)).toEqual([overKey('2026-04-28')])
  })

  test('settling a nudge and the range check share one progress read', async () => {
    const todayNudge = row('goal_streak:2026-05-04:morning', {
      day: '2026-05-04',
      goals: [{ completed_days: 10, id: zoneId }],
      kind: 'nudge',
      slot: 'morning',
    })
    const f = fake({ progress: [zoneGoal, zone5(720)], rangeStates: [inRange], unread: [todayNudge] })
    f.setNow('2026-05-04T12:00:00Z')
    await raiseGoalStreakNotifications(f.deps, 'alice')
    await raiseGoalOutOfRangeNotifications(f.deps, 'alice')
    expect(progressCalls(f)).toEqual(['progress'])
    expect(f.raised.map((r) => r.type)).toEqual(['goal_out_of_range'])
  })

  test('the slot’s progress seeds the read', async () => {
    const f = fake({ progress: [zoneGoal, stepsGoal, zone5(720)], rangeStates: [inRange] })
    await raiseGoalStreakNotifications(f.deps, 'alice')
    await raiseGoalOutOfRangeNotifications(f.deps, 'alice')
    expect(progressCalls(f)).toEqual([])
    expect(f.raised.map((r) => r.type)).toEqual(['goal_streak', 'goal_out_of_range'])
  })

  test('a failed raise saves nothing, and the next tick raises with the same key', async () => {
    const f = fake({ progress: [zone5(720)], rangeStates: [inRange] })
    const raise = f.deps.raise
    f.deps.raise = async () => {
      throw new Error('push gone')
    }
    await expect(raiseGoalOutOfRangeNotifications(f.deps, 'alice')).rejects.toThrow('push gone')
    expect(f.calls).not.toContain('save-range')
    expect(f.deps.rangeCheckedAt.has('alice')).toBe(false)
    expect(f.rangeStore.get(zone5Id)).toEqual(inRange)

    f.deps.raise = raise
    await raiseGoalOutOfRangeNotifications(f.deps, 'alice')
    expect(f.raised.map((r) => r.dedupe_key)).toEqual([overKey('2026-04-28')])
    expect(f.rangeStore.get(zone5Id)?.over).toBe(true)
  })

  test('the window is the one of when the progress was read', async () => {
    const f = fake({ rangeStates: [inRange] })
    f.deps.progressCache.set('alice', { at: Date.parse('2026-05-04T23:55:00Z'), progress: [zone5(720)] })
    f.setNow('2026-05-05T00:05:00Z')
    await raiseGoalOutOfRangeNotifications(f.deps, 'alice')
    expect(f.calls).not.toContain('progress')
    expect(f.raised.map((r) => r.dedupe_key)).toEqual([overKey('2026-04-28')])
  })
})
