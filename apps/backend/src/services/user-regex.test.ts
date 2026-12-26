import { Worker } from 'node:worker_threads'
import { describe, expect, test } from 'vitest'

import { createUserRegexRunner } from './user-regex.ts'

const plain = (source: string, flags = '') => ({ flags, source })

const SLOW = plain('(a+)+$')
const SLOW_INPUT = `${'a'.repeat(40)}!`

const countingWorkers = () => {
  const workers: Worker[] = []
  const exits: Promise<void>[] = []
  const startWorker = () => {
    const worker = new Worker(new URL('./user-regex-worker.ts', import.meta.url))
    workers.push(worker)
    exits.push(new Promise((resolve) => worker.once('exit', () => resolve())))
    return worker
  }
  return { exits, startWorker, workers }
}

describe('matchRecords', () => {
  const runner = createUserRegexRunner({ baseMs: 300 })

  test('answers the matching patterns of each record, over all its fields', async () => {
    const { failed, matches } = await runner.matchRecords(
      'user',
      [plain('code'), plain('^git', 'im'), plain('CODE')],
      [['vscode', 'x'], ['firefox', 'first\nGitHub'], ['other'], ['xcode', 'git']],
    )

    expect(matches).toEqual([[0], [1], [], [0, 1]])
    expect(failed.size).toBe(0)
  })

  test('has nothing to do without patterns or records', async () => {
    expect((await runner.matchRecords('user', [], [['a'], ['b']])).matches).toEqual([[], []])
    expect((await runner.matchRecords('user', [plain('a')], [])).matches).toEqual([])
  })

  test('an invalid pattern matches nothing and leaves the others alone', async () => {
    const { failed, matches } = await runner.matchRecords(
      'user',
      [plain('a'), plain('('), plain('b')],
      [['ab'], ['(']],
    )

    expect(matches).toEqual([[0, 2], []])
    expect([...failed]).toEqual([[1, 'invalid']])
  })

  test('a pattern that takes too long fails alone, without holding up the event loop', async () => {
    let ticks = 0
    const interval = setInterval(() => ticks++, 10)
    const started = performance.now()

    const { failed, matches } = await runner.matchRecords(
      'user',
      [plain('a'), SLOW, plain('!'), plain('[')],
      [[SLOW_INPUT], ['b!']],
    )
    clearInterval(interval)

    expect(matches).toEqual([[0, 2], [2]])
    expect([...failed]).toEqual([
      [1, 'timeout'],
      [3, 'invalid'],
    ])
    expect(performance.now() - started).toBeLessThan(5000)
    expect(ticks).toBeGreaterThan(10)

    expect((await runner.matchRecords('user', [plain('b')], [['b']])).matches).toEqual([[0]])
  })

  test('a slow pattern on its own is not run twice', async () => {
    const { startWorker, workers } = countingWorkers()
    const { failed, matches } = await createUserRegexRunner({ baseMs: 200, startWorker }).matchRecords(
      'user',
      [SLOW],
      [[SLOW_INPUT]],
    )

    expect(matches).toEqual([[]])
    expect([...failed]).toEqual([[0, 'timeout']])
    expect(workers).toHaveLength(1)
  })

  test('stops trying patterns one by one once that has taken too long', async () => {
    const { startWorker, workers } = countingWorkers()
    let clock = 0
    const hurried = createUserRegexRunner({ baseMs: 200, now: () => (clock += 20_000), startWorker })

    const { failed } = await hurried.matchRecords('user', [plain('a'), SLOW, plain('b')], [[SLOW_INPUT]])

    expect([...failed.keys()]).toEqual([0, 1, 2])
    // All together, then at once all together again.
    expect(workers).toHaveLength(2)
  })

  test('isolates at most three slow patterns, then runs the rest together, and remembers them all', async () => {
    const { startWorker, workers } = countingWorkers()
    const counted = createUserRegexRunner({ baseMs: 200, startWorker })
    const slow = Array.from({ length: 6 }, (_, i) => plain(`(a+)+$|x${i}`))
    const job = (user = 'user') =>
      counted.matchRecords(user, [plain('a'), ...slow, plain('!')], [[SLOW_INPUT], ['b!']])
    const allButTheFirst = [1, 2, 3, 4, 5, 6, 7].map((i) => [i, 'timeout'])

    const first = await job()
    expect(first.matches).toEqual([[0], []])
    expect([...first.failed]).toEqual(allButTheFirst)
    // Each time limit used up costs its worker: all together, three alone, the rest together.
    expect(workers).toHaveLength(5)

    const second = await job()
    expect(second.matches).toEqual([[0], []])
    expect([...second.failed]).toEqual(allButTheFirst)
    await job()
    // One worker for the pattern still run, never stopped.
    expect(workers).toHaveLength(6)

    await job('other user')
    expect(workers).toHaveLength(10)
  })

  test('the patterns left after three time-outs are answered when they are not slow', async () => {
    const slow = Array.from({ length: 3 }, (_, i) => plain(`(a+)+$|y${i}`))
    const { failed, matches } = await runner.matchRecords(
      'user',
      [...slow, plain('b'), plain('('), plain('!')],
      [[SLOW_INPUT], ['b!']],
    )

    expect(matches).toEqual([[5], [3, 5]])
    expect([...failed]).toEqual([
      [0, 'timeout'],
      [1, 'timeout'],
      [2, 'timeout'],
      [4, 'invalid'],
    ])
  })

  test('tries a slow pattern again after ten minutes', async () => {
    let at = 0
    const { startWorker, workers } = countingWorkers()
    const clocked = createUserRegexRunner({ baseMs: 200, now: () => at, startWorker })
    const job = (input: string) => clocked.matchRecords('user', [SLOW], [[input]])
    await job(SLOW_INPUT)

    at = 10 * 60_000 - 1
    expect([...(await job('a')).failed]).toEqual([[0, 'timeout']])
    expect(workers).toHaveLength(1)

    at = 10 * 60_000
    expect(await job('a')).toEqual({ failed: new Map(), matches: [[0]] })
    expect(workers).toHaveLength(2)
  })

  test('a reply that was in time counts, even when this thread was too busy to read it', async () => {
    const limited = createUserRegexRunner({ baseMs: 200 })
    const job = () => limited.matchRecords('user', [plain('a')], [['a']])
    await job()

    const reply = job()
    await new Promise((resolve) => setImmediate(resolve))
    const until = performance.now() + 400
    while (performance.now() < until);
    const { failed, matches } = await reply

    expect(matches).toEqual([[0]])
    expect(failed.size).toBe(0)
  })

  test('reads no more than the first 16384 characters of a field', async () => {
    const { matches } = await runner.matchRecords(
      'user',
      [plain('x')],
      [[`${'a'.repeat(16_383)}x`], [`${'a'.repeat(16_384)}x`]],
    )

    expect(matches).toEqual([[0], []])
  })

  test("runs one user's jobs in order and another user's beside them", async () => {
    const order: string[] = []
    const done = (name: string) => () => order.push(name)

    await Promise.all([
      runner.matchRecords('slow user', [SLOW], [[SLOW_INPUT]]).then(done('slow')),
      runner.matchRecords('slow user', [plain('a')], [['a']]).then(done('after slow')),
      runner.matchRecords('other user', [plain('a')], [['a']]).then(done('other')),
    ])

    expect(order).toEqual(['other', 'slow', 'after slow'])
  })
})

