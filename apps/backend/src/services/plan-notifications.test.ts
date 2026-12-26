import { describe, expect, test, vi } from 'vitest'

import type { NotificationRecord } from '../db/index.ts'
import type { BillingSettings } from './account-plan.ts'
import type { UserAccount } from './central-user-accounts.ts'
import type { MailMessage } from './email-templates.ts'
import type { RaiseNotificationInput } from './notifications.ts'

import {
  type PlanNotificationDeps,
  runPlanNotifications,
  trialEndingNotice,
  trialLengthDays,
  trialReminderThreshold,
} from './plan-notifications.ts'

const NOW = new Date('2026-12-14T12:00:00Z')
const HOUR = 60 * 60 * 1000
const DAY = 24 * HOUR

const inDays = (days: number): Date => new Date(NOW.getTime() + days * DAY)

describe('trialReminderThreshold', () => {
  test.each([
    [15 * DAY, null],
    [14 * DAY, 14],
    [10 * DAY, 14],
    [3 * DAY + HOUR, 14],
    [3 * DAY, 3],
    [2 * DAY, 3],
    [DAY, 1],
    [23 * HOUR, 1],
    [0, null],
    [-HOUR, null],
  ])('%i ms before the end gives %s', (left, expected) => {
    expect(trialReminderThreshold(new Date(NOW.getTime() + left), NOW)).toBe(expected)
  })

  test('a 14-day trial is not reminded at 14', () => {
    expect(trialReminderThreshold(inDays(14), NOW, 14)).toBeNull()
    expect(trialReminderThreshold(inDays(10), NOW, 14)).toBeNull()
    expect(trialReminderThreshold(inDays(3), NOW, 14)).toBe(3)
  })

  test('a 7-day trial gets 3 and 1', () => {
    expect(trialReminderThreshold(inDays(7), NOW, 7)).toBeNull()
    expect(trialReminderThreshold(inDays(3), NOW, 7)).toBe(3)
    expect(trialReminderThreshold(inDays(1), NOW, 7)).toBe(1)
  })

  test('a null length keeps all three', () => {
    expect(trialReminderThreshold(inDays(14), NOW, null)).toBe(14)
    expect(trialReminderThreshold(inDays(3), NOW, null)).toBe(3)
    expect(trialReminderThreshold(inDays(1), NOW, null)).toBe(1)
  })
})

describe('trialLengthDays', () => {
  test('is the days from creation to the end, or null without a creation time', () => {
    expect(trialLengthDays(inDays(-4), inDays(3))).toBe(7)
    expect(trialLengthDays(null, inDays(3))).toBeNull()
  })
})

describe('trialEndingNotice', () => {
  test('says how many days are left, keyed on the threshold and the end', () => {
    expect(trialEndingNotice({ endsAt: inDays(2.5), graceDays: 14, now: NOW })).toEqual({
      body: 'It ends on 2026-12-17 (UTC). After that the account has 14 days of grace, then turns read-only until it is paid for. Plan details and the payment link are in Settings.',
      data: { days_left: 3, ends_at: '2026-12-17T00:00:00.000Z', threshold: 3 },
      dedupe_key: 'plan_trial_ending:3d:2026-12-17T00:00:00.000Z',
      link: '/settings#plan',
      title: 'Your free trial ends in 3 days',
      type: 'plan_trial_ending',
    })
  })

  test('says within a day on the last day', () => {
    expect(
      trialEndingNotice({ endsAt: new Date(NOW.getTime() + 5 * HOUR), graceDays: 14, now: NOW })?.title,
    ).toBe('Your free trial ends within a day')
  })

  test('a later end gives a new key', () => {
    const first = trialEndingNotice({ endsAt: inDays(10), graceDays: 14, now: NOW })
    const extended = trialEndingNotice({ endsAt: inDays(12), graceDays: 14, now: NOW })
    expect(first?.dedupe_key).not.toBe(extended?.dedupe_key)
  })

  test('is null outside the thresholds', () => {
    expect(trialEndingNotice({ endsAt: inDays(20), graceDays: 14, now: NOW })).toBeNull()
  })
})

