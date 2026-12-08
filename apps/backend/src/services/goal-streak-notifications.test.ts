import type { GoalHistoryDay, GoalProgress, GoalStreakEntry, GoalStreakReminders } from '@aurboda/api-spec'

import { describe, expect, test, vi } from 'vitest'

import type { NotificationRecord } from '../db/types.ts'
import type { RaiseNotificationInput } from './notifications.ts'

import { type GoalStreakNotificationDeps, raiseGoalStreakNotifications } from './goal-streak-notifications.ts'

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
  setNow: (iso: string) => void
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
  } = {},
): Fake => {
  let now = new Date('2026-05-04T07:05:00Z')
  let streaks = overrides.streaks ?? [openZone, lockedSteps]
  const raised: RaiseNotificationInput[] = []
  const revised: string[] = []
  const calls: string[] = []
  const progress = overrides.progress ?? [zoneGoal, stepsGoal]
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
    getTimes: async () => overrides.times ?? { last_call: '18:00', morning: '07:00' },
    getTimezone: async () => 'UTC',
    handledSlots: new Map(),
    isEnabled: async () => overrides.enabled ?? true,
    listUnread: async () => overrides.unread ?? [],
    now: () => now,
    raise: async (_user, input) => {
      raised.push(input)
      return null
    },
    revise: async (_user, key, patch) => {
      if (patch.mark_read) revised.push(key)
      return null
    },
    settledAt: new Map(),
  }
  return {
    calls,
    deps,
    raised,
    revised,
    setNow: (iso) => (now = new Date(iso)),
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
