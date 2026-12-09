import { describe, expect, test } from 'vitest'

import { partForSegment } from './productivityParts'

const parts = [
  { duration_sec: 60, offset_sec: 0 },
  { context: 'git.example', duration_sec: 120, offset_sec: 60, resolved_category: ['Work'] },
  { context: 'news.example', duration_sec: 60, offset_sec: 180 },
]

describe('partForSegment', () => {
  test("finds the part of the segment's site that holds its rounded start", () => {
    expect(partForSegment(parts, { hostname: 'git.example', offset_sec: 59.6 })).toBe(parts[1])
    expect(partForSegment(parts, { hostname: 'git.example', offset_sec: 179 })).toBe(parts[1])
    expect(partForSegment(parts, { hostname: 'news.example', offset_sec: 180 })).toBe(parts[2])
  })

  test('finds nothing for another site, a start outside the part, or a record without parts', () => {
    expect(partForSegment(parts, { hostname: 'news.example', offset_sec: 60 })).toBeUndefined()
    expect(partForSegment(parts, { hostname: 'git.example', offset_sec: 180 })).toBeUndefined()
    expect(partForSegment(undefined, { hostname: 'git.example', offset_sec: 60 })).toBeUndefined()
  })
})
