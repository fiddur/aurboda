import type { MetricCatalogEntry, MetricList, MetricListEntry } from '@aurboda/api-spec'

import { describe, expect, it } from 'vitest'

import {
  catalogMetricBody,
  catalogMetricGroups,
  EMPTY_METRIC_FORM,
  formMetricName,
  metricFormResult,
  type MetricGroup,
  metricSections,
  metricSuggestions,
  redefineForm,
  shownDescription,
} from './metricTypesView'

const metric = (name: string, over: Partial<MetricListEntry> = {}): MetricListEntry => ({
  calculated: false,
  display_name: name,
  group: 'heart',
  name,
  origin: 'built_in',
  unit: 'ms',
  ...over,
})
const latest = (name: string) => ({
  id: `2026-05-03T07:00:00.000Z|${name}|oura`,
  source: 'oura',
  time: '2026-05-03T07:00:00.000Z',
  value: 42,
})
const catalogEntry = (name: string, over: Partial<MetricCatalogEntry> = {}): MetricCatalogEntry => ({
  aliases: [],
  display_name: name,
  group: 'lipids',
  in_use: false,
  name,
  unit: 'mmol/L',
  units: [],
  ...over,
})

const list: MetricList = {
  groups: [
    { key: 'own', name: 'Your own' },
    { key: 'heart', name: 'Heart' },
    { key: 'sleep', name: 'Sleep' },
    { key: 'no_definition', name: 'Without a definition' },
  ],
  metrics: [
    metric('mood', { description: 'Känsla', display_name: 'Mood', group: 'own', origin: 'custom' }),
    metric('hrv_rmssd', { display_name: 'HRV (RMSSD)', latest: latest('hrv_rmssd') }),
    metric('hrv_sleep', { derived_from: 'hrv_rmssd', display_name: 'HRV (Sleep)' }),
    metric('hrv_sdnn', { display_name: 'HRV (SDNN)' }),
    metric('hr_zone_1_sec', { derived_from: 'heart_rate', display_name: 'HR Zone 1' }),
    metric('sleep_score', { display_name: 'Sleep Score', group: 'sleep' }),
    metric('old_thing', {
      display_name: 'Old Thing',
      group: 'no_definition',
      latest: latest('old_thing'),
      origin: 'no_definition',
    }),
  ],
}

const names = <T extends { name: string }>(groups: MetricGroup<T>[]) =>
  Object.fromEntries(groups.map((group) => [group.key, group.items.map((item) => item.name)]))

describe('metricSections', () => {
  it("has the user's metrics apart from the built-in ones without data", () => {
    const { withoutData, yours } = metricSections(list, '')
    expect(names(yours)).toEqual({
      heart: ['hrv_rmssd', 'hrv_sleep'],
      no_definition: ['old_thing'],
      own: ['mood'],
    })
    expect(names(withoutData)).toEqual({ heart: ['hrv_sdnn', 'hr_zone_1_sec'], sleep: ['sleep_score'] })
    expect(yours.map((group) => group.name)).toEqual(['Your own', 'Heart', 'Without a definition'])
  })

  it('finds by name, display name and description, whatever the case and accents', () => {
    expect(names(metricSections(list, ' kansla ').yours)).toEqual({ own: ['mood'] })
    expect(names(metricSections(list, 'HRV_SLEEP').yours)).toEqual({ heart: ['hrv_sleep'] })
    expect(names(metricSections(list, 'hrv sdnn').withoutData)).toEqual({ heart: ['hrv_sdnn'] })
    expect(metricSections(list, 'nothing')).toEqual({ withoutData: [], yours: [] })
  })

  it('keeps a derived metric where it belongs when the search leaves out what it is derived from', () => {
    expect(names(metricSections(list, 'hrv (sleep)').yours)).toEqual({ heart: ['hrv_sleep'] })
  })
})

describe('catalogMetricGroups', () => {
  const catalog = {
    entries: [
      catalogEntry('ldl_cholesterol', {
        aliases: ['LDL', 'bad cholesterol'],
        display_name: 'LDL cholesterol',
      }),
      catalogEntry('hdl_cholesterol', { in_use: true }),
      catalogEntry('tsh', { group: 'thyroid' }),
    ],
    groups: [
      { key: 'lipids' as const, name: 'Lipids' },
      { key: 'glucose' as const, name: 'Glucose' },
      { key: 'thyroid' as const, name: 'Thyroid' },
    ],
    version: '1',
  }

  it('leaves out metrics in use and groups without any', () => {
    expect(names(catalogMetricGroups(catalog, ''))).toEqual({ lipids: ['ldl_cholesterol'], thyroid: ['tsh'] })
  })

  it('finds by alias', () => {
    expect(names(catalogMetricGroups(catalog, 'bad chol'))).toEqual({ lipids: ['ldl_cholesterol'] })
  })

  it('adds a metric with its catalogue name as description', () => {
    expect(catalogMetricBody(catalog.entries[0]!)).toEqual({
      description: 'LDL cholesterol',
      name: 'ldl_cholesterol',
      unit: 'mmol/L',
    })
  })
})

