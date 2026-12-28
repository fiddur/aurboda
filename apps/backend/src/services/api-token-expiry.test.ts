import { describe, expect, test, vi } from 'vitest'

import type { ExpiringApiToken } from './central-api-tokens.ts'

import {
  type ApiTokenExpiryDeps,
  apiTokenExpiringKey,
  apiTokenExpiringNotice,
  clearApiTokenNotice,
  runApiTokenExpiry,
} from './api-token-expiry.ts'

const DAY_MS = 86_400_000
const now = new Date('2027-06-01T12:00:00.000Z')
const inDays = (days: number) => new Date(now.getTime() + days * DAY_MS)

const phone: ExpiringApiToken = {
  expires_at: inDays(2.5),
  id: '00000000-0000-4000-8000-000000000001',
  name: 'OwnTracks on my phone',
  username: 'alice',
}
const script: ExpiringApiToken = {
  expires_at: inDays(1.5),
  id: '00000000-0000-4000-8000-000000000002',
  name: 'Script',
  username: 'bob',
}

const setup = (overrides: Partial<ApiTokenExpiryDeps> = {}, tokens = [phone, script]) => {
  const listExpiringApiTokens = vi.fn(async () => tokens)
  const deleteApiTokensExpiredBefore = vi.fn(async (_date: Date) => 0)
  const findApiTokenExpiry = vi.fn<ApiTokenExpiryDeps['centralDb']['findApiTokenExpiry']>(async (id) =>
    tokens.find((token) => token.id === id),
  )
  const raiseBestEffort = vi.fn<ApiTokenExpiryDeps['raiseBestEffort']>(async () => {})
  const clearNotice = vi.fn<ApiTokenExpiryDeps['clearNotice']>(async () => {})
  const log = { error: vi.fn(), info: vi.fn() }
  const deps: ApiTokenExpiryDeps = {
    centralDb: { deleteApiTokensExpiredBefore, findApiTokenExpiry, listExpiringApiTokens },
    clearNotice,
    isDeletedUser: () => false,
    log,
    now: () => now,
    raiseBestEffort,
    ...overrides,
  }
  return {
    clearNotice,
    deleteApiTokensExpiredBefore,
    deps,
    findApiTokenExpiry,
    listExpiringApiTokens,
    log,
    raiseBestEffort,
  }
}

describe('runApiTokenExpiry', () => {
  test('raises one notice per token, with its name, link and key', async () => {
    const { clearNotice, deps, listExpiringApiTokens, raiseBestEffort } = setup()
    await runApiTokenExpiry(deps)

    expect(clearNotice).not.toHaveBeenCalled()
    expect(listExpiringApiTokens.mock.calls).toEqual([
      [{ before: inDays(3), minLifetimeMs: 3 * DAY_MS, now, usedSince: inDays(-30) }],
    ])
    expect(raiseBestEffort.mock.calls).toEqual([
      [
        'alice',
        {
          body: 'It stops working on 2027-06-04 at 00:00 (UTC). Give it a later expiry, or replace it, in Settings.',
          data: { expires_at: '2027-06-04T00:00:00.000Z', token_id: phone.id },
          dedupe_key: `api_token_expiring:${phone.id}:2027-06-04T00:00:00.000Z`,
          link: '/settings#api-tokens',
          title: 'Your API token "OwnTracks on my phone" expires in 3 days',
          type: 'api_token_expiring',
        },
      ],
      ['bob', expect.objectContaining({ title: 'Your API token "Script" expires in 2 days' })],
    ])
  })

  test.each<[string, { expires_at: Date | null } | undefined]>([
    ['renewed', { expires_at: inDays(90) }],
    ['given no expiry', { expires_at: null }],
    ['revoked', undefined],
  ])('takes back the notice of a token %s after it was listed', async (_name, current) => {
    const { clearNotice, deps, findApiTokenExpiry, raiseBestEffort } = setup()
    findApiTokenExpiry.mockResolvedValueOnce(current)
    await runApiTokenExpiry(deps)
    expect(raiseBestEffort).toHaveBeenCalledTimes(2)
    expect(clearNotice.mock.calls).toEqual([['alice', phone.id, '2027-06-04T00:00:00.000Z']])
    expect(raiseBestEffort.mock.invocationCallOrder[0]).toBeLessThan(
      findApiTokenExpiry.mock.invocationCallOrder[0]!,
    )
  })

  test('skips a deleted user', async () => {
    const { deps, raiseBestEffort } = setup({ isDeletedUser: (user) => user === 'alice' })
    await runApiTokenExpiry(deps)
    expect(raiseBestEffort.mock.calls.map(([user]) => user)).toEqual(['bob'])
  })

  test('a failing notice stops neither the other notices nor the removal', async () => {
    const { deleteApiTokensExpiredBefore, deps, log, raiseBestEffort } = setup()
    raiseBestEffort.mockRejectedValueOnce(new Error('no database'))
    await runApiTokenExpiry(deps)
    expect(raiseBestEffort.mock.calls.map(([user]) => user)).toEqual(['alice', 'bob'])
    expect(deleteApiTokensExpiredBefore).toHaveBeenCalledTimes(1)
    expect(log.error).toHaveBeenCalledTimes(1)
  })

  test('failing to list the tokens does not stop the removal', async () => {
    const { deleteApiTokensExpiredBefore, deps, listExpiringApiTokens, log } = setup()
    listExpiringApiTokens.mockRejectedValueOnce(new Error('central database gone'))
    await runApiTokenExpiry(deps)
    expect(deleteApiTokensExpiredBefore).toHaveBeenCalledTimes(1)
    expect(log.error).toHaveBeenCalledTimes(1)
  })

  test('a failing removal does not stop the notices', async () => {
    const { deleteApiTokensExpiredBefore, deps, log, raiseBestEffort } = setup()
    deleteApiTokensExpiredBefore.mockRejectedValueOnce(new Error('central database gone'))
    await runApiTokenExpiry(deps)
    expect(raiseBestEffort).toHaveBeenCalledTimes(2)
    expect(log.error).toHaveBeenCalledTimes(1)
  })

  test('removes at 30 days, by the injected clock', async () => {
    const { deleteApiTokensExpiredBefore, deps, log } = setup()
    deleteApiTokensExpiredBefore.mockResolvedValueOnce(4)
    await runApiTokenExpiry(deps)
    await runApiTokenExpiry({ ...deps, now: () => inDays(1) })
    expect(deleteApiTokensExpiredBefore.mock.calls).toEqual([[inDays(-30)], [inDays(-29)]])
    expect(log.info.mock.calls).toEqual([['🧹 Removed 4 long-expired API token(s)']])
  })
})

