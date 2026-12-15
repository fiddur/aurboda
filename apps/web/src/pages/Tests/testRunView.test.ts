import type { TestRun } from '@aurboda/api-spec'

import { describe, expect, test } from 'vitest'

import { defaultReactionInput, newRunId, reactionResultLine, reactionRunRow } from './testRunView'

const run = (summary: Partial<TestRun['summary']> = {}): TestRun => ({
  created_at: '2026-12-15T10:03:02.000Z',
  deleted_at: null,
  finished_at: '2026-12-15T10:03:01.000Z',
  id: '11111111-1111-4111-8111-111111111111',
  input: 'touch',
  metrics: [],
  protocol: 'reaction-v1',
  started_at: new Date(2026, 11, 15, 10, 0).toISOString(),
  summary: {
    device: { browser: 'Chrome on Android', refresh_hz: 60, user_agent: 'Mozilla/5.0' },
    false_starts: 0,
    lapses: 1,
    median_ms: 287.4,
    misses: 0,
    responses: 50,
    ...summary,
  },
})

describe('reactionRunRow', () => {
  test('formats a run', () => {
    expect(reactionRunRow(run(), new Date(2026, 11, 15, 12, 0))).toEqual({
      device: 'Chrome on Android · 60 Hz',
      false_starts: '0 false starts',
      input: 'Touch',
      lapses: '1 lapse',
      median: '287 ms',
      when: 'today 10:00',
    })
  })

  test('a run without a median or a measured refresh rate, plurals', () => {
    const row = reactionRunRow(
      run({
        device: { browser: 'Firefox on Linux', refresh_hz: null, user_agent: '' },
        false_starts: 1,
        lapses: 2,
        median_ms: null,
      }),
      new Date(2026, 11, 15, 12, 0),
    )
    expect(row).toMatchObject({
      device: 'Firefox on Linux',
      false_starts: '1 false start',
      lapses: '2 lapses',
      median: '—',
    })
  })
})

describe('reactionResultLine', () => {
  test('names the median, lapses and false starts', () => {
    expect(reactionResultLine({ false_starts: 2, lapses: 1, median_ms: 301.6 })).toBe(
      'Median 302 ms · 1 lapse · 2 false starts',
    )
  })

  test('says so when there were no responses', () => {
    expect(reactionResultLine({ false_starts: 1, lapses: 3, median_ms: null })).toBe(
      'No responses · 3 lapses · 1 false start',
    )
  })
})

describe('defaultReactionInput', () => {
  test('touch on a coarse pointer, else keyboard', () => {
    expect(defaultReactionInput(true)).toBe('touch')
    expect(defaultReactionInput(false)).toBe('keyboard')
  })
})

test('newRunId is a uuid', () => {
  expect(newRunId()).toMatch(/^[0-9a-f]{8}-[0-9a-f]{4}-4[0-9a-f]{3}-[89ab][0-9a-f]{3}-[0-9a-f]{12}$/)
})