describe('shownDescription', () => {
  it('is left out when it only repeats the name', () => {
    expect(
      shownDescription(metric('a', { description: 'crp level', display_name: 'CRP Level' })),
    ).toBeUndefined()
    expect(shownDescription(metric('a', { description: 'Morning, 1 to 10', display_name: 'Mood' }))).toBe(
      'Morning, 1 to 10',
    )
    expect(shownDescription(metric('a'))).toBeUndefined()
  })
})

describe('the add form', () => {
  const form = (over: Partial<typeof EMPTY_METRIC_FORM>) => ({ ...EMPTY_METRIC_FORM, ...over })

  it('makes the identifier from the display name until it is edited', () => {
    expect(formMetricName(form({ displayName: 'Morning mood' }))).toBe('morning_mood')
    expect(formMetricName(form({ displayName: 'Morning mood', name: 'mood' }))).toBe('mood')
  })

  it('adds a metric of its own, with the display name only when it says more than the identifier', () => {
    expect(metricFormResult(form({ displayName: 'Mood', max: '10', min: '0', unit: ' score ' }))).toEqual({
      body: {
        aggregation: 'avg',
        better: 'neutral',
        max_value: 10,
        min_value: 0,
        name: 'mood',
        separate_metric: true,
        unit: 'score',
      },
    })
    expect(metricFormResult(form({ displayName: 'CRP level', unit: 'mg/L' }))).toMatchObject({
      body: { description: 'CRP level', name: 'crp_level' },
    })
  })

  it('says what is wrong, and nothing while it is only not filled in', () => {
    expect(metricFormResult(form({}))).toEqual({ problem: null })
    expect(metricFormResult(form({ displayName: 'Mood' }))).toEqual({ problem: null })
    expect(metricFormResult(form({ displayName: '6 min walk', unit: 'm' }))).toMatchObject({
      problem: expect.stringContaining('starting with a letter'),
    })
    expect(metricFormResult(form({ name: 'a'.repeat(51), unit: 'm' }))).toMatchObject({
      problem: expect.stringContaining('50'),
    })
    expect(metricFormResult(form({ name: 'a', unit: 'm'.repeat(21) }))).toMatchObject({
      problem: expect.stringContaining('20'),
    })
    expect(metricFormResult(form({ max: '1', min: '2', name: 'a', unit: 'm' }))).toMatchObject({
      problem: expect.stringContaining('above'),
    })
  })

  it('defines a metric again with the unit its values have', () => {
    const redefined = redefineForm('old_thing', list.metrics)
    expect(redefined).toMatchObject({ displayName: 'Old Thing', name: 'old_thing', unit: 'ms' })
    expect(metricFormResult(redefined)).toMatchObject({ body: { name: 'old_thing', unit: 'ms' } })
    expect(metricFormResult(redefined)).not.toHaveProperty('body.description')
  })
})

describe('metricSuggestions', () => {
  const entries = [
    catalogEntry('hrv_index'),
    catalogEntry('mood', { aliases: ['humör'], in_use: true }),
    catalogEntry('hrv'),
  ]
  const suggest = (displayName: string) => {
    const { catalog, existing } = metricSuggestions(list.metrics, entries, {
      ...EMPTY_METRIC_FORM,
      displayName,
    })
    return { catalog: catalog.map((e) => e.name), existing: existing.map((e) => e.name) }
  }

  it('offers catalogue metrics, the exact match first, and the ones there are', () => {
    expect(suggest('HRV')).toEqual({
      catalog: ['hrv', 'hrv_index'],
      existing: ['hrv_rmssd', 'hrv_sleep', 'hrv_sdnn'],
    })
  })

  it('finds a metric in use by its catalogue alias', () => {
    expect(suggest('humor')).toEqual({ catalog: [], existing: ['mood'] })
  })

  it('offers nothing for an empty form or the metric being defined again', () => {
    expect(suggest(' ')).toEqual({ catalog: [], existing: [] })
    expect(suggest('old thing')).toEqual({ catalog: [], existing: [] })
  })
})
