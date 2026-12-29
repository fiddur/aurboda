import { describe, expect, test, vi } from 'vitest'

import type { MailMessage } from './email-templates.ts'
import type { RaiseNotificationInput } from './notifications.ts'

import { createMemoryConfirmationStore } from '../test/confirmations.ts'
import { createConfirmationWait } from './confirmation-wait.ts'
import { createTokenBucketLimiter, RATE_LIMITS } from './rate-limit.ts'
import { hashSessionToken } from './session-confirmations.ts'

const T0 = Date.UTC(2026, 11, 29, 10, 53, 20)
const MINUTE = 60_000
const DAY = 24 * 60 * MINUTE

const setup = () => {
  const clock = { now: T0 }
  const { rows, store } = createMemoryConfirmationStore()
  const deps = {
    audit: vi.fn(async (_username: string, _message: string, _details: Record<string, unknown>) => {}),
    log: { error: vi.fn() },
    raise: vi.fn(async (_username: string, _notice: RaiseNotificationInput): Promise<object | null> => ({})),
    sendAccountEmail: vi.fn(
      async (_username: string, _message: MailMessage, _kind?: string) => 'sent' as const,
    ),
  }
  const { start } = createConfirmationWait({
    ...deps,
    limiter: createTokenBucketLimiter(RATE_LIMITS.confirmation_waits, () => clock.now),
    now: () => new Date(clock.now),
    raise: deps.raise as never,
    store,
  })
  const waitOf = (token: string) => rows.get(hashSessionToken(token)) ?? null
  /** What was done for one start, by who was told. */
  const told = () => [deps.raise, deps.sendAccountEmail, deps.audit].map(({ mock }) => mock.calls.length)
  return { ...deps, clock, rows, start, store, told, waitOf }
}

const settled = () => new Promise((resolve) => setTimeout(resolve))

