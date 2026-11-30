import { describe, expect, test } from 'vitest'

import { splitJsonArray } from './jsonSplit'

const encode = (text: string) => new TextEncoder().encode(text)
const decode = (bytes: Uint8Array) => new TextDecoder().decode(bytes)

interface FitFile {
  'Data Source': string
  'Data Points': unknown[]
  after?: unknown
}

const points = Array.from({ length: 40 }, (_, i) => ({
  fitValue: [{ value: { fpVal: i / 3 } }],
  note: i % 5 === 0 ? 'a "quoted" [list], {object}, and \\ backslash in Göteborg' : `point ${i}`,
  startTimeNanos: `${1_700_000_000_000_000_000 + i}`,
}))

const fitFile: FitFile = {
  'Data Source': 'derived:com.google.step_count.delta:com.google.android.gms:merged {[,"]}',
  'Data Points': points,
  after: { tail: ['x', 'y'] },
}

describe('splitJsonArray', () => {
  test('splits the array of a large object into parts that each parse to the object with a slice', () => {
    const bytes = encode(JSON.stringify(fitFile, null, 2))
    const max = Math.floor(bytes.length / 4)

    const parts = splitJsonArray(bytes, max)

    expect(parts.length).toBeGreaterThan(3)
    const parsed = parts.map((part) => JSON.parse(decode(part)) as FitFile)
    for (const [i, part] of parts.entries()) {
      expect(part.length).toBeLessThanOrEqual(max)
      expect(parsed[i]['Data Source']).toBe(fitFile['Data Source'])
      expect(parsed[i].after).toEqual(fitFile.after)
      expect(parsed[i]['Data Points'].length).toBeGreaterThan(0)
    }
    expect(parsed.flatMap((part) => part['Data Points'])).toEqual(points)
  })

  test('keeps strings holding brackets, braces, commas, escaped quotes and non-ASCII whole', () => {
    const tricky = ['[', ']', '{', '}', ',', '"', '\\', 'Göteborg', '\\"],[{"', 'ö,ä']
    const file = { 'Data Points': tricky.map((text) => ({ text })), 'Data Source': 'x' }
    const bytes = encode(JSON.stringify(file))

    const parts = splitJsonArray(bytes, 60)

    expect(parts.length).toBeGreaterThan(1)
    const slices = parts.map((part) => (JSON.parse(decode(part)) as FitFile)['Data Points'])
    expect(slices.flat()).toEqual(file['Data Points'])
  })

  test('a single element larger than a part becomes a part of its own', () => {
    const big = { text: 'x'.repeat(500) }
    const file = { 'Data Points': [{ a: 1 }, big, { b: 2 }, { c: 3 }] }
    const bytes = encode(JSON.stringify(file))

    const parts = splitJsonArray(bytes, 100)

    const slices = parts.map((part) => (JSON.parse(decode(part)) as FitFile)['Data Points'])
    expect(slices).toContainEqual([big])
    expect(slices.flat()).toEqual(file['Data Points'])
    for (const part of parts) {
      if (!decode(part).includes('xxx')) expect(part.length).toBeLessThanOrEqual(100)
    }
  })

  test('a file no larger than a part is one part, as it is', () => {
    const bytes = encode(JSON.stringify(fitFile))

    const parts = splitJsonArray(bytes, bytes.length)

    expect(parts).toEqual([bytes])
  })

  test('an object without an array, or a file that is not an object, is one part', () => {
    for (const text of [
      JSON.stringify({ a: 'x'.repeat(200), b: { c: 1 } }),
      JSON.stringify(Array.from({ length: 50 }, (_, i) => i)),
      '{"a": [1, 2, 3',
    ]) {
      const bytes = encode(text)

      expect(splitJsonArray(bytes, 20)).toEqual([bytes])
    }
  })

  test('the array may come after other values, and only the first array is split', () => {
    const file = {
      first: { nested: [1, 2, 3] },
      items: Array.from({ length: 30 }, (_, i) => ({ i })),
      later: [9, 9, 9],
    }
    const bytes = encode(JSON.stringify(file))

    const parts = splitJsonArray(bytes, 120)

    expect(parts.length).toBeGreaterThan(1)
    const parsed = parts.map((part) => JSON.parse(decode(part)) as typeof file)
    for (const part of parsed) {
      expect(part.first).toEqual(file.first)
      expect(part.later).toEqual(file.later)
    }
    expect(parsed.flatMap((part) => part.items)).toEqual(file.items)
  })
})
