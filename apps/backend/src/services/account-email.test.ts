import { describe, expect, test, vi } from 'vitest'

import type { UserAccount } from './central-user-accounts.ts'
import type { EmailChangeNotice } from './email-templates.ts'

import { getAccountEmail, setAccountEmail } from './account-email.ts'

const NOW = new Date('2026-12-25T12:00:00Z')
const HELD_UNTIL = new Date('2026-12-28T12:00:00Z')

const account = (email: string | null, fields: Partial<UserAccount> = {}): UserAccount => ({
  created_at: null,
  email,
  email_recovery_from: null,
  email_verified_at: null,
  inserted_at: NOW,
  paid_until: null,
  plan: null,
  plan_note: null,
  pre_existing: false,
  trial_ends_at: null,
  username: 'alice',
  ...fields,
})

const verified = { email_verified_at: new Date('2026-11-01T00:00:00Z') }

const setup = (before: UserAccount | null, after: UserAccount | null = before) => {
  const deps = {
    audit: vi.fn(async (_username: string, _message: string) => {}),
    centralDb: {
      getUserAccount: vi.fn(async (_username: string) => before),
      setUserEmail: vi.fn(async (_username: string, _email: string | null, _recoveryFrom: Date) => after),
    },
    emailEnabled: async () => true,
    log: { error: vi.fn() },
    now: () => NOW,
    sendChangeNotice: vi.fn(
      async (_previousEmail: string, _username: string, _notice: EmailChangeNotice): Promise<unknown> =>
        undefined,
    ),
    sendVerification: vi.fn(async (_username: string) => 'sent' as const),
  }
  return deps
}

describe('setAccountEmail', () => {
  test('replacing a verified address holds recovery, audits and tells the previous address', async () => {
    const deps = setup(
      account('old@example.com', verified),
      account('new@example.com', { email_recovery_from: HELD_UNTIL }),
    )
    expect(await setAccountEmail(deps, 'alice', 'new@example.com')).toEqual({
      email: 'new@example.com',
      email_enabled: true,
      ok: true,
      recovery_available_at: HELD_UNTIL.toISOString(),
      verified: false,
    })
    expect(deps.centralDb.setUserEmail).toHaveBeenCalledWith('alice', 'new@example.com', HELD_UNTIL)
    expect(deps.sendVerification).toHaveBeenCalledWith('alice')
    expect(deps.audit.mock.calls).toEqual([
      ['alice', 'Email address changed; recovery by email held until 2026-12-28T12:00:00.000Z'],
    ])
    expect(deps.sendChangeNotice.mock.calls).toEqual([
      ['old@example.com', 'alice', { kind: 'changed', recoveryFrom: HELD_UNTIL }],
    ])
  })

  test.each([null, ' '])('clearing a verified address (%j) says it was removed', async (email) => {
    const deps = setup(
      account('old@example.com', verified),
      account(null, { email_recovery_from: HELD_UNTIL }),
    )
    expect(await setAccountEmail(deps, 'alice', email)).toMatchObject({
      email: null,
      ok: true,
      recovery_available_at: HELD_UNTIL.toISOString(),
    })
    expect(deps.audit.mock.calls).toEqual([['alice', 'Email address removed']])
    expect(deps.sendChangeNotice.mock.calls).toEqual([
      ['old@example.com', 'alice', { kind: 'removed', recoveryFrom: HELD_UNTIL }],
    ])
  })

  test.each([
    ['replacing an unverified address', account('typo@example.com'), account('new@example.com')],
    ['setting the first address', account(null), account('new@example.com')],
    [
      'setting the same verified address',
      account('new@example.com', verified),
      account('new@example.com', verified),
    ],
    ['an account without a row', null, null],
    ['a change that was not stored', account('old@example.com', verified), null],
  ])('%s sends no notice and audits nothing', async (_case, before, after) => {
    const deps = setup(before, after)
    await setAccountEmail(deps, 'alice', 'new@example.com')
    expect(deps.sendChangeNotice).not.toHaveBeenCalled()
    expect(deps.audit).not.toHaveBeenCalled()
  })

  test('a failing notice is logged without the address and does not fail the change', async () => {
    const deps = setup(account('old@example.com', verified), account('new@example.com'))
    deps.sendChangeNotice.mockRejectedValueOnce(new Error('no route to old@example.com'))
    expect((await setAccountEmail(deps, 'alice', 'new@example.com')).ok).toBe(true)
    await vi.waitFor(() =>
      expect(deps.log.error.mock.calls).toEqual([['⚠️ Sending the email change notice for alice failed']]),
    )
  })
})

describe('getAccountEmail', () => {
  test.each([
    ['running', HELD_UNTIL, HELD_UNTIL.toISOString()],
    ['ending now', NOW, null],
    ['lapsed', new Date('2026-12-20T00:00:00Z'), null],
    ['absent', null, null],
  ])('a hold that is %s', async (_case, email_recovery_from, recovery_available_at) => {
    const deps = setup(account('a@example.com', { ...verified, email_recovery_from }))
    expect(await getAccountEmail(deps, 'alice')).toEqual({
      email: 'a@example.com',
      email_enabled: true,
      recovery_available_at,
      verified: true,
    })
  })
})
