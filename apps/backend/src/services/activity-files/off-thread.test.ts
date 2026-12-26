import { readFileSync } from 'node:fs'
import { join } from 'node:path'
import { Worker } from 'node:worker_threads'
import { gzipSync } from 'node:zlib'
import { describe, expect, test } from 'vitest'

import { type ActivityFileReaderOptions, createActivityFileReader } from './off-thread.ts'
import { parseActivityFileBytes } from './parse.ts'

const START_MS = Date.parse('2025-05-12T08:00:00Z')
const MIB = 1024 * 1024

const point = (i: number) =>
  `<trkpt lat="${(59 + (i % 9000) / 10_000).toFixed(5)}" lon="18.06"><ele>12.5</ele>` +
  `<time>${new Date(START_MS + i * 1000).toISOString()}</time><hr>${100 + (i % 60)}</hr></trkpt>\n`

const gpx = (bytes: number): Uint8Array<ArrayBuffer> => {
  const points = Math.ceil(bytes / point(0).length)
  const track = Array.from({ length: points }, (_, i) => point(i)).join('')
  return new TextEncoder().encode(`<gpx><trk><trkseg>${track}</trkseg></trk></gpx>`)
}

const gzipped = (bytes: Uint8Array | string) => new Uint8Array(gzipSync(bytes))
const sampleFit = () =>
  new Uint8Array(readFileSync(join(import.meta.dirname, '..', '__fixtures__', 'sample.fit')))

const countingReader = (options: ActivityFileReaderOptions = {}) => {
  const workers: Worker[] = []
  const startWorker = () => {
    const worker = new Worker(new URL('./parse-worker.ts', import.meta.url))
    workers.push(worker)
    return worker
  }
  return { read: createActivityFileReader({ startWorker, ...options }), workers }
}

const messageOf = (parse: Promise<unknown>): Promise<string> =>
  parse.then(
    () => 'no error',
    (error: Error) => error.message,
  )

describe('createActivityFileReader', () => {
  test('reads a large file in a worker, the same as inline, and leaves its bytes intact', async () => {
    const { read, workers } = countingReader()
    const bytes = gpx(MIB)
    const before = bytes.slice()

    const file = await read(bytes, 'large.gpx')

    expect(workers).toHaveLength(1)
    expect(file?.samples.length).toBeGreaterThan(5000)
    expect(file?.samples[0].time).toBeInstanceOf(Date)
    expect(file).toEqual(await parseActivityFileBytes(bytes, 'large.gpx'))
    expect(Buffer.compare(bytes, before)).toBe(0)
  })

  test('reads only the given bytes of a view into a larger buffer', async () => {
    const { read, workers } = countingReader({ inlineBelowBytes: 0 })
    const bytes = gpx(1000)
    const view = Buffer.concat([Buffer.alloc(100, 'x'), bytes, Buffer.alloc(100, 'x')]).subarray(100, -100)

    expect(await read(view, 'view.gpx')).toEqual(await parseActivityFileBytes(bytes, 'view.gpx'))
    expect(workers).toHaveLength(1)
  })

  test('reads a small file without a worker, unless it is gzipped', async () => {
    const { read, workers } = countingReader()
    const bytes = gpx(1000)
    const expected = await parseActivityFileBytes(bytes, 'small.gpx')

    expect(await read(bytes, 'small.gpx')).toEqual(expected)
    expect(workers).toHaveLength(0)

    expect(await read(gzipped(bytes), 'small.gpx.gz')).toEqual(expected)
    expect(workers).toHaveLength(1)
  })

  test.each([
    ['inline', undefined, 0],
    ['in a worker', 0, 1],
  ])('hands over the FIT messages only when asked, %s', async (_where, inlineBelowBytes, workerCount) => {
    const { read, workers } = countingReader({ inlineBelowBytes })
    const { fit, ...rest } = (await parseActivityFileBytes(sampleFit(), 'a.fit'))!

    const without = await read(sampleFit(), 'a.fit')
    expect(without).toEqual(rest)
    expect(without).not.toHaveProperty('fit')
    expect(await read(sampleFit(), 'a.fit', { keepFit: true })).toEqual({ ...rest, fit })
    expect(workers).toHaveLength(workerCount)
  })

  test('rejects a file over the cap without starting a worker', async () => {
    const { read, workers } = countingReader({ inlineBelowBytes: 0 })
    const bytes = gpx(1000)
    const inline = await messageOf(parseActivityFileBytes(bytes, 'x.gpx', 100))

    expect(inline).toBe('x.gpx is larger than 100 bytes')
    expect(await messageOf(read(bytes, 'x.gpx', { maxBytes: 100 }))).toBe(inline)
    expect(workers).toHaveLength(0)
  })

  test('a file that cannot be read rejects as it does inline, and the worker reads the next', async () => {
    const { read, workers } = countingReader()
    const inflated = gzipped('a'.repeat(10_000))
    const broken = new Uint8Array([0x1f, 0x8b, 1, 2, 3])
    const tooLarge = await messageOf(parseActivityFileBytes(inflated, 'x.gz', 5000))

    expect(tooLarge).toBe('The file inflates to more than 5000 bytes')
    expect(await messageOf(read(inflated, 'x.gz', { maxBytes: 5000 }))).toBe(tooLarge)
    expect(await messageOf(read(broken, 'y.gz'))).toBe(
      await messageOf(parseActivityFileBytes(broken, 'y.gz')),
    )
    expect(await read(gzipped('hello'), 'z.gz')).toBeNull()
    expect(await read(gzipped(gpx(1000)), 'run.gpx.gz')).toMatchObject({ format: 'gpx' })
    expect(workers).toHaveLength(1)
  })

  test('gives up on a file that takes too long, and reads the next in a new worker', async () => {
    const { read, workers } = countingReader({ limitMs: 250 })

    await expect(read(gpx(16 * MIB), 'slow.gpx')).rejects.toThrow(
      'slow.gpx took too long or too much memory to read',
    )
    expect(await read(gzipped(gpx(1000)), 'next.gpx.gz')).toMatchObject({ format: 'gpx' })
    expect(workers).toHaveLength(2)
  })

  test('does not hold up the event loop', async () => {
    const { read } = countingReader()
    const bytes = gpx(8 * MIB)
    let ticks = 0
    const interval = setInterval(() => ticks++, 10)

    await read(bytes, 'large.gpx')
    clearInterval(interval)

    expect(ticks).toBeGreaterThan(10)
  })
})
