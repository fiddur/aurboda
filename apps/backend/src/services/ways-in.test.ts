import { afterEach, beforeEach, describe, expect, test, vi } from 'vitest'

import { createWaysIn, SIGNED_OUT_ERROR, WAYS_IN_BUSY_ERROR } from './ways-in.ts'

const flush = () => vi.advanceTimersByTimeAsync(0)

const setup = () => {
  const ended = new Set<string>()
  const steps: string[] = []
  const error = vi.fn((_message: string) => {})
  const waysIn = createWaysIn({
    auth: {
      getUsernameFromToken: (token) => {
        if (ended.has(token)) throw new Error('unauthenticated')
        return 'alice'
      },
    },
    log: { error },
  })
  const held = (name: string) => {
    const gate = Promise.withResolvers<void>()
    return {
      release: gate.resolve,
      run: async () => {
        steps.push(`${name} starts`)
        await gate.promise
        steps.push(`${name} ends`)
        return name
      },
    }
  }
  const step = (name: string) => async () => void steps.push(name)
  return { ended, error, held, step, steps, waysIn }
}

describe('createWaysIn', () => {
  beforeEach(() => {
    vi.useFakeTimers()
  })
  afterEach(() => {
    vi.useRealTimers()
  })

  test("runs one change at a time for an account, and another account's meanwhile", async () => {
    const { held, step, steps, waysIn } = setup()
    const first = held('first')
    const running = waysIn.changeSignedIn('alice', 'a', first.run)
    const waiting = [
      waysIn.changeSignedIn('alice', 'a', step('second')),
      waysIn.changeSignedIn('alice', 'a', step('third')),
      waysIn.changeSignedIn('bob', 'b', step('of bob')),
    ]
    await flush()
    expect(steps).toEqual(['first starts', 'of bob'])

    first.release()
    expect(await running).toBe('first')
    await Promise.all(waiting)
    expect(steps).toEqual(['first starts', 'of bob', 'first ends', 'second', 'third'])
    expect(vi.getTimerCount()).toBe(0)
  })

  test('a change without a session runs next after the running one, though signed-in ones wait', async () => {
    const { held, step, steps, waysIn } = setup()
    const first = held('first')
    const running = waysIn.changeSignedIn('alice', 'a', first.run)
    await flush()
    const waiting = [
      waysIn.changeSignedIn('alice', 'a', step('second')),
      waysIn.changeSignedIn('alice', 'another session', step('third')),
      waysIn.change('alice', step('reset')),
    ]
    await flush()
    expect(steps).toEqual(['first starts'])

    first.release()
    await Promise.all([running, ...waiting])
    expect(steps).toEqual(['first starts', 'first ends', 'reset', 'second', 'third'])
  })

  test('refuses a change whose session was ended while it waited, without running it', async () => {
    const { ended, held, step, steps, waysIn } = setup()
    const first = held('first')
    const running = waysIn.change('alice', first.run)
    const refused = expect(waysIn.changeSignedIn('alice', 'a', step('second'))).rejects.toMatchObject({
      message: SIGNED_OUT_ERROR,
      status: 401,
    })
    const other = waysIn.changeSignedIn('alice', 'another session', step('third'))
    await flush()

    ended.add('a')
    first.release()
    await Promise.all([running, refused, other])
    expect(steps).toEqual(['first starts', 'first ends', 'third'])
  })

  test.each(['change', 'changeSignedIn'] as const)(
    'a %s gives up after ten seconds and never runs, also not when the running one ends',
    async (kind) => {
      const { held, step, steps, waysIn } = setup()
      const first = held('first')
      const running = waysIn.changeSignedIn('alice', 'a', first.run)
      await flush()
      const late = step('second')
      const gaveUp = vi.fn()
      const second =
        kind === 'change' ? waysIn.change('alice', late) : waysIn.changeSignedIn('alice', 'a', late)
      second.catch(gaveUp)

      await vi.advanceTimersByTimeAsync(9_999)
      expect(gaveUp).not.toHaveBeenCalled()
      await vi.advanceTimersByTimeAsync(1)
      expect(gaveUp).toHaveBeenCalledExactlyOnceWith(
        expect.objectContaining({ message: WAYS_IN_BUSY_ERROR, status: 503 }),
      )

      first.release()
      await running
      await waysIn.changeSignedIn('alice', 'a', step('third'))
      expect(steps).toEqual(['first starts', 'first ends', 'third'])
    },
  )

  test('a change that never ends lets the next one start after a minute, and logs only whose it is', async () => {
    const { error, step, steps, waysIn } = setup()
    void waysIn.changeSignedIn('alice', 'secret-token', () => new Promise<never>(() => {}))
    await vi.advanceTimersByTimeAsync(55_000)
    const next = waysIn.changeSignedIn('alice', 'secret-token', step('next'))
    await vi.advanceTimersByTimeAsync(4_999)
    expect(steps).toEqual([])
    expect(error).not.toHaveBeenCalled()

    await vi.advanceTimersByTimeAsync(1)
    expect(steps).toEqual(['next'])
    await next
    expect(error.mock.calls).toEqual([
      ['⚠️ A change to how alice signs in is not done after a minute: the next one may start'],
    ])
  })

  test('a change that fails rejects its own caller only', async () => {
    const { error, step, steps, waysIn } = setup()
    const failed = expect(
      waysIn.changeSignedIn('alice', 'a', async () => {
        throw new Error('role locked')
      }),
    ).rejects.toThrow('role locked')
    const next = waysIn.changeSignedIn('alice', 'a', step('next'))
    await Promise.all([failed, next])
    expect(steps).toEqual(['next'])
    expect(error).not.toHaveBeenCalled()
    expect(vi.getTimerCount()).toBe(0)
  })
})
