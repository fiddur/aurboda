import { describe, expect, test } from 'vitest'

import {
  axisLabelIndexes,
  barPercent,
  bucketAxisLabel,
  bucketLabel,
  formatChange,
  hrefWithQuery,
  kindsFromQuery,
  kindsQuery,
  mediaArtistHref,
  percentChange,
  playsText,
  toggleKind,
} from './mediaView'

describe('kinds in the URL', () => {
  test('absent is music only', () => {
    expect(kindsFromQuery(undefined)).toEqual(['music'])
  })

  test('empty is none picked', () => {
    expect(kindsFromQuery('')).toEqual([])
  })

  test('reads kinds in a fixed order and drops unknown ones', () => {
    expect(kindsFromQuery('unsorted,music,podcast')).toEqual(['music', 'unsorted'])
  })

  test('writes nothing for the default and an empty value for none', () => {
    expect(kindsQuery(['music'])).toBeUndefined()
    expect(kindsQuery([])).toBe('')
    expect(kindsQuery(['video', 'music'])).toBe('music,video')
  })

  test('toggling adds in order and removes', () => {
    expect(toggleKind(['video'], 'music')).toEqual(['music', 'video'])
    expect(toggleKind(['music', 'video'], 'music')).toEqual(['video'])
  })
})

describe('hrefWithQuery', () => {
  test('keeps the other parameters and drops undefined ones', () => {
    expect(
      hrefWithQuery('/media', { embed: '1', period: '7d' }, { from: '2026-01-01', period: undefined }),
    ).toBe('/media?embed=1&from=2026-01-01')
  })

  test('leaves no question mark for an empty query', () => {
    expect(hrefWithQuery('/media', { period: '7d' }, { period: undefined })).toBe('/media')
  })
})

describe('mediaArtistHref', () => {
  test('encodes the artist', () => {
    expect(mediaArtistHref('The Made/Up & Band')).toBe('/media/artist/The%20Made%2FUp%20%26%20Band')
  })
})

describe('percentChange', () => {
  test('rounds to whole percent', () => {
    expect(percentChange(120, 100)).toBe(20)
    expect(percentChange(50, 150)).toBe(-67)
  })

  test('is null without a previous total', () => {
    expect(percentChange(10, 0)).toBeNull()
  })

  test('formats with a sign for growth', () => {
    expect(formatChange(20)).toBe('+20%')
    expect(formatChange(-5)).toBe('-5%')
    expect(formatChange(0)).toBe('0%')
  })
})

describe('barPercent', () => {
  test('is relative to the largest value', () => {
    expect(barPercent(50, 200)).toBe(25)
    expect(barPercent(200, 200)).toBe(100)
  })

  test('shows a sliver for few plays and nothing for none', () => {
    expect(barPercent(1, 100_000)).toBe(1)
    expect(barPercent(0, 10)).toBe(0)
    expect(barPercent(5, 0)).toBe(0)
  })
})

describe('axisLabelIndexes', () => {
  test('labels every bar when there are few', () => {
    expect(axisLabelIndexes(4)).toEqual([0, 1, 2, 3])
  })

  test('labels the first, the last and evenly between', () => {
    expect(axisLabelIndexes(13)).toEqual([0, 4, 8, 12])
    expect(axisLabelIndexes(13, 5)).toEqual([0, 3, 6, 9, 12])
    expect(axisLabelIndexes(31, 4)).toEqual([0, 10, 20, 30])
  })

  test('labels nothing without bars', () => {
    expect(axisLabelIndexes(0)).toEqual([])
  })
})

describe('bucket labels', () => {
  test('in words for the tooltip', () => {
    expect(bucketLabel('2026-03-01', 'month')).toBe('March 2026')
    expect(bucketLabel('2026-03-02', 'week')).toBe('Week of 2 Mar 2026')
    expect(bucketLabel('2026-03-02', 'day')).toBe('2 Mar 2026')
    expect(bucketLabel('2026-01-01', 'year')).toBe('2026')
  })

  test('short for the axis', () => {
    expect(bucketAxisLabel('2026-03-01', 'month')).toBe('Mar 26')
    expect(bucketAxisLabel('2026-03-02', 'day')).toBe('2 Mar')
  })

  test('plays in words', () => {
    expect(playsText(1)).toBe('1 play')
    expect(playsText(813)).toBe('813 plays')
  })
})
