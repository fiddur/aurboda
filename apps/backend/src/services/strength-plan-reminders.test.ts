import { describe, expect, test } from 'vitest'

import type { StrengthPlanRecord, StrengthPlanSessionRecord } from '../db/index.ts'
import type { NotificationRecord } from '../db/types.ts'
import type { RaiseNotificationInput } from './notifications.ts'

import {
  dueReminderDay,
  raiseStrengthPlanReminders,
  strengthPlanDueDedupeKey,
  type StrengthPlanReminderDeps,
} from './strength-plan-reminders.ts'

const zone = 'Europe/Stockholm'
const pushId = 'a0000001-0000-4000-8000-000000000001'
const pullId = 'a0000002-0000-4000-8000-000000000002'

const plan = (id: string, name: string, planned_for: string): StrengthPlanRecord => ({
  created_at: new Date('2026-12-01T00:00:00Z'),
  id,
  name,
  note: null,
  planned_for,
  sets: [],
  updated_at: new Date('2026-12-01T00:00:00Z'),
})

const row = (dedupe_key: string, data: Record<string, unknown>): NotificationRecord => ({
  actions: [],
  body: null,
  created_at: new Date('2026-12-15T06:00:00Z'),
  data,
  dedupe_key,
  id: dedupe_key,
  in_app: true,
  link: null,
  push: true,
  read_at: null,
  title: 't',
  type: 'strength_plan_due',
})

const dueRow = (planId: string, day: string) =>
  row(strengthPlanDueDedupeKey(planId, day), { day, kind: 'strength_plan_due', plan_id: planId })

interface Fake {
  deps: StrengthPlanReminderDeps
  plannedDays: string[]
  raised: RaiseNotificationInput[]
  revised: string[]
  set: (state: Partial<State>) => void
}

interface State {
  now: string
  plans: StrengthPlanRecord[]
  sessions: Map<string, StrengthPlanSessionRecord[]>
  time: string
  unread: NotificationRecord[]
}

const fake = (initial: Partial<State>): Fake => {
  const state: State = { now: '', plans: [], sessions: new Map(), time: '07:00', unread: [], ...initial }
  const plannedDays: string[] = []
  const raised: RaiseNotificationInput[] = []
  const revised: string[] = []
  const deps: StrengthPlanReminderDeps = {
    getTime: async () => state.time,
    getTimezone: async () => zone,
    handled: new Map(),
    listPlannedFor: async (_user, day) => {
      plannedDays.push(day)
      return state.plans.filter((p) => p.planned_for === day)
    },
    listSessions: async (_user, ids) => new Map([...state.sessions].filter(([id]) => ids.includes(id))),
    listUnread: async () => state.unread,
    now: () => new Date(state.now),
    raise: async (_user, input) => {
      raised.push(input)
      return null
    },
    revise: async (_user, dedupeKey) => {
      revised.push(dedupeKey)
      return null
    },
  }
  return { deps, plannedDays, raised, revised, set: (next) => Object.assign(state, next) }
}

const session: StrengthPlanSessionRecord = {
  activity_id: 'act-1',
  start_time: new Date('2026-12-15T06:10:00Z'),
}

describe('dueReminderDay', () => {
  test('is null before the time, and the local day from it to the end of the day', () => {
    // 06:59 and 07:00 in Stockholm (UTC+1 in December)
    expect(dueReminderDay('07:00', zone, new Date('2026-12-15T05:59:00Z'))).toBeNull()
    expect(dueReminderDay('07:00', zone, new Date('2026-12-15T06:00:00Z'))).toBe('2026-12-15')
    expect(dueReminderDay('07:00', zone, new Date('2026-12-15T22:59:00Z'))).toBe('2026-12-15')
  })

  test('a time of 23:55 is due at 23:59 only', () => {
    expect(dueReminderDay('23:55', zone, new Date('2026-12-15T22:50:00Z'))).toBeNull()
    expect(dueReminderDay('23:55', zone, new Date('2026-12-15T22:59:00Z'))).toBe('2026-12-15')
  })
})

