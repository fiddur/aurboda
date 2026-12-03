import type { UncategorizedApp } from '@aurboda/api-spec'

import { describe, expect, test } from 'vitest'

import {
  filterUncategorizedApps,
  formatDuration,
  hideCategorized,
  periodWindow,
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

describe('hideCategorized', () => {
  const apps = [
    app('Firefox', ['Inbox - Proton Mail', 'News', 'Proton Drive']),
    app('Slack'),
    app('org.gnome.Terminal'),
  ]

  test('returns the apps unchanged without patterns', () => {
    expect(hideCategorized(apps, [])).toBe(apps)
  })

  test('drops an app whose name matches, ignoring case when asked', () => {
    expect(hideCategorized(apps, [{ ignoreCase: true, regex: 'slack' }]).map((a) => a.activity)).toEqual([
      'Firefox',
      'org.gnome.Terminal',
    ])
    expect(hideCategorized(apps, [{ ignoreCase: false, regex: 'slack' }])).toHaveLength(3)
  })

  test('drops the matching titles and lowers the title count by as many', () => {
    const [firefox] = hideCategorized(apps, [{ ignoreCase: true, regex: 'proton' }])

    expect(firefox.titles.map((t) => t.title)).toEqual(['News'])
    expect(firefox.title_count).toBe(1)
  })

  test('matches an escaped term literally', () => {
    expect(
      hideCategorized(apps, [{ ignoreCase: true, regex: 'org\\.gnome\\.Terminal' }]).map((a) => a.activity),
    ).toEqual(['Firefox', 'Slack'])
  })

  test('ignores an invalid pattern', () => {
    expect(
      hideCategorized(apps, [
        { ignoreCase: true, regex: '(' },
        { ignoreCase: true, regex: 'Slack' },
      ]),
    ).toHaveLength(2)
  })
})
