import type { ReactionTestRun, SpanTestRun } from '@aurboda/api-spec'

import { describe, expect, test } from 'vitest'

import {
  chartPoints,
  defaultReactionInput,
  newRunId,
  reactionMeasureLabel,
  reactionResultLine,
  reactionRunRow,
  spanResultLine,
  spanRunRow,
} from './testRunView'

const run = (summary: Partial<ReactionTestRun['summary']> = {}): ReactionTestRun => ({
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

const spanRun = (overrides: Partial<SpanTestRun> = {}): SpanTestRun => ({
  created_at: '2026-12-15T10:01:02.000Z',
  deleted_at: null,
  finished_at: '2026-12-15T10:01:01.000Z',
  id: '22222222-2222-4222-8222-222222222222',
  input: 'mouse',
  metrics: [{ metric: 'memory_span', value: 6 }],
  protocol: 'span-v1',
  started_at: new Date(2026, 11, 15, 10, 0).toISOString(),
  summary: {
    correct_tries: 9,
    device: { browser: 'Firefox on Linux', refresh_hz: 144, user_agent: 'Mozilla/5.0' },
    span: 6,
    tries: 12,
  },
  ...overrides,
})

describe('spanRunRow', () => {
  test('formats a run', () => {
    expect(spanRunRow(spanRun(), new Date(2026, 11, 15, 12, 0))).toEqual({
      device: 'Firefox on Linux · 144 Hz',
      input: 'Mouse',
      span: 'Span 6',
      tries: '9 of 12 tries right',
      when: 'today 10:00',
    })
  })

  test('names touch input', () => {
    expect(spanRunRow(spanRun({ input: 'touch' }), new Date(2026, 11, 15, 12, 0)).input).toBe('Touch')
  })
})

describe('spanResultLine', () => {
  test('names the span and the right tries', () => {
    expect(spanResultLine({ correct_tries: 9, span: 6, tries: 12 })).toBe('Span 6 · 9 of 12 tries right')
  })

  test('a span of 0', () => {
    expect(spanResultLine({ correct_tries: 0, span: 0, tries: 2 })).toBe('Span 0 · 0 of 2 tries right')
  })

  test('one right of two', () => {
    expect(spanResultLine({ correct_tries: 1, span: 2, tries: 2 })).toBe('Span 2 · 1 of 2 tries right')
  })
})

test('reactionMeasureLabel names each measure', () => {
  expect(
    (['reaction_time_median_ms', 'reaction_time_lapses', 'reaction_time_false_starts'] as const).map(
      reactionMeasureLabel,
    ),
  ).toEqual(['Median (ms)', 'Lapses', 'False starts'])
})

test('chartPoints maps a series to dated points', () => {
  expect(
    chartPoints([
      [new Date('2026-12-14T10:00:00Z'), 5],
      [new Date('2026-12-15T10:00:00Z'), 6],
    ]),
  ).toEqual([
    { date: '2026-12-14T10:00:00.000Z', value: 5 },
    { date: '2026-12-15T10:00:00.000Z', value: 6 },
  ])
})
