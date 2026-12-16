import { describe, expect, test } from 'vitest'

import { createInFlightWork } from './in-flight.ts'

const deferred = <T>() => {
  let resolve!: (value: T) => void
  let reject!: (error: unknown) => void
  const promise = new Promise<T>((res, rej) => {
    resolve = res
    reject = rej
  })
  return { promise, reject, resolve }
}

const flush = () => new Promise<void>((resolve) => setImmediate(resolve))

/** Timers that fire only when the test says so, and record what is pending. */
const manualClock = () => {
  const budgets: { ms: number; expire: () => void; cancelled: boolean }[] = []
  const keeps: { ms: number; drop: () => void; cancelled: boolean }[] = []
  return {
    budgets,
    keeps,
    later: (ms: number, drop: () => void) => {
      const keep = { cancelled: false, drop, ms }
      keeps.push(keep)
      return () => {
        keep.cancelled = true
      }
    },
    timer: (ms: number) => {
      const { promise, resolve } = deferred<false>()
      const budget = { cancelled: false, expire: () => resolve(false), ms }
      budgets.push(budget)
      return {
        cancel: () => {
          budget.cancelled = true
        },
        expired: promise,
      }
    },
  }
}

const setup = () => {
  const clock = manualClock()
  const work = createInFlightWork<string>({
    answerWithinMs: 25,
    keepMs: 600,
    later: clock.later,
    timer: clock.timer,
  })
  return { clock, work }
}

describe('createInFlightWork', () => {
  test('a second join while the work runs does not start it again; both get the value', async () => {
    const { clock, work } = setup()
    const gate = deferred<string>()
    let starts = 0
    const start = () => {
      starts++
      return gate.promise
    }

    const first = work.join('a', start)
    const second = work.join('a', start)
    gate.resolve('done')

    expect(await first).toEqual({ done: true, value: 'done' })
    expect(await second).toEqual({ done: true, value: 'done' })
    expect(starts).toBe(1)
    expect(clock.budgets.map((b) => [b.ms, b.cancelled])).toEqual([
      [25, true],
      [25, true],
    ])
    expect(clock.keeps).toEqual([])
  })

  test('once taken, the next join starts the work anew', async () => {
    const { work } = setup()
    let starts = 0
    const start = async () => `run ${++starts}`

    expect(await work.join('a', start)).toEqual({ done: true, value: 'run 1' })
    expect(await work.join('a', start)).toEqual({ done: true, value: 'run 2' })
  })

  test('a call whose budget runs out answers not done; the work goes on and a later call takes it', async () => {
    const { clock, work } = setup()
    const gate = deferred<string>()
    let starts = 0
    const start = () => {
      starts++
      return gate.promise
    }

    const first = work.join('a', start)
    await flush()
    clock.budgets[0].expire()
    expect(await first).toEqual({ done: false })

    gate.resolve('done')
    await flush()
    expect(clock.keeps.map((k) => [k.ms, k.cancelled])).toEqual([[600, false]])

    expect(await work.join('a', start)).toEqual({ done: true, value: 'done' })
    expect(starts).toBe(1)
    expect(clock.keeps[0].cancelled).toBe(true)
  })

  test('an outcome nobody takes is dropped after the keep time, and the work starts anew', async () => {
    const { clock, work } = setup()
    const gate = deferred<string>()
    let starts = 0
    const start = () => {
      starts++
      return starts === 1 ? gate.promise : Promise.resolve('again')
    }

    const first = work.join('a', start)
    await flush()
    clock.budgets[0].expire()
    await first
    gate.resolve('done')
    await flush()
    clock.keeps[0].drop()

    expect(await work.join('a', start)).toEqual({ done: true, value: 'again' })
    expect(starts).toBe(2)
  })

  test('a failure is thrown to the call that takes it, also after being kept, never unhandled', async () => {
    const { clock, work } = setup()
    const gate = deferred<string>()
    const start = () => gate.promise

    const first = work.join('a', start)
    await flush()
    clock.budgets[0].expire()
    await first
    gate.reject(new Error('broken'))
    await flush()

    await expect(work.join('a', start)).rejects.toThrow('broken')
    await expect(work.join('a', async () => 'fresh')).resolves.toEqual({ done: true, value: 'fresh' })
  })

  test('a failure while waiting is thrown to every waiter', async () => {
    const { work } = setup()
    const gate = deferred<string>()

    const first = work.join('a', () => gate.promise)
    const second = work.join('a', () => gate.promise)
    gate.reject(new Error('broken'))

    await expect(first).rejects.toThrow('broken')
    await expect(second).rejects.toThrow('broken')
  })

  test('a start that throws at once is a failure too', async () => {
    const { work } = setup()

    await expect(
      work.join('a', () => {
        throw new Error('at once')
      }),
    ).rejects.toThrow('at once')
  })

  test('different keys do not share work', async () => {
    const { work } = setup()

    const [a, b] = await Promise.all([work.join('a', async () => 'A'), work.join('b', async () => 'B')])

    expect(a).toEqual({ done: true, value: 'A' })
    expect(b).toEqual({ done: true, value: 'B' })
  })

  test('the default timers answer and do not keep the process alive', async () => {
    const work = createInFlightWork<string>({ answerWithinMs: 5, keepMs: 10 })
    const gate = deferred<string>()

    expect(await work.join('a', () => gate.promise)).toEqual({ done: false })
    gate.resolve('late')
    await flush()
    expect(await work.join('a', async () => 'fresh')).toEqual({ done: true, value: 'late' })
  })
})
