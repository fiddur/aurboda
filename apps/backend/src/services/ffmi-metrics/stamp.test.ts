import { describe, expect, test } from 'vitest'

import type { FfmiInputAggregates } from '../../db/index.ts'

import { ffmiStamp } from './stamp.ts'

const empty = { changed_at: null, count: 0, deleted: 0 }

const aggregates: FfmiInputAggregates = {
  body_fat: { changed_at: '2026-06-01 06:00:00.123456+00', count: 1, deleted: 0 },
  height: empty,
  lean_body_mass: empty,
  weight: { changed_at: '2026-06-01 06:00:00.123456+00', count: 1, deleted: 0 },
}

describe('ffmiStamp', () => {
  test('is stable for equal inputs, whatever the key order', () => {
    const reordered: FfmiInputAggregates = {
      weight: aggregates.weight,
      lean_body_mass: aggregates.lean_body_mass,
      height: aggregates.height,
      body_fat: aggregates.body_fat,
    }
    expect(ffmiStamp({ aggregates: reordered, ignored_sources: [], timezone: 'UTC' })).toBe(
      ffmiStamp({ aggregates, ignored_sources: [], timezone: 'UTC' }),
    )
  })

  test('the ignored sources count as a set', () => {
    expect(ffmiStamp({ aggregates, ignored_sources: ['b', 'a'], timezone: 'UTC' })).toBe(
      ffmiStamp({ aggregates, ignored_sources: ['a', 'b'], timezone: 'UTC' }),
    )
  })

  test('changes with the time zone and with any input', () => {
    const base = ffmiStamp({ aggregates, ignored_sources: [], timezone: 'UTC' })
    expect(ffmiStamp({ aggregates, ignored_sources: [], timezone: 'Europe/Stockholm' })).not.toBe(base)
    expect(ffmiStamp({ aggregates, ignored_sources: ['scale'], timezone: 'UTC' })).not.toBe(base)
    for (const metric of ['body_fat', 'height', 'lean_body_mass', 'weight'] as const) {
      expect(
        ffmiStamp({
          aggregates: { ...aggregates, [metric]: { ...aggregates[metric], deleted: 1 } },
          ignored_sources: [],
          timezone: 'UTC',
        }),
      ).not.toBe(base)
    }
  })
})
