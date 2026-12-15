import {
  addTestRunBodySchema,
  reactionMetricName,
  SPAN_V1,
  SPAN_V1_LAYOUT,
  spanNextLength,
  spanTryCorrect,
  testRunsQuerySchema,
} from '@aurboda/api-spec'
import { describe, expect, test } from 'vitest'

const trial = { at_ms: 2000, kind: 'response', reaction_ms: 300, wait_ms: 1500 }

const body = (overrides: Record<string, unknown> = {}) => ({
  device: { refresh_hz: 60, user_agent: 'Mozilla/5.0' },
  finished_at: '2026-12-15T10:03:01Z',
  id: '11111111-1111-4111-8111-111111111111',
  input: 'keyboard',
  protocol: 'reaction-v1',
  started_at: '2026-12-15T10:00:00Z',
  trials: [trial],
  ...overrides,
})

describe('addTestRunBodySchema', () => {
  test('parses a reaction run', () => {
    expect(addTestRunBodySchema.safeParse(body()).success).toBe(true)
  })

  test('parses a run without an id or a measured refresh rate', () => {
    expect(
      addTestRunBodySchema.safeParse(body({ device: { refresh_hz: null, user_agent: '' }, id: undefined }))
        .success,
    ).toBe(true)
  })

  test('refuses mouse input for reaction-v1', () => {
    expect(addTestRunBodySchema.safeParse(body({ input: 'mouse' })).success).toBe(false)
  })

  test('refuses an unknown protocol', () => {
    expect(addTestRunBodySchema.safeParse(body({ protocol: 'reaction-v2' })).success).toBe(false)
  })

  test('refuses more than 1000 trials', () => {
    expect(
      addTestRunBodySchema.safeParse(body({ trials: Array.from({ length: 1001 }, () => trial) })).success,
    ).toBe(false)
  })

  test('refuses an unknown trial kind', () => {
    expect(addTestRunBodySchema.safeParse(body({ trials: [{ ...trial, kind: 'lapse' }] })).success).toBe(
      false,
    )
  })

  test('refuses a user agent longer than 300 characters', () => {
    expect(
      addTestRunBodySchema.safeParse(body({ device: { refresh_hz: 60, user_agent: 'x'.repeat(301) } }))
        .success,
    ).toBe(false)
  })
})

describe('testRunsQuerySchema', () => {
  test('defaults limit to 50', () => {
    expect(testRunsQuerySchema.parse({}).limit).toBe(50)
  })

  test('coerces limit and the flags from a query string', () => {
    expect(testRunsQuerySchema.parse({ deleted: 'true', include_trials: '0', limit: '20' })).toEqual({
      deleted: true,
      include_trials: false,
      limit: 20,
    })
  })

  test('refuses a limit above 500', () => {
    expect(testRunsQuerySchema.safeParse({ limit: '501' }).success).toBe(false)
  })
})

test('reactionMetricName suffixes the input', () => {
  expect(reactionMetricName('reaction_time_lapses', 'touch')).toBe('reaction_time_lapses_touch')
})

const spanTrial = { at_ms: 1500, length: 2, response: [0, 1], response_ms: 900, sequence: [0, 1] }

const spanBody = (overrides: Record<string, unknown> = {}) => ({
  ...body(),
  finished_at: '2026-12-15T10:00:30Z',
  input: 'touch',
  protocol: 'span-v1',
  trials: [spanTrial, spanTrial],
  ...overrides,
})

describe('addTestRunBodySchema for span-v1', () => {
  test('parses a span run', () => {
    expect(addTestRunBodySchema.safeParse(spanBody()).success).toBe(true)
    expect(addTestRunBodySchema.safeParse(spanBody({ input: 'mouse' })).success).toBe(true)
  })

  test('refuses keyboard input', () => {
    expect(addTestRunBodySchema.safeParse(spanBody({ input: 'keyboard' })).success).toBe(false)
  })

  test('refuses a block index of 9', () => {
    expect(
      addTestRunBodySchema.safeParse(spanBody({ trials: [spanTrial, { ...spanTrial, sequence: [0, 9] }] }))
        .success,
    ).toBe(false)
  })

  test('refuses 17 tries and a single try', () => {
    expect(
      addTestRunBodySchema.safeParse(spanBody({ trials: Array.from({ length: 17 }, () => spanTrial) }))
        .success,
    ).toBe(false)
    expect(addTestRunBodySchema.safeParse(spanBody({ trials: [spanTrial] })).success).toBe(false)
  })

  test('refuses reaction trials', () => {
    expect(addTestRunBodySchema.safeParse(spanBody({ trials: [trial, trial] })).success).toBe(false)
  })
})

describe('SPAN_V1_LAYOUT', () => {
  const half = SPAN_V1.block_size / 2

  test('has nine blocks, each inside the board', () => {
    expect(SPAN_V1_LAYOUT).toHaveLength(SPAN_V1.blocks)
    for (const { x, y } of SPAN_V1_LAYOUT) {
      for (const value of [x, y]) {
        expect(value).toBeGreaterThanOrEqual(half)
        expect(value).toBeLessThanOrEqual(1 - half)
      }
    }
  })

  test('keeps a gap of at least 0.03 between any two blocks', () => {
    const apart = SPAN_V1.block_size + 0.03 - 1e-9
    SPAN_V1_LAYOUT.forEach((a, i) =>
      SPAN_V1_LAYOUT.slice(i + 1).forEach((b) => {
        expect(Math.abs(a.x - b.x) >= apart || Math.abs(a.y - b.y) >= apart).toBe(true)
      }),
    )
  })
})

describe('spanTryCorrect', () => {
  test('the same blocks in the same order are right', () => {
    expect(spanTryCorrect({ response: [3, 1, 4], sequence: [3, 1, 4] })).toBe(true)
  })

  test('the same blocks in another order are wrong', () => {
    expect(spanTryCorrect({ response: [1, 3, 4], sequence: [3, 1, 4] })).toBe(false)
  })

  test('a short response is wrong', () => {
    expect(spanTryCorrect({ response: [3, 1], sequence: [3, 1, 4] })).toBe(false)
  })
})

describe('spanNextLength', () => {
  const right = (length: number) => {
    const sequence = Array.from({ length }, (_, i) => i)
    return { length, response: sequence, sequence }
  }
  const wrong = (length: number) => ({ ...right(length), response: [...right(length).sequence].reverse() })

  test('starts at 2', () => {
    expect(spanNextLength([])).toBe(2)
  })

  test('gives the second try at the same length', () => {
    expect(spanNextLength([wrong(2)])).toBe(2)
    expect(spanNextLength([right(2)])).toBe(2)
  })

  test('ends after two misses at a length', () => {
    expect(spanNextLength([right(2), right(2), wrong(3), wrong(3)])).toBeNull()
  })

  test('goes up a length when one of the two was right', () => {
    expect(spanNextLength([wrong(2), right(2)])).toBe(3)
  })

  test('ends after the tries at length 9', () => {
    expect(spanNextLength([right(9), right(9)])).toBeNull()
  })
})