describe('stripMatches', () => {
  const runner = createUserRegexRunner({ baseMs: 300 })

  test('removes every match, in unicode mode when asked', async () => {
    expect(
      await runner.stripMatches('user', plain('\\p{Lu}|\\[hd\\]', 'gu'), ['aÅb [hd]c[hd]', 'plain']),
    ).toEqual({ strings: ['ab c', 'plain'] })
    expect(await runner.stripMatches('user', plain('\\[hd\\]', 'giu'), ['a [HD]b [hd]'])).toEqual({
      strings: ['a b '],
    })
  })

  test('answers the strings unchanged when the pattern fails', async () => {
    expect(await runner.stripMatches('user', plain('(', 'giu'), ['a('])).toEqual({
      failed: 'invalid',
      strings: ['a('],
    })
    expect(await runner.stripMatches('user', plain('(a+)+$', 'giu'), [SLOW_INPUT])).toEqual({
      failed: 'timeout',
      strings: [SLOW_INPUT],
    })
  })
})

test('stripMatches remembers a slow pattern', async () => {
  const { startWorker, workers } = countingWorkers()
  const runner = createUserRegexRunner({ baseMs: 200, startWorker })
  const strip = (input: string) => runner.stripMatches('user', plain(SLOW.source, 'giu'), [input])
  await strip(SLOW_INPUT)

  expect(await strip('a')).toEqual({ failed: 'timeout', strings: ['a'] })
  expect(workers).toHaveLength(1)
})

describe('the workers', () => {
  test('are reused, at most two at a time, and stop when idle', async () => {
    const { exits, startWorker, workers } = countingWorkers()
    const runner = createUserRegexRunner({ idleMs: 100, startWorker })
    const job = (user: string) => runner.matchRecords(user, [plain('a')], [['a']])

    await Promise.all(['a', 'b', 'c', 'd'].map(job))
    expect(workers).toHaveLength(2)

    // Listened for from the start: on a slow machine one worker has idled out before the other is done.
    await Promise.all(exits)
    expect((await job('a')).matches).toEqual([[0]])
    expect(workers).toHaveLength(3)
  })

  test('that cannot run reject the job, and the next one gets a new worker', async () => {
    const { startWorker } = countingWorkers()
    const broken = () => new Worker('throw new Error("broken")', { eval: true })
    const starts = [broken, startWorker]
    const runner = createUserRegexRunner({ startWorker: () => starts.shift()!() })
    const job = () => runner.matchRecords('user', [plain('a')], [['a']])

    await expect(job()).rejects.toThrow('broken')
    expect((await job()).matches).toEqual([[0]])
  })
})
