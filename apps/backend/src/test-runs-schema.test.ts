import { addTestRunBodySchema, reactionMetricName, testRunsQuerySchema } from '@aurboda/api-spec'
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
