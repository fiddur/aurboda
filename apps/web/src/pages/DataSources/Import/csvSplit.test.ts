import { describe, expect, test } from 'vitest'

import { splitCsvRows } from './csvSplit'

const encode = (text: string) => new TextEncoder().encode(text)
const decode = (bytes: Uint8Array) => new TextDecoder().decode(bytes)

const HEADER = '"uts","utc_time","artist","artist_mbid","album","album_mbid","track","track_mbid"\r\n'

const row = (i: number) =>
  `"${1_797_343_200 + i}","15 Dec 2026, 14:00","Artist ${i}","","Album, ""Live""","","Track ${i}",""\r\n`

const rows = Array.from({ length: 60 }, (_, i) => row(i))
const file = HEADER + rows.join('')

const bodyOf = (part: Uint8Array) => {
  const text = decode(part)
  expect(text.startsWith(HEADER)).toBe(true)
  return text.slice(HEADER.length)
}

describe('splitCsvRows', () => {
  test('cuts a large file into parts of whole rows, in order, each starting with the header', () => {
    const bytes = encode(file)
    const max = Math.floor(bytes.length / 5)

    const parts = splitCsvRows(bytes, max)

    expect(parts.length).toBeGreaterThan(4)
    let next = 0
    for (const part of parts) {
      expect(part.length).toBeLessThanOrEqual(max)
      const body = bodyOf(part)
      const count = rows.slice(next).findIndex((_, n) => rows.slice(next, next + n + 1).join('') === body) + 1
      expect(count).toBeGreaterThan(0)
      next += count
    }
    expect(next).toBe(rows.length)
  })

  test('keeps a quoted field holding a line break, CRLF or LF, in one row', () => {
    const multiline = '"1797343200","x","Two\r\nLines","","","","Track\nSplit",""\r\n'
    const text = HEADER + row(1) + multiline + row(2) + multiline + row(3)
    const bytes = encode(text)

    const parts = splitCsvRows(bytes, HEADER.length + multiline.length)

    expect(parts.length).toBeGreaterThan(2)
    const bodies = parts.map(bodyOf)
    for (const body of bodies) {
      expect([row(1), row(2), row(3), multiline]).toContain(body)
    }
    expect(bodies.join('')).toBe(text.slice(HEADER.length))
  })

  test('reads LF line ends and a last row without one', () => {
    const header = 'uts,artist,track\n'
    const text = `${header}1,A,T\n2,B,U\n3,C,V`
    const parts = splitCsvRows(encode(text), header.length + 6)
    expect(parts.map(decode)).toEqual([`${header}1,A,T\n`, `${header}2,B,U\n`, `${header}3,C,V`])
  })

  test('a single row larger than a part becomes a part of its own', () => {
    const big = `"1","${'x'.repeat(500)}","A","","","","T",""\r\n`
    const text = HEADER + row(1) + big + row(2)
    const parts = splitCsvRows(encode(text), HEADER.length + row(1).length + 10)
    expect(parts.map(bodyOf)).toEqual([row(1), big, row(2)])
  })

  test('sends a file no larger than a part, or one with only a header, as it is', () => {
    const small = encode(file)
    expect(splitCsvRows(small, small.length)).toEqual([small])
    const headerOnly = encode(`${HEADER}`)
    expect(splitCsvRows(headerOnly, 10)).toEqual([headerOnly])
    const noLineEnd = encode('uts,artist,track')
    expect(splitCsvRows(noLineEnd, 5)).toEqual([noLineEnd])
  })
})
