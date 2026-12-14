import {
  activityImpactQuerySchema,
  formatImpactFilters,
  IMPACT_NO_VALUE_KEY,
  impactBreakdownError,
  impactDurationBucketsError,
  impactFieldGroupsError,
  impactFieldGroupWordsError,
  impactFieldPath,
  impactTimeBucketsError,
  isImpactDimension,
  MAX_IMPACT_FILTERS,
  parseImpactBucketLimits,
  parseImpactFieldGroups,
  parseImpactFilters,
} from '@aurboda/api-spec'
import { describe, expect, test } from 'vitest'

describe('isImpactDimension and impactFieldPath', () => {
  test('the fixed dimensions and well-formed field paths', () => {
    for (const dimension of [
      'duration',
      'time_of_day',
      'sleep',
      'type',
      'year',
      'field:session_name',
      'field:sets.exercise',
    ]) {
      expect(isImpactDimension(dimension)).toBe(true)
    }
    for (const dimension of ['weather', 'field:', 'field:Session', 'field:a.b.c', 'field:session name', '']) {
      expect(isImpactDimension(dimension)).toBe(false)
    }
    expect(impactFieldPath('field:sets.exercise')).toBe('sets.exercise')
    expect(impactFieldPath('duration')).toBeNull()
  })

  test('the query schema rejects an unknown breakdown', () => {
    expect(activityImpactQuerySchema.safeParse({ activity_type: 'tag', breakdown: 'sleep' }).success).toBe(
      true,
    )
    expect(activityImpactQuerySchema.safeParse({ activity_type: 'tag', breakdown: 'weather' }).success).toBe(
      false,
    )
  })
})

describe('parseImpactBucketLimits', () => {
  test('blank is null, numbers are trimmed, anything else fails validation', () => {
    expect(parseImpactBucketLimits(undefined)).toBeNull()
    expect(parseImpactBucketLimits(' ')).toBeNull()
    expect(parseImpactBucketLimits(' 15, 30 ,60')).toEqual([15, 30, 60])
    expect(parseImpactBucketLimits('15,,30')).toEqual([Number.NaN])
    expect(parseImpactBucketLimits('15,abc')).toEqual([Number.NaN])
    expect(impactDurationBucketsError([Number.NaN])).not.toBeNull()
  })
})

describe('bucket limit validation', () => {
  test('duration limits are 1 to 6 ascending whole minutes from 1 to 1440', () => {
    expect(impactDurationBucketsError([15, 30, 60])).toBeNull()
    expect(impactDurationBucketsError([1440])).toBeNull()
    expect(impactDurationBucketsError([])).toMatch(/1 to 6/)
    expect(impactDurationBucketsError([1, 2, 3, 4, 5, 6, 7])).toMatch(/1 to 6/)
    expect(impactDurationBucketsError([0, 30])).toMatch(/from 1 to 1440/)
    expect(impactDurationBucketsError([15.5])).toMatch(/whole numbers/)
    expect(impactDurationBucketsError([30, 30])).toMatch(/strictly ascending/)
  })

  test('time limits are ascending whole hours from 0 to 23', () => {
    expect(impactTimeBucketsError([0, 6, 12, 18])).toBeNull()
    expect(impactTimeBucketsError([22])).toBeNull()
    expect(impactTimeBucketsError([6, 24])).toMatch(/from 0 to 23/)
    expect(impactTimeBucketsError([22, 6])).toMatch(/strictly ascending/)
  })
})

