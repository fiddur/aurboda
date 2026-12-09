import type { UncategorizedApp, UncategorizedApps } from '@aurboda/api-spec'

import { describe, expect, test } from 'vitest'

import {
  addedPattern,
  filterUncategorizedApps,
  formatDuration,
  hideCategorized,
  periodWindow,
  titleCountLabel,
  UNCATEGORIZED_PERIODS,
} from './uncategorizedModel'

const app = (activity: string, titles: string[] = []): UncategorizedApp => ({
  activity,
  last_seen: '2026-11-01T00:00:00.000Z',
  record_count: 1,
  title_count: titles.length,
  titles: titles.map((title) => ({
    last_seen: '2026-11-01T00:00:00.000Z',
    record_count: 1,
    title,
    total_duration_sec: 60,
  })),
  total_duration_sec: 60,
})

describe('periodWindow', () => {
  const now = new Date('2026-12-03T12:00:00Z')

  test('reaches back the given number of days', () => {
    expect(periodWindow(7, now)).toEqual({ end: now, start: new Date('2026-11-26T12:00:00Z') })
  })

  test('starts at the Unix epoch for all time', () => {
    expect(periodWindow(null, now)).toEqual({ end: now, start: new Date(0) })
  })

  test('offers all time as the last period', () => {
    expect(UNCATEGORIZED_PERIODS.at(-1)).toEqual({ days: null, label: 'All time' })
  })
})

describe('filterUncategorizedApps', () => {
  const apps = [app('Firefox', ['Inbox - Proton Mail']), app('Slack'), app('Terminal', ['vim notes'])]

  test('returns every app without a search', () => {
    expect(filterUncategorizedApps(apps, '  ')).toBe(apps)
  })

  test('matches the app name or a title, ignoring case', () => {
    expect(filterUncategorizedApps(apps, 'SLACK').map((a) => a.activity)).toEqual(['Slack'])
    expect(filterUncategorizedApps(apps, 'proton').map((a) => a.activity)).toEqual(['Firefox'])
  })
})

describe('formatDuration', () => {
  test('shows hours and minutes, or minutes alone', () => {
    expect(formatDuration(3 * 3600 + 5 * 60)).toBe('3h 5m')
    expect(formatDuration(59 * 60)).toBe('59m')
  })
})

describe('addedPattern', () => {
  test("escapes the term and takes the category's own case setting", () => {
    expect(addedPattern({ ignore_case: false }, 'C++ (IDE)')).toEqual({
      ignoreCase: false,
      regex: 'C\\+\\+ \\(IDE\\)',
    })
    expect(addedPattern({ ignore_case: true }, 'Slack')).toEqual({ ignoreCase: true, regex: 'Slack' })
  })
})

describe('hideCategorized', () => {
  const data = (items: UncategorizedApp[]): UncategorizedApps => ({
    distinct_apps: items.length + 4,
    items,
    total_duration_sec: items.reduce((sum, a) => sum + a.total_duration_sec, 0) + 1000,
  })
  const firefox = {
    ...app('Firefox', ['Inbox - Proton Mail', 'News', 'Proton Drive']),
    record_count: 3,
    total_duration_sec: 300,
  }
  const all = data([firefox, app('Slack'), app('org.gnome.Terminal')])
  const names = (result: UncategorizedApps) => result.items.map((a) => a.activity)

  test('returns the data unchanged without patterns', () => {
    expect(hideCategorized(all, [])).toBe(all)
  })

  test('drops an app whose name matches, ignoring case when asked', () => {
    expect(names(hideCategorized(all, [{ ignoreCase: true, regex: 'slack' }]))).toEqual([
      'Firefox',
      'org.gnome.Terminal',
    ])
    expect(hideCategorized(all, [{ ignoreCase: false, regex: 'slack' }]).items).toHaveLength(3)
  })

  test('takes a dropped app out of the summary', () => {
    const result = hideCategorized(all, [{ ignoreCase: true, regex: 'slack' }])

    expect(result.distinct_apps).toBe(all.distinct_apps - 1)
    expect(result.total_duration_sec).toBe(all.total_duration_sec - 60)
  })

  test("drops the matching titles, and their time and records from the app's and the summary's", () => {
    const result = hideCategorized(all, [{ ignoreCase: true, regex: 'proton' }])
    const [shown] = result.items

    expect(shown.titles.map((t) => t.title)).toEqual(['News'])
    expect(shown.title_count).toBe(1)
    expect(shown.total_duration_sec).toBe(300 - 120)
    expect(shown.record_count).toBe(1)
    expect(result.distinct_apps).toBe(all.distinct_apps)
    expect(result.total_duration_sec).toBe(all.total_duration_sec - 120)
  })

  test('drops an app all of whose time was in the matching titles', () => {
    const titled = data([app('Firefox', ['Inbox - Proton Mail']), app('Slack')])
    const result = hideCategorized(titled, [{ ignoreCase: true, regex: 'proton' }])

    expect(names(result)).toEqual(['Slack'])
    expect(result.distinct_apps).toBe(titled.distinct_apps - 1)
    expect(result.total_duration_sec).toBe(titled.total_duration_sec - 60)
  })

  test('matches an escaped term literally', () => {
    expect(names(hideCategorized(all, [{ ignoreCase: true, regex: 'org\\.gnome\\.Terminal' }]))).toEqual([
      'Firefox',
      'Slack',
    ])
  })

  test('ignores an invalid pattern', () => {
    expect(
      hideCategorized(all, [
        { ignoreCase: true, regex: '(' },
        { ignoreCase: true, regex: 'Slack' },
      ]).items,
    ).toHaveLength(2)
  })
})

describe('titleCountLabel', () => {
  test('says sites when every entry is a site, titles when none is, both when mixed', () => {
    expect(titleCountLabel(2, [{ is_site: true }, { is_site: true }])).toBe('2 sites')
    expect(titleCountLabel(1, [{ is_site: true }])).toBe('1 site')
    expect(titleCountLabel(2, [{}, { is_site: false }])).toBe('2 titles')
    expect(titleCountLabel(1, [{}])).toBe('1 title')
    expect(titleCountLabel(5, [{ is_site: true }, {}])).toBe('5 titles and sites')
  })

  test('says titles when no entry is listed', () => {
    expect(titleCountLabel(3, [])).toBe('3 titles')
  })
})
