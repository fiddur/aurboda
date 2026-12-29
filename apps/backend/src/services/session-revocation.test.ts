import { describe, expect, test, vi } from 'vitest'

import type { TokenOptions } from '../auth.ts'

import { createSessionRevocation, endSessions } from './session-revocation.ts'

const NOW = new Date('2026-12-25T12:00:00Z')

const setup = ({ accountRow = true, exists = true, stored = true } = {}) => {
  const steps: string[] = []
  const deps = {
    audit: vi.fn(async (_username: string, _message: string, _details?: Record<string, unknown>) => {}),
    carryOver: vi.fn(async (_from: string, _to: string) => {
      steps.push('carryOver')
    }),
    createToken: vi.fn((username: string, _options: TokenOptions) => `session-for-${username}`),
    hasAccountRow: vi.fn(async (_username: string) => accountRow),
    now: () => NOW,
    sessionsEnded: vi.fn((_username: string, _at: Date) => {
      steps.push('sessionsEnded')
    }),
    setSessionsValidFrom: vi.fn(async (_username: string, _at: Date) => {
      steps.push('setSessionsValidFrom')
      return stored
    }),
    userExists: vi.fn(async (_username: string) => exists),
  }
  return { deps, revocation: createSessionRevocation(deps), steps }
}

describe('endSessions', () => {
  test('refuses older tokens in this process before it stores the time', async () => {
    const { deps, steps } = setup()
    expect(await endSessions(deps, 'alice')).toBe(NOW)
    expect(steps).toEqual(['sessionsEnded', 'setSessionsValidFrom'])
    expect(deps.sessionsEnded).toHaveBeenCalledWith('alice', NOW)
    expect(deps.setSessionsValidFrom).toHaveBeenCalledWith('alice', NOW)
  })

  test('rejects when the time could not be stored', async () => {
    await expect(endSessions(setup({ stored: false }).deps, 'alice')).rejects.toThrow('No account row')
  })
})

describe('signOutEverywhere', () => {
  test('ends the sessions and answers a renewable token issued just after', async () => {
    const { deps, revocation, steps } = setup()
    expect(await revocation.signOutEverywhere('alice', () => true, 'asking-token')).toEqual({
      ok: true,
      token: 'session-for-alice',
    })
    expect(steps).toEqual(['sessionsEnded', 'setSessionsValidFrom', 'carryOver'])
    expect(deps.carryOver).toHaveBeenCalledExactlyOnceWith('asking-token', 'session-for-alice')
    expect(deps.createToken).toHaveBeenCalledWith('alice', {
      issuedAt: new Date(NOW.getTime() + 1),
      renewable: true,
    })
    expect(deps.audit).toHaveBeenCalledExactlyOnceWith('alice', 'Signed out everywhere; other sessions ended')
  })

  test('ends nothing for an account without a row', async () => {
    const { deps, revocation, steps } = setup({ accountRow: false })
    expect(await revocation.signOutEverywhere('alice', () => true, 'asking-token')).toEqual({
      error: 'no_account',
      ok: false,
    })
    expect(steps).toEqual([])
    expect(deps.createToken).not.toHaveBeenCalled()
  })
})

describe('signOutEverywhere of a session ended meanwhile', () => {
  test('ends nothing, the session being checked after the account lookup', async () => {
    const { deps, revocation, steps } = setup()
    let signedIn = true
    deps.hasAccountRow.mockImplementation(async () => {
      signedIn = false
      return true
    })
    expect(await revocation.signOutEverywhere('alice', () => signedIn, 'asking-token')).toEqual({
      error: 'signed_out',
      ok: false,
    })
    expect(steps).toEqual([])
    expect(deps.createToken).not.toHaveBeenCalled()
    expect(deps.audit).not.toHaveBeenCalled()
  })
})

describe('signOutUser', () => {
  test("ends the user's sessions, audited on the user and the admin, and hands out no token", async () => {
    const { deps, revocation } = setup()
    expect(await revocation.signOutUser('alice', 'root')).toEqual({ ok: true })
    expect(deps.sessionsEnded).toHaveBeenCalledExactlyOnceWith('alice', NOW)
    expect(deps.createToken).not.toHaveBeenCalled()
    expect(deps.carryOver).not.toHaveBeenCalled()
    expect(deps.audit.mock.calls).toEqual([
      ['alice', 'Signed out everywhere by an admin; every session ended'],
      ['root', 'Signed a user out everywhere', { username: 'alice' }],
    ])
  })

  test('audits an admin signing themself out once', async () => {
    const { deps, revocation } = setup()
    await revocation.signOutUser('root', 'root')
    expect(deps.audit).toHaveBeenCalledTimes(1)
  })

  test.each([
    [{ exists: false }, 'not_found'],
    [{ accountRow: false }, 'no_account'],
  ])('%o ends nothing: %s', async (options, error) => {
    const { deps, revocation, steps } = setup(options)
    expect(await revocation.signOutUser('alice', 'root')).toEqual({ error, ok: false })
    expect(steps).toEqual([])
    expect(deps.audit).not.toHaveBeenCalled()
  })
})
