import assert from 'node:assert/strict'
import { describe, it } from 'node:test'
import { z } from 'zod'

import { chartDataHttpQuerySchema, chartDataQuerySchema, chartFirstDayQuerySchema } from './chart-data.ts'
import {
  continuousCorrelationBodySchema,
  eventProbabilityBodySchema,
  eventProbabilityInputSchema,
  genericCorrelationBodySchema,
  selectorSchema,
} from './correlations.ts'
import { articleBlockSchema, createArticleBodySchema, updateArticleBodySchema } from './feed.ts'
import {
  createScreentimeCategoryBodySchema,
  importAwCategoriesBodySchema,
  screentimeCategorySchema,
  updateScreentimeCategoryBodySchema,
} from './screentime-categories.ts'
import { userRegexSourceSchema } from './user-regex.ts'

const longest = 'a'.repeat(500)
const tooLong = `${longest}a`

const accepts = (schema: z.ZodType, value: unknown) => schema.safeParse(value).success
const messages = (schema: z.ZodType, value: unknown) =>
  schema.safeParse(value).error?.issues.map((issue) => issue.message)

describe('userRegexSourceSchema', () => {
  it('takes a JavaScript regular expression up to the limit', () => {
    assert.ok(accepts(userRegexSourceSchema(20), '(?<=a)b|\\u0041'))
    assert.deepEqual(messages(userRegexSourceSchema(20), '(a'), ['Not a valid regular expression'])
    assert.equal(messages(userRegexSourceSchema(3), 'abcd')?.length, 1)
  })
})

describe('screen time category rules', () => {
  const bodies = {
    create: (rule_regex: string) =>
      accepts(createScreentimeCategoryBodySchema, { name: ['Work'], rule_regex }),
    'mcp update': (rule_regex: string) =>
      accepts(z.object({ ...updateScreentimeCategoryBodySchema.shape }), { rule_regex }),
    update: (rule_regex: string) => accepts(updateScreentimeCategoryBodySchema, { rule_regex }),
  }
  for (const [name, takes] of Object.entries(bodies)) {
    it(`${name} refuses an invalid or too long regex`, () => {
      assert.ok(takes('GitHub|vscode'))
      assert.ok(takes('a'.repeat(2000)))
      assert.ok(!takes('a'.repeat(2001)))
      assert.ok(!takes('('))
    })
  }

  it('an ActivityWatch import limits only the length', () => {
    const takes = (regex: string) =>
      accepts(importAwCategoriesBodySchema, {
        categories: [{ name: ['Work'], rule: { regex, type: 'regex' } }],
      })
    assert.ok(takes('(?i)github'))
    assert.ok(takes('a'.repeat(2000)))
    assert.ok(!takes('a'.repeat(2001)))
  })

  it('a stored category may hold an older, invalid one', () => {
    const stored = {
      id: '7f0c1c9e-4a53-4b1c-9a3e-2f8f4b0f3c11',
      ignore_case: true,
      name: ['Work'],
      rule_regex: '(',
      rule_type: 'regex',
      sort_order: 0,
    }
    assert.ok(accepts(screentimeCategorySchema, stored))
  })
})

describe('match patterns', () => {
  const outcome = { pattern: 'x', type: 'tag' }
  const trigger = { pattern: 'x', type: 'tag' }
  const metric = { kind: 'metric', metric: 'weight' }
  const window = { end: '2026-01-02T00:00:00Z', source_type: 'tag', start: '2026-01-01T00:00:00Z' }
  const correlation = (pattern: string) => ({
    outcome: metric,
    trigger: { kind: 'tag', pattern },
    type: 'correlation',
  })

  const requests: Record<string, (pattern: string) => boolean> = {
    'a chart': (pattern) => accepts(chartDataQuerySchema, { ...window, pattern }),
    'a chart over HTTP': (pattern) => accepts(chartDataHttpQuerySchema, { ...window, pattern }),
    "a chart's first day": (pattern) => accepts(chartFirstDayQuerySchema, { pattern, source_type: 'tag' }),
    'a continuous trigger': (pattern) =>
      accepts(continuousCorrelationBodySchema, { outcome: metric, trigger: { kind: 'activity', pattern } }),
    'a continuous outcome over MCP': (pattern) =>
      accepts(z.object({ ...continuousCorrelationBodySchema.shape }), {
        outcome: { kind: 'productivity_app', pattern },
        trigger: metric,
      }),
    'a generic trigger': (pattern) =>
      accepts(genericCorrelationBodySchema, { outcome, triggers: [{ pattern, type: 'tag' }] }),
    'a tag outcome': (pattern) =>
      accepts(genericCorrelationBodySchema, { outcome: { pattern, type: 'tag' }, triggers: [trigger] }),
    'an app outcome': (app) =>
      accepts(genericCorrelationBodySchema, { outcome: { app, type: 'productivity' }, triggers: [trigger] }),
    'a category outcome': (category) =>
      accepts(genericCorrelationBodySchema, {
        outcome: { category, type: 'productivity' },
        triggers: [trigger],
      }),
    'an event outcome': (pattern) =>
      accepts(genericCorrelationBodySchema, {
        outcome: { pattern, source: 'tag', type: 'event' },
        triggers: [trigger],
      }),
    'an event probability': (outcome_pattern) =>
      accepts(eventProbabilityBodySchema, { outcome_pattern, trigger_type: 'tag', trigger_value: 'x' }),
    'an event probability over MCP': (outcome_pattern) =>
      accepts(eventProbabilityInputSchema, { outcome_pattern, trigger_type: 'tag', trigger_value: 'x' }),
    'a new article': (pattern) =>
      accepts(createArticleBodySchema, { blocks: [correlation(pattern)], title: 'x' }),
    'an edited article over MCP': (pattern) =>
      accepts(z.object({ ...updateArticleBodySchema.shape }), { blocks: [correlation(pattern)] }),
  }
  for (const [name, takes] of Object.entries(requests)) {
    it(`${name} takes at most 500 characters, valid regular expression or not`, () => {
      assert.ok(takes(longest))
      assert.ok(takes('('))
      assert.ok(!takes(tooLong))
    })
  }

  it('a stored article block may hold a longer one', () => {
    assert.ok(accepts(selectorSchema, { kind: 'tag', pattern: tooLong }))
    assert.ok(accepts(articleBlockSchema, correlation(tooLong)))
  })

  it('a correlation takes at most 20 triggers', () => {
    const body = (count: number) => ({ outcome, triggers: Array.from({ length: count }, () => trigger) })
    assert.ok(accepts(genericCorrelationBodySchema, body(20)))
    assert.ok(!accepts(genericCorrelationBodySchema, body(21)))
  })
})