describe('raiseStrengthPlanReminders', () => {
  const plans = [
    plan(pushId, 'Push', '2026-12-15'),
    plan(pullId, 'Pull & legs', '2026-12-15'),
    plan('a0000003-0000-4000-8000-000000000003', 'Tomorrow', '2026-12-16'),
  ]

  test('raises nothing and reads no plan before the time', async () => {
    const f = fake({ now: '2026-12-15T05:30:00Z', plans })
    await raiseStrengthPlanReminders(f.deps, 'u')
    expect(f.raised).toEqual([])
    expect(f.plannedDays).toEqual([])
  })

  test('raises one reminder per open plan of today once the time has come', async () => {
    const f = fake({ now: '2026-12-15T06:00:00Z', plans })
    await raiseStrengthPlanReminders(f.deps, 'u')
    expect(f.plannedDays).toEqual(['2026-12-15'])
    expect(f.raised).toEqual([
      {
        data: { day: '2026-12-15', kind: 'strength_plan_due', plan_id: pushId },
        dedupe_key: `strength_plan_due:${pushId}:2026-12-15`,
        link: `/strength/live?plan=${pushId}`,
        title: 'Planned today: Push',
        type: 'strength_plan_due',
      },
      {
        data: { day: '2026-12-15', kind: 'strength_plan_due', plan_id: pullId },
        dedupe_key: `strength_plan_due:${pullId}:2026-12-15`,
        link: `/strength/live?plan=${pullId}`,
        title: 'Planned today: Pull & legs',
        type: 'strength_plan_due',
      },
    ])
  })

  test('raises once a day, also when the raise was turned off', async () => {
    const f = fake({ now: '2026-12-15T06:00:00Z', plans: [plans[0]] })
    await raiseStrengthPlanReminders(f.deps, 'u')
    f.set({ now: '2026-12-15T09:00:00Z' })
    await raiseStrengthPlanReminders(f.deps, 'u')
    expect(f.raised).toHaveLength(1)
  })

  test('a plan created after the time is reminded at the next tick', async () => {
    const f = fake({ now: '2026-12-15T06:00:00Z', plans: [plans[0]] })
    await raiseStrengthPlanReminders(f.deps, 'u')
    f.set({ now: '2026-12-15T10:00:00Z', plans: [plans[0], plans[1]] })
    await raiseStrengthPlanReminders(f.deps, 'u')
    expect(f.raised.map((r) => r.title)).toEqual(['Planned today: Push', 'Planned today: Pull & legs'])
  })

  test('a plan with a session gets no reminder, and its unread one is marked read', async () => {
    const f = fake({
      now: '2026-12-15T08:00:00Z',
      plans,
      sessions: new Map([[pushId, [session]]]),
      unread: [dueRow(pushId, '2026-12-15')],
    })
    await raiseStrengthPlanReminders(f.deps, 'u')
    expect(f.raised.map((r) => (r.data as { plan_id: string }).plan_id)).toEqual([pullId])
    expect(f.revised).toEqual([strengthPlanDueDedupeKey(pushId, '2026-12-15')])
  })

  test("yesterday's reminder and one of a plan gone or moved are marked read, before the time too", async () => {
    const f = fake({
      now: '2026-12-15T05:00:00Z',
      plans,
      unread: [
        dueRow(pushId, '2026-12-14'),
        dueRow('a0000009-0000-4000-8000-000000000009', '2026-12-15'),
        dueRow(pullId, '2026-12-15'),
      ],
    })
    await raiseStrengthPlanReminders(f.deps, 'u')
    expect(f.revised).toEqual([
      strengthPlanDueDedupeKey(pushId, '2026-12-14'),
      strengthPlanDueDedupeKey('a0000009-0000-4000-8000-000000000009', '2026-12-15'),
    ])
    expect(f.raised).toEqual([])
  })

  test('the day is the local one, not the UTC one', async () => {
    const f = fake({
      now: '2026-12-15T23:30:00Z',
      plans: [plan(pushId, 'Push', '2026-12-15'), plan(pullId, 'Pull', '2026-12-16')],
      time: '00:00',
    })
    await raiseStrengthPlanReminders(f.deps, 'u')
    expect(f.plannedDays).toEqual(['2026-12-16'])
    expect(f.raised.map((r) => r.dedupe_key)).toEqual([strengthPlanDueDedupeKey(pullId, '2026-12-16')])
  })

  test('the next day raises again for a plan moved to it', async () => {
    const f = fake({ now: '2026-12-15T06:00:00Z', plans: [plan(pushId, 'Push', '2026-12-15')] })
    await raiseStrengthPlanReminders(f.deps, 'u')
    f.set({ now: '2026-12-16T06:00:00Z', plans: [plan(pushId, 'Push', '2026-12-16')] })
    await raiseStrengthPlanReminders(f.deps, 'u')
    expect(f.raised.map((r) => r.dedupe_key)).toEqual([
      strengthPlanDueDedupeKey(pushId, '2026-12-15'),
      strengthPlanDueDedupeKey(pushId, '2026-12-16'),
    ])
  })
})
