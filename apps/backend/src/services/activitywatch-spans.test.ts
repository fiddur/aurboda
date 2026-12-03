import { describe, expect, test } from 'vitest'

import { matchStoredSpans } from './activitywatch-spans.ts'

const t = (minute: number) => new Date(Date.UTC(2026, 0, 1, 12, minute))

const span = (key: string, from: number, to: number, category_path = 'Work') => ({
  data: { category_path },
  end_time: t(to),
  external_id: key,
  start_time: t(from),
})

const row = (
  id: string,
  from: number,
  to: number,
  overrides: { category_path?: string; deleted?: boolean; key?: string } = {},
) => ({
  category_path: overrides.category_path ?? 'Work',
  deleted: overrides.deleted ?? false,
  end_time: t(to),
  external_id: overrides.key ?? `key-${id}`,
  id,
  start_time: t(from),
})

const ids = (result: ReturnType<typeof matchStoredSpans>) => result.matches.map((match) => match?.id)

describe('matchStoredSpans', () => {
  test('an exact key beats an earlier overlapping row', () => {
    const result = matchStoredSpans([span('k', 0, 10)], [row('a', 0, 10), row('b', 5, 10, { key: 'k' })])
    expect(ids(result)).toEqual(['b'])
    expect(result.claimed).toEqual(new Set(['b']))
  })

  test('falls back to the first unclaimed live row of the same category that intersects', () => {
    const result = matchStoredSpans(
      [span('x', 10, 20)],
      [row('before', 0, 10), row('first', 12, 14), row('second', 15, 25)],
    )
    expect(ids(result)).toEqual(['first'])
  })

  test('never claims a row twice', () => {
    const result = matchStoredSpans(
      [span('k', 0, 10), span('x', 5, 15), span('y', 6, 16)],
      [row('a', 0, 20, { key: 'k' }), row('b', 8, 12)],
    )
    expect(ids(result)).toEqual(['a', 'b', undefined])
    expect(result.claimed).toEqual(new Set(['a', 'b']))
  })

  test('matches a deleted row by its exact key only', () => {
    const result = matchStoredSpans(
      [span('k', 0, 10), span('x', 20, 30)],
      [row('gone', 0, 10, { deleted: true, key: 'k' }), row('tomb', 20, 30, { deleted: true })],
    )
    expect(ids(result)).toEqual(['gone', undefined])
  })

  test('ignores rows of another category', () => {
    const result = matchStoredSpans([span('x', 0, 10)], [row('play', 0, 10, { category_path: 'Play' })])
    expect(ids(result)).toEqual([undefined])
  })

  test('finds a row behind a long row that overlaps the next ones', () => {
    const result = matchStoredSpans(
      [span('x', 0, 5), span('y', 30, 40), span('z', 50, 55)],
      [row('long', 0, 60), row('short', 10, 20), row('later', 35, 45)],
    )
    expect(ids(result)).toEqual(['long', 'later', undefined])
  })

  test('keeps an unclaimed long row for a later span after passing shorter ones', () => {
    const result = matchStoredSpans(
      [span('x', 2, 4), span('y', 30, 35), span('z', 50, 55)],
      [row('short', 0, 5), row('long', 1, 60), row('mid', 10, 20)],
    )
    expect(ids(result)).toEqual(['short', 'long', undefined])
  })
})