describe('starting a wait', () => {
  test('stores three days and three more for this session, and tells the account in every way', async () => {
    const { audit, raise, sendAccountEmail, start, waitOf } = setup()
    expect(await start('alice', 'token-a')).toEqual({ ok: true })
    await settled()

    expect(waitOf('token-a')).toEqual({
      confirmed_from: new Date(T0 + 3 * DAY),
      confirmed_until: new Date(T0 + 6 * DAY),
      token_hash: hashSessionToken('token-a'),
      username: 'alice',
    })
    expect(raise).toHaveBeenCalledExactlyOnceWith('alice', {
      body: 'A device that is logged in to your account asked to make important changes without your password, passkey or sign-in provider. It can from 2027-01-01 at 10:53 (UTC). If this was you, just wait. If not, choose Sign out everywhere in Settings.',
      dedupe_key: 'confirm_wait:2027-01-01T10:53:20.000Z',
      link: '/settings#sessions',
      title: 'Someone wants to skip "Confirm it\'s you"',
      type: 'confirm_wait',
    })
    expect(sendAccountEmail).toHaveBeenCalledExactlyOnceWith('alice', expect.anything(), 'recovery_notice')
    expect(sendAccountEmail.mock.calls[0][1].text).toContain('from 2027-01-01 at 10:53 (UTC)')
    expect(audit).toHaveBeenCalledExactlyOnceWith('alice', 'Asked to go on without confirming', {
      from: '2027-01-01T10:53:20.000Z',
    })
  })

  test('puts no token and no hash of one into what it tells or logs', async () => {
    const { audit, log, raise, sendAccountEmail, start } = setup()
    raise.mockRejectedValueOnce(new Error('database gone'))
    await expect(start('alice', 'token-a')).rejects.toThrow('database gone')
    sendAccountEmail.mockRejectedValueOnce(new Error('smtp down'))
    audit.mockRejectedValueOnce(new Error('database gone'))
    await start('alice', 'token-a')
    await settled()
    const said = [raise, sendAccountEmail, audit, log.error].flatMap(({ mock }) => mock.calls.flat())
    const text = said
      .map((part) => (part instanceof Error ? String(part.stack) : JSON.stringify(part)))
      .join()
    expect(log.error).toHaveBeenCalledTimes(2)
    expect(text).toContain('confirm_wait')
    expect(text).not.toContain('token-a')
    expect(text).not.toContain(hashSessionToken('token-a'))
  })

  test('again while it runs, or once it is over and counts, changes and tells nothing', async () => {
    const { clock, start, told, waitOf } = setup()
    await start('alice', 'token-a')
    const before = waitOf('token-a')
    for (const later of [MINUTE, 2 * DAY, 4 * DAY]) {
      clock.now = T0 + later
      for (let nth = 0; nth < 5; nth++) expect(await start('alice', 'token-a')).toEqual({ ok: true })
    }
    await settled()
    expect(waitOf('token-a')).toEqual(before)
    expect(told()).toEqual([1, 1, 1])
  })

  test('on a confirmed session does nothing', async () => {
    const { rows, start, store, told } = setup()
    const row = {
      confirmed_from: new Date(T0 - 10 * MINUTE),
      confirmed_until: new Date(T0 + 20 * MINUTE),
      token_hash: hashSessionToken('token-a'),
      username: 'alice',
    }
    await store.saveSessionConfirmation(row, new Date(T0))
    expect(await start('alice', 'token-a')).toEqual({ ok: true })
    await settled()
    expect([...rows.values()]).toEqual([row])
    expect(told()).toEqual([0, 0, 0])
  })

  test('starts a new one after the six days', async () => {
    const { clock, start, told, waitOf } = setup()
    await start('alice', 'token-a')
    clock.now = T0 + 6 * DAY
    await start('alice', 'token-a')
    await settled()
    expect(waitOf('token-a')?.confirmed_from).toEqual(new Date(T0 + 9 * DAY))
    expect(told()).toEqual([2, 2, 2])
  })

  test('of a second session is a wait of its own, with its own notice', async () => {
    const { clock, raise, start, waitOf } = setup()
    await start('alice', 'token-a')
    clock.now += MINUTE
    await start('alice', 'token-b')
    expect(waitOf('token-a')?.confirmed_from).toEqual(new Date(T0 + 3 * DAY))
    expect(waitOf('token-b')?.confirmed_from).toEqual(new Date(T0 + 3 * DAY + MINUTE))
    const keys = raise.mock.calls.map(([, { dedupe_key }]) => dedupe_key)
    expect(new Set(keys).size).toBe(2)
  })

  test('the account is told before the wait is stored', async () => {
    const { raise, rows, start, store } = setup()
    const waits: number[] = []
    raise.mockImplementationOnce(async () => {
      waits.push(rows.size)
      return {}
    })
    vi.spyOn(store, 'startConfirmationWait')
    await start('alice', 'token-a')
    expect(waits).toEqual([0])
    expect(store.startConfirmationWait).toHaveBeenCalledTimes(1)
    expect(raise.mock.invocationCallOrder[0]).toBeLessThan(
      vi.mocked(store.startConfirmationWait).mock.invocationCallOrder[0],
    )
  })

  test('twice at once is one wait, told once, however long the telling takes', async () => {
    const { raise, rows, start, told } = setup()
    let stored: (row: object) => void = () => {}
    raise.mockReturnValueOnce(new Promise((resolve) => (stored = resolve)))
    const starts = [start('alice', 'token-a')]
    await vi.waitFor(() => expect(raise).toHaveBeenCalledTimes(1))
    starts.push(start('alice', 'token-a'))
    await settled()
    stored({})
    expect(await Promise.all(starts)).toEqual([{ ok: true }, { ok: true }])
    await settled()
    expect(told()).toEqual([1, 1, 1])
    expect(rows.size).toBe(1)
  })
})

