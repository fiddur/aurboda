import type { MetricCatalogEntry } from '@aurboda/api-spec'

import { describe, expect, test } from 'vitest'

import { metricHowTo } from './howTo'

const entry = (overrides: Partial<MetricCatalogEntry>): MetricCatalogEntry => ({
  aliases: [],
  display_name: 'Sit and reach',
  group: 'mobility',
  in_use: false,
  name: 'sit_and_reach',
  unit: 'cm',
  units: [],
  ...overrides,
})

const link = { label: 'The test step by step', url: 'https://example.org/sit-and-reach' }

describe('metricHowTo', () => {
  test('splits the instructions into trimmed paragraphs on blank lines, with the links', () => {
    const entries = [entry({ instructions: 'Sit down.\n\n  Reach forward. \n\n\nTwo tries.', links: [link] })]
    expect(metricHowTo(entries, 'sit_and_reach')).toEqual({
      links: [link],
      paragraphs: ['Sit down.', 'Reach forward.', 'Two tries.'],
    })
  })

  test('keeps a single line break inside a paragraph', () => {
    expect(metricHowTo([entry({ instructions: 'One\nline' })], 'sit_and_reach')).toEqual({
      links: [],
      paragraphs: ['One\nline'],
    })
  })

  test('gives the links alone when there are no instructions', () => {
    expect(metricHowTo([entry({ links: [link] })], 'sit_and_reach')).toEqual({
      links: [link],
      paragraphs: [],
    })
  })

  test('is null for a catalogue metric with neither', () => {
    expect(metricHowTo([entry({})], 'sit_and_reach')).toBeNull()
  })

  test('is null for a metric not in the catalogue', () => {
    expect(metricHowTo([entry({ instructions: 'Sit down.' })], 'weight')).toBeNull()
    expect(metricHowTo([], 'sit_and_reach')).toBeNull()
  })
})
