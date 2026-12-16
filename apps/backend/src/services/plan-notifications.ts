import type { BillingSettings } from './account-plan.ts'
import type { UserAccount } from './central-user-accounts.ts'
import type { Mailer } from './email.ts'
import type { Notifier, RaiseNotificationInput } from './notifications.ts'
import type { PgBoss } from './pg-boss.ts'

import { accountStatus } from './account-plan.ts'
import { trialEndingEmail } from './email-templates.ts'

const QUEUE_NAME = 'plan-notifications'

/** Hourly: the thresholds are days apart, so a finer tick buys nothing. */
export const PLAN_NOTIFICATIONS_CRON = '23 * * * *'

const DAY_MS = 86_400_000

export const TRIAL_REMINDER_DAYS = [14, 3, 1] as const

export type TrialReminderThreshold = (typeof TRIAL_REMINDER_DAYS)[number]

/** An expiry older than this is never reported, so the first run after deploy does not report old ones. */
export const TRIAL_EXPIRED_NOTICE_MAX_AGE_DAYS = 3

/**
 * The smallest threshold the time left falls within, or null before the first and after the end. A
 * missed tick sends only the threshold the trial is in now, never the ones it passed. A threshold at
 * or past the trial's own length (`trialDays`, null when unknown) is skipped, so a short trial is not
 * reminded the moment it starts.
 */
export const trialReminderThreshold = (
  endsAt: Date,
  now: Date,
  trialDays: number | null = null,
): TrialReminderThreshold | null => {
  const left = endsAt.getTime() - now.getTime()
  if (left <= 0) return null
  const thresholds = TRIAL_REMINDER_DAYS.filter((days) => trialDays == null || days < trialDays)
  return thresholds.reverse().find((days) => left <= days * DAY_MS) ?? null
}

/** The trial's length in days, from the account's creation to the end; null when it was not recorded. */
export const trialLengthDays = (createdAt: Date | null, endsAt: Date): number | null =>
  createdAt == null ? null : (endsAt.getTime() - createdAt.getTime()) / DAY_MS

const daysLeft = (endsAt: Date, now: Date): number => Math.ceil((endsAt.getTime() - now.getTime()) / DAY_MS)

const isoDate = (date: Date): string => date.toISOString().slice(0, 10)

/** Keyed on the threshold and the end, so a trial an admin extends starts its reminders afresh. */
export const trialEndingNotice = ({
  endsAt,
  now,
  graceDays,
  trialDays = null,
}: {
  endsAt: Date
  now: Date
  graceDays: number
  trialDays?: number | null
}): RaiseNotificationInput | null => {
  const threshold = trialReminderThreshold(endsAt, now, trialDays)
  if (threshold == null) return null
  const left = daysLeft(endsAt, now)
  return {
    body: `It ends on ${isoDate(endsAt)} (UTC). After that the account has ${graceDays} days of grace, then turns read-only until it is paid for. Plan details and the payment link are in Settings.`,
    data: { days_left: left, ends_at: endsAt.toISOString(), threshold },
    dedupe_key: `plan_trial_ending:${threshold}d:${endsAt.toISOString()}`,
    link: '/settings#plan',
    title: left <= 1 ? 'Your free trial ends within a day' : `Your free trial ends in ${left} days`,
    type: 'plan_trial_ending',
  }
}

export interface PlanNotificationDeps {
  listAccounts: () => Promise<UserAccount[]>
  getAdmins: () => Promise<string[]>
  readBilling: () => Promise<BillingSettings>
  raise: Notifier['raise']
  sendAccountEmail: Mailer['sendAccountEmail']
  notifyAdminsOfTrialExpiry: (username: string, endsAt: Date, readOnlyAt: Date | null) => Promise<void>
  webHost: string
  now?: () => Date
  log?: Pick<Console, 'error' | 'warn'>
}

type AccountContext = {
  billing: BillingSettings
  now: Date
  log: Pick<Console, 'error' | 'warn'>
}

/** Raises the reminder and, only when it was stored now, mails it: one mail per threshold. */
const remindOfTrialEnd = async (
  deps: PlanNotificationDeps,
  account: Pick<UserAccount, 'created_at' | 'username'>,
  endsAt: Date,
  { billing, now, log }: AccountContext,
): Promise<void> => {
  const { username } = account
  const notice = trialEndingNotice({
    endsAt,
    graceDays: billing.grace_days,
    now,
    trialDays: trialLengthDays(account.created_at, endsAt),
  })
  if (notice == null) return
  try {
    const row = await deps.raise(username, notice)
    if (row == null) return
    const result = await deps.sendAccountEmail(
      username,
      trialEndingEmail({
        daysLeft: daysLeft(endsAt, now),
        endsAt,
        link: `${deps.webHost.replace(/\/+$/, '')}/settings#plan`,
        paymentUrl: billing.payment_url,
        priceText: billing.price_text,
        username,
      }),
      'trial_ending',
    )
    if (result === 'failed') log.warn(`⚠️ Could not mail ${username} that their trial ends`)
  } catch (error) {
    log.error(`⚠️ Could not remind ${username} that their trial ends:`, error)
  }
}

/**
 * One tick: every trial account that is not an admin's is reminded at 14, 3 and 1 days before its
 * end (those shorter than the trial itself), in-app, as push and by mail to a confirmed address; and the admins hear of a trial that ran
 * out within the last `TRIAL_EXPIRED_NOTICE_MAX_AGE_DAYS` days. Nothing happens while billing is off.
 */
export const runPlanNotifications = async (deps: PlanNotificationDeps): Promise<void> => {
  const billing = await deps.readBilling()
  if (!billing.enabled) return
  const now = deps.now?.() ?? new Date()
  const log = deps.log ?? console
  const admins = new Set(await deps.getAdmins())
  for (const account of await deps.listAccounts()) {
    if (account.plan !== 'trial' || admins.has(account.username)) continue
    const status = accountStatus({ account, billing, isAdmin: false, now })
    if (status.ends_at == null) continue
    if (status.state === 'trial') {
      await remindOfTrialEnd(deps, account, status.ends_at, { billing, log, now })
    } else if (
      (status.state === 'grace' || status.state === 'read_only') &&
      now.getTime() - status.ends_at.getTime() <= TRIAL_EXPIRED_NOTICE_MAX_AGE_DAYS * DAY_MS
    ) {
      await deps.notifyAdminsOfTrialExpiry(account.username, status.ends_at, status.read_only_at)
    }
  }
}

/* v8 ignore start -- requires real pg-boss instance */
export const createPlanNotificationScheduler = async (
  boss: PgBoss,
  deps: PlanNotificationDeps,
): Promise<void> => {
  await boss.createQueue(QUEUE_NAME)
  await boss.schedule(QUEUE_NAME, PLAN_NOTIFICATIONS_CRON)
  await boss.work(QUEUE_NAME, { batchSize: 1, pollingIntervalSeconds: 30 }, async () => {
    await runPlanNotifications(deps)
  })
  console.info(`💳 Plan notifications scheduled (${PLAN_NOTIFICATIONS_CRON})`)
}
/* v8 ignore stop */
