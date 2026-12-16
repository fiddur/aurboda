import { defaultStrengthPlanReminderTime } from '@aurboda/api-spec'

import type { NotificationRecord } from '../db/types.ts'

import {
  listStrengthPlanSessions,
  listStrengthPlansPlannedFor,
  listUnreadNotificationsByType,
  type StrengthPlanRecord,
  type StrengthPlanSessionRecord,
} from '../db/index.ts'
import { minutesOf } from './goal-streak-nudges.ts'
import { type Notifier, notifier } from './notifications.ts'
import { getSettings, getUserTimezone } from './settings.ts'

export interface StrengthPlanReminderDeps {
  now: () => Date
  getTimezone: (user: string) => Promise<string>
  getTime: (user: string) => Promise<string>
  listPlannedFor: (user: string, day: string) => Promise<StrengthPlanRecord[]>
  listSessions: (user: string, planIds: string[]) => Promise<Map<string, StrengthPlanSessionRecord[]>>
  listUnread: (user: string) => Promise<NotificationRecord[]>
  raise: Notifier['raise']
  revise: Notifier['revise']
  /** user -> today's raised dedupe keys; in memory, since the dedupe key keeps a restart from raising twice */
  handled: Map<string, { day: string; keys: Set<string> }>
}

export const strengthPlanDueDedupeKey = (planId: string, day: string): string =>
  `strength_plan_due:${planId}:${day}`

export const strengthPlanDueTitle = (name: string): string => `Planned today: ${name}`

const localNow = (timezone: string, now: Date) =>
  Temporal.Instant.fromEpochMilliseconds(now.getTime()).toZonedDateTimeISO(timezone)

/** Today's local day key once the local time has reached `time`, else null. */
export const dueReminderDay = (time: string, timezone: string, now: Date): string | null => {
  const local = localNow(timezone, now)
  return local.hour * 60 + local.minute >= minutesOf(time) ? local.toPlainDate().toString() : null
}

interface DueData {
  day?: unknown
  kind?: unknown
  plan_id?: unknown
}

/** Marks read the unread reminders of an earlier day, and of a plan no longer open today. */
const settle = async (
  deps: StrengthPlanReminderDeps,
  user: string,
  unread: NotificationRecord[],
  today: string,
  openIds: Set<string>,
): Promise<void> => {
  for (const row of unread) {
    const data = (row.data ?? {}) as DueData
    if (data.kind !== 'strength_plan_due' || row.dedupe_key === null) continue
    const current = data.day === today && typeof data.plan_id === 'string' && openIds.has(data.plan_id)
    if (!current) await deps.revise(user, row.dedupe_key, { mark_read: true })
  }
}

const raiseDue = async (
  deps: StrengthPlanReminderDeps,
  user: string,
  day: string,
  open: StrengthPlanRecord[],
): Promise<void> => {
  const remembered = deps.handled.get(user)
  const handled = remembered?.day === day ? remembered : { day, keys: new Set<string>() }
  deps.handled.set(user, handled)
  for (const plan of open) {
    const dedupe_key = strengthPlanDueDedupeKey(plan.id, day)
    if (handled.keys.has(dedupe_key)) continue
    await deps.raise(user, {
      data: { day, kind: 'strength_plan_due', plan_id: plan.id },
      dedupe_key,
      link: `/strength/live?plan=${encodeURIComponent(plan.id)}`,
      title: strengthPlanDueTitle(plan.name),
      type: 'strength_plan_due',
    })
    handled.keys.add(dedupe_key)
  }
}

/** One call per user per scheduler tick: settles the unread reminders and raises today's once due. */
export const raiseStrengthPlanReminders = async (
  deps: StrengthPlanReminderDeps,
  user: string,
): Promise<void> => {
  const [timezone, time, unread] = await Promise.all([
    deps.getTimezone(user),
    deps.getTime(user),
    deps.listUnread(user),
  ])
  const now = deps.now()
  const today = localNow(timezone, now).toPlainDate().toString()
  const due = dueReminderDay(time, timezone, now)
  if (unread.length === 0 && due === null) return

  const plans = await deps.listPlannedFor(user, today)
  const sessions =
    plans.length > 0
      ? await deps.listSessions(
          user,
          plans.map((plan) => plan.id),
        )
      : new Map()
  const open = plans.filter((plan) => (sessions.get(plan.id)?.length ?? 0) === 0)
  await settle(deps, user, unread, today, new Set(open.map((plan) => plan.id)))
  if (due !== null) await raiseDue(deps, user, due, open)
}

export const defaultStrengthPlanReminderDeps = (): StrengthPlanReminderDeps => ({
  getTime: async (user) =>
    (await getSettings(user)).strength_plan_reminder_time ?? defaultStrengthPlanReminderTime,
  getTimezone: (user) => getUserTimezone(user),
  handled: new Map(),
  listPlannedFor: (user, day) => listStrengthPlansPlannedFor(user, day),
  listSessions: (user, planIds) => listStrengthPlanSessions(user, planIds),
  listUnread: (user) => listUnreadNotificationsByType(user, 'strength_plan_due'),
  now: () => new Date(),
  raise: (user, input) => notifier.raise(user, input),
  revise: (user, dedupeKey, patch) => notifier.revise(user, dedupeKey, patch),
})