describe('the limit of an account', () => {
  test('refuses the fourth start within an hour, untold, and takes one twenty minutes later', async () => {
    const { clock, start, told, waitOf } = setup()
    for (const token of ['a', 'b', 'c']) expect(await start('alice', token)).toEqual({ ok: true })
    expect(await start('alice', 'd')).toEqual({ ok: false, retry_after_seconds: 1200 })
    await settled()
    expect(waitOf('d')).toBeNull()
    expect(told()).toEqual([3, 3, 3])
    expect(await start('bob', 'e')).toEqual({ ok: true })

    clock.now += 20 * MINUTE
    expect(await start('alice', 'd')).toEqual({ ok: true })
  })

  test('is not used by asking about a running wait, which works also when it is used up', async () => {
    const { start } = setup()
    for (let nth = 0; nth < 10; nth++) await start('alice', 'a')
    for (const token of ['b', 'c']) expect(await start('alice', token)).toEqual({ ok: true })
    expect((await start('alice', 'd')).ok).toBe(false)
    expect(await start('alice', 'a')).toEqual({ ok: true })
  })

  test('is not used by a start whose notice failed, or that joined another', async () => {
    const { raise, start } = setup()
    raise.mockRejectedValueOnce(new Error('database gone'))
    await expect(start('alice', 'a')).rejects.toThrow('database gone')
    await Promise.all([start('alice', 'a'), start('alice', 'a')])
    for (const token of ['b', 'c']) expect(await start('alice', token)).toEqual({ ok: true })
    expect((await start('alice', 'd')).ok).toBe(false)
  })
})

describe('when something fails', () => {
  test.each([
    [
      'the notice throws',
      async () => {
        throw new Error('database gone')
      },
      'database gone',
    ],
    ['no notice was stored', async () => null, 'The notice of the wait was not stored'],
  ])('%s: there is no wait, and nothing else is told', async (_name, raised, message) => {
    const { raise, rows, start, told } = setup()
    raise.mockImplementationOnce(raised)
    await expect(start('alice', 'token-a')).rejects.toThrow(message)
    await settled()
    expect(rows.size).toBe(0)
    expect(told()).toEqual([1, 0, 0])
  })

  test('the wait is not stored: the start fails, counts towards the limit, and can be tried again', async () => {
    const { rows, start, store, told } = setup()
    vi.spyOn(store, 'startConfirmationWait').mockRejectedValueOnce(new Error('central database gone'))
    await expect(start('alice', 'token-a')).rejects.toThrow('central database gone')
    await settled()
    expect(rows.size).toBe(0)
    expect(told()).toEqual([1, 0, 0])
    for (const token of ['token-a', 'token-b']) expect(await start('alice', token)).toEqual({ ok: true })
    expect((await start('alice', 'token-c')).ok).toBe(false)
  })

  test('another process stored a wait of the session meanwhile: that one stays, and no mail is sent', async () => {
    const { raise, rows, start, told } = setup()
    const other = {
      confirmed_from: new Date(T0 + 3 * DAY),
      confirmed_until: new Date(T0 + 6 * DAY),
      token_hash: hashSessionToken('token-a'),
      username: 'alice',
    }
    raise.mockImplementationOnce(async () => rows.set(other.token_hash, other))
    expect(await start('alice', 'token-a')).toEqual({ ok: true })
    await settled()
    expect([...rows.values()]).toEqual([other])
    expect(told()).toEqual([1, 0, 0])
  })

  test('a mail or an audit entry that fails is logged, and the wait stays', async () => {
    const { audit, log, sendAccountEmail, start, waitOf } = setup()
    sendAccountEmail.mockImplementationOnce(() => {
      throw new Error('smtp down')
    })
    audit.mockRejectedValueOnce(new Error('database gone'))
    expect(await start('alice', 'token-a')).toEqual({ ok: true })
    await settled()
    expect(waitOf('token-a')).not.toBeNull()
    expect(log.error).toHaveBeenCalledTimes(2)
  })

  test('the answer does not wait for the mail', async () => {
    const { sendAccountEmail, start } = setup()
    sendAccountEmail.mockReturnValueOnce(new Promise(() => {}))
    expect(await start('alice', 'token-a')).toEqual({ ok: true })
  })
})
