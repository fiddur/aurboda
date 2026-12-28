import { describe, expect, test, vi } from 'vitest'

import type { UserAccount } from './central-user-accounts.ts'
import type { RaiseNotificationInput } from './notifications.ts'

import { notifyWithdrawnEmailVerifications } from './shared-verified-emails.ts'

const setup = (pending: string[] | null, accounts: Record<string, Partial<UserAccount>>) => {
  const setServerSetting = vi.fn(async () => {})
  const raise = vi.fn(async (_user: string, _input: RaiseNotificationInput) => null)
  const log = { error: vi.fn() }
  const centralDb = {
    getAccountByVerifiedEmail: async (email: string) =>
      email === 'shared@example.com' ? ({ email, username: 'older' } as UserAccount) : null,
    getServerSetting: vi.fn(async () => pending) as never,
    getUserAccount: async (username: string) => (accounts[username] as UserAccount | undefined) ?? null,
    setServerSetting: setServerSetting as never,
  }
  return {
    log,
    raise,
    run: () => notifyWithdrawnEmailVerifications({ centralDb, log, raise }),
    setServerSetting,
  }
}

describe('notifyWithdrawnEmailVerifications', () => {
  test('tells each listed account that still has the shared address unverified, then clears the list', async () => {
    const { raise, run, setServerSetting } = setup(['bob', 'carol', 'dave', 'erin', 'gone'], {
      bob: { email: 'shared@example.com', email_verified_at: null },
      carol: { email: 'own@example.com', email_verified_at: new Date() },
      dave: { email: null, email_verified_at: null },
      erin: { email: 'new@example.com', email_verified_at: null },
    })
    await run()
    expect(raise).toHaveBeenCalledOnce()
    expect(raise).toHaveBeenCalledWith(
      'bob',
      expect.objectContaining({
        body: expect.stringContaining('shared@example.com'),
        link: '/settings',
        type: 'email_unconfirmed',
      }),
    )
    expect(setServerSetting).toHaveBeenCalledWith('withdrawn_email_verifications', [])
  })

  test('keeps the ones it could not tell for the next start', async () => {
    const account = { email: 'shared@example.com', email_verified_at: null }
    const { log, raise, run, setServerSetting } = setup(['bob', 'carol'], { bob: account, carol: account })
    raise.mockRejectedValueOnce(new Error('db down'))
    await run()
    expect(raise).toHaveBeenCalledTimes(2)
    expect(log.error).toHaveBeenCalledOnce()
    expect(setServerSetting).toHaveBeenCalledWith('withdrawn_email_verifications', ['bob'])
  })

  test.each([null, []])('does nothing without a list (%s)', async (pending) => {
    const { raise, run, setServerSetting } = setup(pending, {})
    await run()
    expect(raise).not.toHaveBeenCalled()
    expect(setServerSetting).not.toHaveBeenCalled()
  })
})
