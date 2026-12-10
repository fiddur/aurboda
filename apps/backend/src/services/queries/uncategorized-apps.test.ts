import { describe, expect, test, vi } from 'vitest'

import { getUncategorizedApps, type UncategorizedAppsDeps } from './uncategorized-apps.ts'

const row = (activity: string, minutes: number, title?: string, lastSeen = '2026-10-02T09:00:00Z') => ({
  activity,
  last_seen: new Date(lastSeen),
  record_count: 2,
  title,
  total_duration_sec: minutes * 60,
})

const deps = (rows: (ReturnType<typeof row> & { is_site?: true })[]): UncategorizedAppsDeps => ({
  getUncategorizedAppTitles: vi.fn().mockResolvedValue(rows),
})

const window = { end: new Date('2026-11-01T00:00:00Z'), start: new Date('2026-10-01T00:00:00Z') }
const options = { limit: 50, titles: 5 }

describe('getUncategorizedApps', () => {
  test('groups the rows per app and sums them', async () => {
    const d = deps([
      row('Firefox', 10, 'Inbox', '2026-10-02T09:00:00Z'),
      row('Firefox', 20, 'News', '2026-10-05T09:00:00Z'),
      row('Firefox', 5, undefined, '2026-10-03T09:00:00Z'),
    ])

    const result = await getUncategorizedApps('u', window, options, d)

    expect(d.getUncategorizedAppTitles).toHaveBeenCalledWith('u', window.start, window.end)
    expect(result).toEqual({
      distinct_apps: 1,
      items: [
        {
          activity: 'Firefox',
          last_seen: '2026-10-05T09:00:00.000Z',
          record_count: 6,
          title_count: 2,
          titles: [
            {
              last_seen: '2026-10-05T09:00:00.000Z',
              record_count: 2,
              title: 'News',
              total_duration_sec: 1200,
            },
            {
              last_seen: '2026-10-02T09:00:00.000Z',
              record_count: 2,
              title: 'Inbox',
              total_duration_sec: 600,
            },
          ],
          total_duration_sec: 2100,
        },
      ],
      total_duration_sec: 2100,
    })
  })

  test('orders titles by time, then by title, and caps them', async () => {
    const d = deps([row('Firefox', 5, 'b'), row('Firefox', 10, 'c'), row('Firefox', 5, 'a')])

    const result = await getUncategorizedApps('u', window, { limit: 50, titles: 2 }, d)

    expect(result.items[0].titles.map((t) => t.title)).toEqual(['c', 'a'])
    expect(result.items[0].title_count).toBe(3)
  })

  test('returns no titles with titles: 0, but still counts them', async () => {
    const d = deps([row('Firefox', 5, 'a'), row('Firefox', 5, 'b')])

    const result = await getUncategorizedApps('u', window, { limit: 50, titles: 0 }, d)

    expect(result.items[0].titles).toEqual([])
    expect(result.items[0].title_count).toBe(2)
  })

  test('marks a site, and only a site, with is_site', async () => {
    const d = deps([
      row('Firefox', 10, 'Inbox'),
      { ...row('Firefox', 20, 'news.example'), is_site: true as const },
    ])

    const result = await getUncategorizedApps('u', window, options, d)

    expect(result.items[0].titles.map(({ is_site, title }) => ({ is_site, title }))).toEqual([
      { is_site: true, title: 'news.example' },
      { is_site: undefined, title: 'Inbox' },
    ])
    expect(result.items[0].titles[1]).not.toHaveProperty('is_site')
  })

  test('orders apps by time, then by name', async () => {
    const d = deps([row('Slack', 10), row('Alacritty', 10), row('Firefox', 30)])

    const result = await getUncategorizedApps('u', window, options, d)

    expect(result.items.map((a) => a.activity)).toEqual(['Firefox', 'Alacritty', 'Slack'])
  })

  test('cuts to the limit, counting totals before the cut', async () => {
    const d = deps([row('Firefox', 30), row('Slack', 20), row('Terminal', 10)])

    const result = await getUncategorizedApps('u', window, { limit: 2, titles: 5 }, d)

    expect(result.items.map((a) => a.activity)).toEqual(['Firefox', 'Slack'])
    expect(result.distinct_apps).toBe(3)
    expect(result.total_duration_sec).toBe(3600)
  })

  test('returns an empty result when nothing is uncategorized', async () => {
    const result = await getUncategorizedApps('u', window, options, deps([]))

    expect(result).toEqual({ distinct_apps: 0, items: [], total_duration_sec: 0 })
  })
})
