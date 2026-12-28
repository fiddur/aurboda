import { serialize } from 'node:v8'
import { Worker } from 'node:worker_threads'
import { describe, expect, test } from 'vitest'

import { nextcloudIcs } from './feed.fixtures.ts'
import { parseCalendarFeed } from './feed.ts'
import { type CalendarFeedReaderOptions, createCalendarFeedReader } from './off-thread.ts'

const NOW = new Date('2025-06-01T00:00:00Z')

const oneOffs = (count: number): string =>
  [
    'BEGIN:VCALENDAR',
    ...Array.from(
      { length: count },
      (_, i) => `BEGIN:VEVENT\nUID:${i}\nDTSTART:20250116T100000Z\nSUMMARY:Event ${i}\nEND:VEVENT`,
    ),
    'END:VCALENDAR',
  ].join('\n')

const countingReader = (options: CalendarFeedReaderOptions = {}) => {
  const workers: Worker[] = []
  const startWorker = () => {
    const worker = new Worker(new URL('./feed-worker.ts', import.meta.url))
    workers.push(worker)
    return worker
  }
  return { read: createCalendarFeedReader({ startWorker, ...options }), workers }
}

describe('createCalendarFeedReader', () => {
  test('reads a feed in a worker, the same as inline', async () => {
    const { read, workers } = countingReader()
    const feed = await read(nextcloudIcs, NOW)

    expect(feed.events[0].start).toBeInstanceOf(Date)
    expect(feed).toEqual(parseCalendarFeed(nextcloudIcs, NOW))
    expect(workers).toHaveLength(1)
  })

  test('a feed that cannot be read rejects as it does inline, and the worker reads the next', async () => {
    const { read, workers } = countingReader()

    await expect(read('<html>Sign in</html>', NOW)).rejects.toThrow(
      'The URL did not return a calendar (no VCALENDAR found)',
    )
    expect((await read(oneOffs(1), NOW)).events).toHaveLength(1)
    expect(workers).toHaveLength(1)
  })

  test('gives up on a feed that takes too long, and reads the next in a new worker', async () => {
    const { read, workers } = countingReader({ limitMs: 250 })

    await expect(read(oneOffs(45_000), NOW)).rejects.toThrow(
      'The calendar takes too long or too much memory to read',
    )
    expect((await read(oneOffs(1), NOW)).events).toHaveLength(1)
    expect(workers).toHaveLength(2)
  })

  test('sends the text of a long series once, not with every occurrence', async () => {
    const { read } = countingReader()
    const series = (i: number) =>
      `BEGIN:VEVENT\nUID:${i}\nDTSTART:20100101T100000Z\nRRULE:FREQ=DAILY\nSUMMARY:Daily\nDESCRIPTION:${'x'.repeat(100_000)}\nEND:VEVENT`
    const ics = ['BEGIN:VCALENDAR', ...Array.from({ length: 10 }, (_, i) => series(i)), 'END:VCALENDAR'].join(
      '\n',
    )

    const feed = await read(ics, NOW)

    expect(feed.events).toHaveLength(50_000)
    expect(serialize(feed).length).toBeLessThan(20_000_000)
  })

  test('does not hold up the event loop', async () => {
    const { read } = countingReader()
    const ics = oneOffs(20_000)
    let ticks = 0
    const interval = setInterval(() => ticks++, 10)

    await read(ics, NOW)
    clearInterval(interval)

    expect(ticks).toBeGreaterThan(10)
  })
})