describe('runPlanNotifications', () => {
  const billing: BillingSettings = {
    enabled: true,
    grace_days: 14,
    payment_url: 'https://pay.example/aurboda',
    price_text: '5 €/month',
    trial_days: 90,
  }

  const account = (username: string, overrides: Partial<UserAccount> = {}): UserAccount => ({
    created_at: new Date('2026-09-01T00:00:00Z'),
    email: `${username}@example.com`,
    email_recovery_from: null,
    email_verified_at: new Date('2026-09-02T00:00:00Z'),
    inserted_at: new Date('2026-09-01T00:00:00Z'),
    paid_until: null,
    plan: 'trial',
    plan_note: null,
    pre_existing: false,
    trial_ends_at: inDays(2),
    username,
    ...overrides,
  })

  const stored = (input: RaiseNotificationInput) => ({ id: 'n1', type: input.type }) as NotificationRecord

  const deps = (overrides: Partial<PlanNotificationDeps> = {}) => {
    const log = { error: vi.fn(), warn: vi.fn() }
    const base: PlanNotificationDeps = {
      getAdmins: vi.fn(async () => ['root']),
      listAccounts: vi.fn(async () => [account('alice')]),
      log,
      notifyAdminsOfTrialExpiry: vi.fn(async () => {}),
      now: () => NOW,
      raise: vi.fn(async (_user: string, input: RaiseNotificationInput) => stored(input)),
      readBilling: vi.fn(async () => billing),
      sendAccountEmail: vi.fn(async () => 'sent' as const),
      webHost: 'https://aurboda.example/',
      ...overrides,
    }
    return { ...base, log }
  }

  test('does nothing while billing is off', async () => {
    const d = deps({ readBilling: vi.fn(async () => ({ ...billing, enabled: false })) })
    await runPlanNotifications(d)
    expect(d.listAccounts).not.toHaveBeenCalled()
    expect(d.raise).not.toHaveBeenCalled()
  })

  test('reminds a trial account and mails the reminder', async () => {
    const d = deps()
    await runPlanNotifications(d)
    expect(d.raise).toHaveBeenCalledWith('alice', expect.objectContaining({ type: 'plan_trial_ending' }))
    expect(d.sendAccountEmail).toHaveBeenCalledOnce()
    const [user, message, kind] = vi.mocked(d.sendAccountEmail).mock.calls[0]!
    expect([user, kind]).toEqual(['alice', 'trial_ending'])
    expect((message as MailMessage).subject).toBe('Your Aurboda trial ends in 2 days')
    expect((message as MailMessage).text).toContain('https://aurboda.example/settings#plan')
    expect((message as MailMessage).text).toContain('https://pay.example/aurboda')
  })

  test('skips admins, exempt, paid and plan-less accounts', async () => {
    const d = deps({
      listAccounts: vi.fn(async () => [
        account('root'),
        account('ex', { plan: 'exempt' }),
        account('payer', { paid_until: inDays(2), plan: 'paid' }),
        account('legacy', { plan: null }),
      ]),
    })
    await runPlanNotifications(d)
    expect(d.raise).not.toHaveBeenCalled()
    expect(d.notifyAdminsOfTrialExpiry).not.toHaveBeenCalled()
  })

  test('does not remind a 14-day trial when it starts', async () => {
    const d = deps({
      listAccounts: vi.fn(async () => [account('alice', { created_at: NOW, trial_ends_at: inDays(14) })]),
    })
    await runPlanNotifications(d)
    expect(d.raise).not.toHaveBeenCalled()
  })

  test('mails nothing when the reminder was not stored (already sent, or switched off)', async () => {
    const d = deps({ raise: vi.fn(async () => null) })
    await runPlanNotifications(d)
    expect(d.sendAccountEmail).not.toHaveBeenCalled()
  })

  test('says nothing when mail is not set up or the address is not confirmed, and warns when sending failed', async () => {
    for (const result of ['not_configured', 'no_verified_email'] as const) {
      const quiet = deps({ sendAccountEmail: vi.fn(async () => result) })
      await runPlanNotifications(quiet)
      expect(quiet.log.warn).not.toHaveBeenCalled()
      expect(quiet.log.error).not.toHaveBeenCalled()
    }
    const failing = deps({ sendAccountEmail: vi.fn(async () => 'failed' as const) })
    await runPlanNotifications(failing)
    expect(failing.log.warn).toHaveBeenCalledOnce()
  })

  test('one account failing does not stop the others', async () => {
    const d = deps({
      listAccounts: vi.fn(async () => [account('gone'), account('alice')]),
      raise: vi.fn(async (user: string, input: RaiseNotificationInput) => {
        if (user === 'gone') throw new Error('database "gone" does not exist')
        return stored(input)
      }),
    })
    await runPlanNotifications(d)
    expect(d.log.error).toHaveBeenCalledOnce()
    expect(d.sendAccountEmail).toHaveBeenCalledWith('alice', expect.anything(), 'trial_ending')
  })

  test('tells the admins of a trial that ran out in the last three days', async () => {
    const endsAt = inDays(-2)
    const d = deps({ listAccounts: vi.fn(async () => [account('alice', { trial_ends_at: endsAt })]) })
    await runPlanNotifications(d)
    expect(d.notifyAdminsOfTrialExpiry).toHaveBeenCalledWith('alice', endsAt, inDays(12))
    expect(d.raise).not.toHaveBeenCalled()
  })

  test('tells them of a read-only account too, while the end is recent', async () => {
    const endsAt = inDays(-2)
    const d = deps({
      listAccounts: vi.fn(async () => [account('alice', { trial_ends_at: endsAt })]),
      readBilling: vi.fn(async () => ({ ...billing, grace_days: 0 })),
    })
    await runPlanNotifications(d)
    expect(d.notifyAdminsOfTrialExpiry).toHaveBeenCalledWith('alice', endsAt, endsAt)
  })

  test('says nothing of an older expiry, or of a paid plan whose end passed', async () => {
    const d = deps({
      listAccounts: vi.fn(async () => [
        account('old', { trial_ends_at: inDays(-4) }),
        account('payer', { paid_until: inDays(-1), plan: 'paid', trial_ends_at: null }),
      ]),
    })
    await runPlanNotifications(d)
    expect(d.notifyAdminsOfTrialExpiry).not.toHaveBeenCalled()
  })
})
