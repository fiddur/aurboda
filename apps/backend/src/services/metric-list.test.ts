import type { StoredMetricCatalog } from '@aurboda/api-spec'

import { validMetrics } from '@aurboda/api-spec'
import { describe, expect, test } from 'vitest'

import type { MetricEnds } from '../db/index.ts'

import { loadMetricCatalog } from './metric-catalog.ts'
import { buildMetricList } from './metric-list.ts'

const catalog: StoredMetricCatalog = loadMetricCatalog()

const ends = (value: number, unit: string, source = 'withings'): MetricEnds => ({
  first_time: new Date('2026-01-01T08:00:00Z'),
  source,
  time: new Date('2026-03-01T08:00:00Z'),
  unit,
  value,
})

const list = (...args: Partial<Parameters<typeof buildMetricList>>) =>
  buildMetricList(args[0] ?? [], args[1] ?? new Map(), catalog)
const entry = (result: ReturnType<typeof list>, name: string) => result.metrics.find((m) => m.name === name)

describe('buildMetricList', () => {
  test('holds every built-in metric once, also without data', () => {
    const { metrics } = list()
    expect(metrics.map((m) => m.name).toSorted()).toEqual([...validMetrics].toSorted())
    expect(entry(list(), 'weight')).toEqual({
      calculated: false,
      display_name: 'Weight',
      group: 'body_composition',
      name: 'weight',
      origin: 'built_in',
      unit: 'kg',
    })
  })

  test('gives a stored metric its latest measurement and first time', () => {
    expect(entry(list([], new Map([['weight', ends(70.5, 'kg')]])), 'weight')).toMatchObject({
      first_time: '2026-01-01T08:00:00.000Z',
      latest: {
        id: '2026-03-01T08:00:00.000Z|weight|withings',
        source: 'withings',
        time: '2026-03-01T08:00:00.000Z',
        value: 70.5,
      },
    })
  })

  test('puts a custom metric in its catalogue group, or among the own ones', () => {
    const result = list([
      { description: 'LDL cholesterol', name: 'ldl_cholesterol', unit: 'mg/dL' },
      { description: 'How I feel', name: 'morning_mood', unit: 'score' },
      { description: 'Längd', name: 'langd', unit: 'cm' },
    ])
    expect(entry(result, 'langd')).toMatchObject({ display_name: 'Längd', group: 'own' })
    expect(entry(result, 'ldl_cholesterol')).toMatchObject({
      display_name: 'LDL cholesterol',
      group: 'lipids',
      origin: 'custom',
      unit: 'mg/dL',
    })
    expect(entry(result, 'morning_mood')).toMatchObject({
      description: 'How I feel',
      display_name: 'Morning Mood',
      group: 'own',
      origin: 'custom',
    })
  })

  test('lists a stored metric without a definition, in the unit it is stored in', () => {
    expect(entry(list([], new Map([['old_mood', ends(3, 'score', 'aurboda')]])), 'old_mood')).toMatchObject({
      display_name: 'Old Mood',
      group: 'no_definition',
      origin: 'no_definition',
      unit: 'score',
    })
  })

  test('marks calculated and derived metrics, and gives a derived one no measurement', () => {
    const result = list([], new Map([['hr_zone_1_sec', ends(60, 'seconds')]]))
    expect(entry(result, 'strength_score')).toMatchObject({ calculated: true })
    expect(entry(result, 'hrv_sleep')).toMatchObject({ calculated: false, derived_from: 'hrv_rmssd' })
    expect(entry(result, 'hr_zone_1_sec')).toMatchObject({ derived_from: 'heart_rate' })
    expect(entry(result, 'hr_zone_1_sec')).not.toHaveProperty('latest')
  })

  test('orders by group, then by display name, and names only groups that hold a metric', () => {
    const result = list([{ name: 'mood', unit: 'score' }], new Map([['old_mood', ends(3, 'score')]]))
    const keys = result.groups.map((g) => g.key)
    expect(result.groups[0]).toEqual({ key: 'own', name: 'Your own' })
    expect(keys.at(-1)).toBe('no_definition')
    expect(keys).not.toContain('lipids')
    expect(result.groups.find((g) => g.key === 'body_composition')?.name).toBe('Body composition')

    expect([...new Set(result.metrics.map((m) => m.group))]).toEqual(keys)
    const heart = result.metrics.filter((m) => m.group === 'heart').map((m) => m.display_name)
    expect(heart).toEqual(heart.toSorted((a, b) => a.localeCompare(b)))
  })
})