describe('impact filter strings', () => {
  test('format and parse round-trip awkward keys', () => {
    const filters = [
      { dimension: 'duration', keys: ['15-30', '30-60'] },
      { dimension: 'sleep', keys: ['none'] },
      { dimension: 'field:session_name', keys: ['Morning flow', 'a,b;c:d%e', IMPACT_NO_VALUE_KEY] },
    ]
    const raw = formatImpactFilters(filters)
    expect(raw).toBe(
      'duration:15-30,30-60;sleep:none;field:session_name:Morning%20flow,a%2Cb%3Bc%3Ad%25e,(none)',
    )
    expect(parseImpactFilters(raw)).toEqual(filters)
  })

  test('the type and year dimensions round-trip', () => {
    const filters = [
      { dimension: 'year', keys: ['2024', '2025'] },
      { dimension: 'type', keys: ['trail_running'] },
    ]
    const raw = formatImpactFilters(filters)
    expect(raw).toBe('year:2024,2025;type:trail_running')
    expect(parseImpactFilters(raw)).toEqual(filters)
  })

  test('blank is no filters; the same dimension twice merges its keys', () => {
    expect(parseImpactFilters(undefined)).toEqual([])
    expect(parseImpactFilters('  ')).toEqual([])
    expect(parseImpactFilters('sleep:none;sleep:after,none')).toEqual([
      { dimension: 'sleep', keys: ['none', 'after'] },
    ])
  })

  test('malformed strings are null', () => {
    expect(parseImpactFilters('weather:sunny')).toBeNull()
    expect(parseImpactFilters('duration')).toBeNull()
    expect(parseImpactFilters('duration:')).toBeNull()
    expect(parseImpactFilters('duration:15-30,')).toBeNull()
    expect(parseImpactFilters('field:session_name')).toBeNull()
    expect(parseImpactFilters('field:session_name:%E0%A4%A')).toBeNull()
    const tooMany = Array.from({ length: MAX_IMPACT_FILTERS + 1 }, (_, i) => `field:f${i}:x`).join(';')
    expect(parseImpactFilters(tooMany)).toBeNull()
  })
})

describe('impactBreakdownError', () => {
  test('refuses only a duration breakdown of meal_sensitivity', () => {
    expect(impactBreakdownError('meal_sensitivity', 'duration')).toMatch(/meal_sensitivity/)
    expect(impactBreakdownError('meal_sensitivity', 'time_of_day')).toBeNull()
    expect(impactBreakdownError('meal_sensitivity', undefined)).toBeNull()
    expect(impactBreakdownError('activity_type', 'duration')).toBeNull()
  })
})

describe('parseImpactFieldGroups', () => {
  test('absent or blank is null', () => {
    expect(parseImpactFieldGroups(undefined)).toBeNull()
    expect(parseImpactFieldGroups('  ')).toBeNull()
  })

  test('words are trimmed, blank ones dropped, and the same word folded is kept once', () => {
    expect(parseImpactFieldGroups(' flow , ,morning stretch,')).toEqual(['flow', 'morning stretch'])
    expect(parseImpactFieldGroups('Flow, flów, yin')).toEqual(['Flow', 'yin'])
  })
})

describe('field_groups validation', () => {
  test('1 to 8 words', () => {
    expect(impactFieldGroupWordsError([])).toMatch(/1 to 8 words/)
    expect(impactFieldGroupWordsError(Array.from({ length: 9 }, (_, i) => `w${i}`))).toMatch(/1 to 8 words/)
    expect(impactFieldGroupWordsError(Array.from({ length: 8 }, (_, i) => `w${i}`))).toBeNull()
  })

  test('a word is at most 50 characters with a letter or digit, and not a reserved key', () => {
    expect(impactFieldGroupWordsError(['a'.repeat(50)])).toBeNull()
    expect(impactFieldGroupWordsError(['a'.repeat(51)])).toMatch(/at most 50/)
    expect(impactFieldGroupWordsError(['--'])).toMatch(/letter or digit/)
    expect(impactFieldGroupWordsError(['(other)'])).toMatch(/\(other\)/)
    expect(impactFieldGroupWordsError([IMPACT_NO_VALUE_KEY])).toMatch(/\(none\)/)
  })

  test('field_groups needs a breakdown by a data field', () => {
    expect(impactFieldGroupsError(['flow'], 'field:session_name')).toBeNull()
    expect(impactFieldGroupsError(['flow'], 'duration')).toMatch(/breakdown by a data field/)
    expect(impactFieldGroupsError(['flow'], undefined)).toMatch(/breakdown by a data field/)
    expect(impactFieldGroupsError(['(other)'], 'field:session_name')).toMatch(/\(other\)/)
  })
})