describe('apiTokenExpiringNotice', () => {
  test.each([
    ['3 days', 3, 'in 3 days'],
    ['2 days and a ms', 2 + 1 / DAY_MS, 'in 3 days'],
    ['2 days', 2, 'in 2 days'],
    ['a day', 1, 'within a day'],
    ['5 hours', 5 / 24, 'within a day'],
  ])('says how long is left at %s', (_name, days, expected) => {
    const { title } = apiTokenExpiringNotice({ ...phone, expires_at: inDays(days) }, now)
    expect(title).toBe(`Your API token "OwnTracks on my phone" expires ${expected}`)
  })

  test('says to the minute when the token stops working', () => {
    const { body } = apiTokenExpiringNotice(
      { ...phone, expires_at: new Date('2027-06-03T21:59:59.999Z') },
      now,
    )
    expect(body).toContain('It stops working on 2027-06-03 at 21:59 (UTC).')
  })

  test('holds no token or hash, whatever the row carries', () => {
    const row = { ...phone, scopes: ['source:owntracks'], token: 'aur_pat_secret', token_hash: 'v2:abcdef' }
    const said = JSON.stringify(apiTokenExpiringNotice(row, now))
    for (const secret of ['aur_pat_', 'secret', 'v2:', 'hash']) expect(said).not.toContain(secret)
  })

  test('a token whose expiry is moved has a new key, and another token another one', () => {
    const keys = [
      apiTokenExpiringNotice(phone, now),
      apiTokenExpiringNotice({ ...phone, expires_at: inDays(2.6) }, now),
      apiTokenExpiringNotice({ ...phone, id: script.id }, now),
    ].map(({ dedupe_key }) => dedupe_key)
    expect(new Set(keys).size).toBe(3)
  })
})

describe('clearApiTokenNotice', () => {
  test('marks the old notice read and releases its key, and does nothing for a token that never expired', async () => {
    const reviseBestEffort = vi.fn(async () => {})
    const clear = clearApiTokenNotice({ reviseBestEffort })
    await clear('alice', phone.id, null)
    expect(reviseBestEffort).not.toHaveBeenCalled()

    await clear('alice', phone.id, phone.expires_at.toISOString())
    expect(reviseBestEffort.mock.calls).toEqual([
      ['alice', apiTokenExpiringNotice(phone, now).dedupe_key, { mark_read: true, release_dedupe_key: true }],
    ])
    expect(apiTokenExpiringNotice(phone, now).dedupe_key).toBe(
      apiTokenExpiringKey(phone.id, phone.expires_at.toISOString()),
    )
  })
})
