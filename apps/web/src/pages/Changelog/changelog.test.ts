import type { ChangelogRelease } from '@aurboda/api-spec'

import { describe, expect, test } from 'vitest'

import { releaseDateLabel, releasesOfPages, titleSentence } from './changelog'

describe('releaseDateLabel', () => {
  test('writes the date out as the local calendar day', () => {
    expect(releaseDateLabel('2026-12-03', 'en-GB')).toBe('3 December 2026')
    expect(releaseDateLabel('2026-01-01', 'en-US')).toBe('January 1, 2026')
  })
})

describe('titleSentence', () => {
  test('adds a full stop only when the title has no closing punctuation', () => {
    expect(titleSentence('Garmin syncs again')).toBe('Garmin syncs again.')
    expect(titleSentence('Did you know?')).toBe('Did you know?')
    expect(titleSentence('Faster!')).toBe('Faster!')
  })
})

describe('releasesOfPages', () => {
  const release = (id: string): ChangelogRelease => ({ date: id.slice(0, 10), id, items: [] })

  test('joins the pages in order, each release once', () => {
    const pages = [
      { next_before: '2026-12-01', releases: [release('2026-12-03'), release('2026-12-01')], success: true },
      { next_before: null, releases: [release('2026-12-01'), release('2026-11-20')], success: true },
    ]
    expect(releasesOfPages(pages).map((r) => r.id)).toEqual(['2026-12-03', '2026-12-01', '2026-11-20'])
  })
})
