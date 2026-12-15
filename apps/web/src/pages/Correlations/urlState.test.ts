import { describe, expect, test } from 'vitest'

import {
  type AnalyzeState,
  DEFAULT_ANALYZE_STATE,
  DEFAULT_EXPLORE_STATE,
  decodeSelector,
  encodeSelector,
  isExploreRunnable,
  parseAnalyzeState,
  urlShowsAnalyzeState,
  withAnalyzeState,
} from './urlState'

const BASE = 'https://aurboda.example/correlations'

const FULL: AnalyzeState = {
  breakdown: 'field:session_name',
  breakdownMetric: 'body_battery',
  control: true,
  days: 60,
  explore: {
    days: 120,
    denominator: 'all',
    end: '2026-06-30',
    gap: 5,
    lagDays: 2,
    lags: '12h,24h',
    minMinutes: '',
    mode: 'continuous',
    nutrition: 'complete_only',
    outcome: { kind: 'metric', metric: 'sleep_score' },
    outcomeSource: 'tag',
    outcomeValue: 'headache',
    start: '2026-01-01',
    trigger: { kind: 'nutrition', nutrient: 'carbs' },
  },
  extras: ['body_battery'],
  fieldGroups: ['flow', 'yin'],
  filters: [
    { dimension: 'duration', keys: ['15-30', '30-60'] },
    { dimension: 'field:session_name', keys: ['Morning flow'] },
  ],
  hours: [6, 22],
  impactDays: 1825,
  item: { name: 'breathwork', type: 'activity_type' },
  lengths: [10, 20, 45],
  metrics: ['hrv', 'stress'],
  tab: 'explore',
  window: 120,
}

const searchOf = (path: string) => new URL(path, BASE).search

describe('parseAnalyzeState', () => {
  test('is the default state for a plain URL', () => {
    expect(parseAnalyzeState('')).toEqual(DEFAULT_ANALYZE_STATE)
  })

  test('reads every param', () => {
    const search =
      '?tab=explore&days=60&impact_days=1825&window=120&metrics=hrv,stress,body_battery&item=breathwork&item_type=activity_type' +
      '&mode=continuous&trigger=nutrition:carbs&outcome=metric:sleep_score&outcome_source=tag' +
      '&outcome_value=headache&lags=12h,24h&lag_days=2&gap=5&nutrition=complete_only&denominator=all' +
      '&start=2026-01-01&end=2026-06-30&explore_days=120&breakdown=field:session_name&lengths=10,20,45' +
      '&hours=6,22&filter=duration:15-30,30-60;field:session_name:Morning%2520flow&breakdown_metric=body_battery' +
      '&control=same_time&groups=flow,yin'
    expect(parseAnalyzeState(search)).toEqual(FULL)
  })

  test('falls back to defaults for invalid values', () => {
    const state = parseAnalyzeState(
      '?tab=hrv&days=45&window=7&metrics=Sleep,,&item_type=activity_type&mode=x&trigger=bogus:x' +
        '&outcome=nutrition:sugar&gap=-1&lag_days=abc&nutrition=some&start=yesterday&explore_days=0' +
        '&impact_days=400',
    )
    expect(state).toEqual(DEFAULT_ANALYZE_STATE)
  })

  test('needs both item and a valid item_type', () => {
    expect(parseAnalyzeState('?item=Office').item).toBeNull()
    expect(parseAnalyzeState('?item=Office&item_type=planet').item).toBeNull()
    expect(parseAnalyzeState('?item=Office&item_type=location').item).toEqual({
      name: 'Office',
      type: 'location',
    })
  })

  test('orders metrics canonically and drops unknown ones', () => {
    expect(parseAnalyzeState('?metrics=stress,steps,hr').metrics).toEqual(['hr', 'stress'])
  })

  test('other metric names are extras: at most four, valid, not cumulative or one of the three', () => {
    const state = parseAnalyzeState(
      '?metrics=hr,body_battery,Bad-Name,steps,heart_rate,spo2,body_battery,respiratory_rate,mood,skin_temp',
    )
    expect(state.metrics).toEqual(['hr'])
    expect(state.extras).toEqual(['body_battery', 'spo2', 'respiratory_rate', 'mood'])
  })

  test('extras alone leave the three off', () => {
    expect(parseAnalyzeState('?metrics=body_battery')).toMatchObject({
      extras: ['body_battery'],
      metrics: [],
    })
  })

  test('falls back to the default limits for invalid lengths and hours', () => {
    const state = parseAnalyzeState('?lengths=30,15&hours=0,25')
    expect(state.lengths).toEqual(DEFAULT_ANALYZE_STATE.lengths)
    expect(state.hours).toEqual(DEFAULT_ANALYZE_STATE.hours)
    expect(parseAnalyzeState('?lengths=abc').lengths).toEqual(DEFAULT_ANALYZE_STATE.lengths)
  })

  test('drops an invalid breakdown and breakdown metric', () => {
    expect(parseAnalyzeState('?breakdown=planet').breakdown).toBe('')
    expect(parseAnalyzeState('?breakdown=field:').breakdown).toBe('')
    expect(parseAnalyzeState('?breakdown=sleep').breakdown).toBe('sleep')
    expect(parseAnalyzeState('?breakdown_metric=Bad-Name').breakdownMetric).toBe('')
  })

  test('control is on only for same_time', () => {
    expect(parseAnalyzeState('?control=same_time').control).toBe(true)
    expect(parseAnalyzeState('').control).toBe(false)
    expect(parseAnalyzeState('?control=yesterday').control).toBe(false)
  })

  test('impact_days is one of the long periods, else follows the table', () => {
    expect(parseAnalyzeState('?impact_days=365').impactDays).toBe(365)
    expect(parseAnalyzeState('?impact_days=3650').impactDays).toBe(3650)
    expect(parseAnalyzeState('?impact_days=30').impactDays).toBeNull()
    expect(parseAnalyzeState('?impact_days=abc').impactDays).toBeNull()
    expect(parseAnalyzeState('').impactDays).toBeNull()
  })

  test('the type and year dimensions round-trip as breakdown and filter', () => {
    const state = parseAnalyzeState('?breakdown=year&filter=type:trail_running;year:2024,2025')
    expect(state.breakdown).toBe('year')
    expect(state.filters).toEqual([
      { dimension: 'type', keys: ['trail_running'] },
      { dimension: 'year', keys: ['2024', '2025'] },
    ])
    expect(withAnalyzeState(BASE, state)).toBe(
      '/correlations?breakdown=year&filter=type:trail_running;year:2024,2025',
    )
  })

  test('groups are the words of a data-field breakdown', () => {
    expect(parseAnalyzeState('?breakdown=field:session_name&groups=flow,%20Yin').fieldGroups).toEqual([
      'flow',
      'Yin',
    ])
    expect(parseAnalyzeState('?breakdown=duration&groups=flow').fieldGroups).toEqual([])
    expect(parseAnalyzeState('?groups=flow').fieldGroups).toEqual([])
    expect(parseAnalyzeState('?breakdown=field:session_name&groups=(other)').fieldGroups).toEqual([])
    expect(parseAnalyzeState('?breakdown=field:session_name&groups=a,b,c,d,e,f,g,h,i').fieldGroups).toEqual(
      [],
    )
  })

  test('a malformed filter gives no filters', () => {
    expect(parseAnalyzeState('?filter=planet:mars').filters).toEqual([])
    expect(parseAnalyzeState('?filter=duration:').filters).toEqual([])
  })

  test('defaults the denominator from the outcome source', () => {
    expect(parseAnalyzeState('').explore.denominator).toBe('all')
    expect(parseAnalyzeState('?outcome_source=tag').explore.denominator).toBe('known')
    expect(parseAnalyzeState('?outcome_source=tag&denominator=all').explore.denominator).toBe('all')
  })
})

describe('withAnalyzeState', () => {
  test('leaves a default state out of the URL', () => {
    expect(withAnalyzeState(BASE, DEFAULT_ANALYZE_STATE)).toBe('/correlations')
  })

  test('round trips', () => {
    expect(parseAnalyzeState(searchOf(withAnalyzeState(BASE, FULL)))).toEqual(FULL)
  })

  test('leaves commas and colons readable', () => {
    const state = {
      ...DEFAULT_ANALYZE_STATE,
      explore: { ...DEFAULT_EXPLORE_STATE, trigger: { kind: 'activity' as const, pattern: 'yoga' } },
      metrics: ['hr' as const, 'stress' as const],
    }
    expect(withAnalyzeState(BASE, state)).toBe('/correlations?metrics=hr,stress&trigger=activity:yoga')
  })

  test('leaves every slicing param out at its default', () => {
    const next = withAnalyzeState(`${BASE}?breakdown=sleep&lengths=5&hours=6&filter=sleep:none`, {
      ...DEFAULT_ANALYZE_STATE,
      hours: [0, 6, 12, 18],
      lengths: [15, 30, 60],
    })
    expect(next).toBe('/correlations')
  })

  test('writes the words of a field breakdown readably, and nothing without them', () => {
    const state = { ...DEFAULT_ANALYZE_STATE, breakdown: 'field:session_name' }
    expect(withAnalyzeState(BASE, state)).toBe('/correlations?breakdown=field:session_name')
    const grouped = withAnalyzeState(BASE, { ...state, fieldGroups: ['flow', 'yin', 'stretch'] })
    expect(grouped).toBe('/correlations?breakdown=field:session_name&groups=flow,yin,stretch')
    expect(parseAnalyzeState(searchOf(grouped)).fieldGroups).toEqual(['flow', 'yin', 'stretch'])
  })

  test('writes control only when on', () => {
    expect(withAnalyzeState(`${BASE}?control=same_time`, DEFAULT_ANALYZE_STATE)).toBe('/correlations')
    expect(withAnalyzeState(BASE, { ...DEFAULT_ANALYZE_STATE, control: true })).toBe(
      '/correlations?control=same_time',
    )
  })

  test('writes impact_days only when set', () => {
    expect(withAnalyzeState(`${BASE}?impact_days=365`, DEFAULT_ANALYZE_STATE)).toBe('/correlations')
    expect(withAnalyzeState(BASE, { ...DEFAULT_ANALYZE_STATE, impactDays: 730 })).toBe(
      '/correlations?impact_days=730',
    )
  })

  test('writes filters readably', () => {
    const state: AnalyzeState = {
      ...DEFAULT_ANALYZE_STATE,
      breakdown: 'duration',
      filters: [
        { dimension: 'duration', keys: ['15-30', '30-60'] },
        { dimension: 'sleep', keys: ['none'] },
      ],
    }
    expect(withAnalyzeState(BASE, state)).toBe(
      '/correlations?breakdown=duration&filter=duration:15-30,30-60;sleep:none',
    )
  })

  test('round trips a filter key holding a comma, a semicolon and a space', () => {
    const state: AnalyzeState = {
      ...DEFAULT_ANALYZE_STATE,
      filters: [{ dimension: 'field:session_name', keys: ['Slow, deep; long flow', 'Evening stretch'] }],
    }
    const next = withAnalyzeState(BASE, state)
    expect(next).toBe(
      '/correlations?filter=field:session_name:Slow%252C%2520deep%253B%2520long%2520flow,Evening%2520stretch',
    )
    expect(parseAnalyzeState(searchOf(next)).filters).toEqual(state.filters)
  })

  test('writes extras after the short keys', () => {
    const state = {
      ...DEFAULT_ANALYZE_STATE,
      extras: ['body_battery'],
      metrics: ['hr' as const, 'stress' as const],
    }
    expect(withAnalyzeState(BASE, state)).toBe('/correlations?metrics=hr,stress,body_battery')
  })

  test('omits the denominator when it is the outcome source default', () => {
    const state = {
      ...DEFAULT_ANALYZE_STATE,
      explore: { ...DEFAULT_EXPLORE_STATE, denominator: 'known' as const, outcomeSource: 'tag' as const },
    }
    expect(withAnalyzeState(BASE, state)).toBe('/correlations?outcome_source=tag')
  })

  test('keeps params it does not own and the hash', () => {
    const next = withAnalyzeState(`${BASE}?embed=1&foo=bar&days=14#top`, {
      ...DEFAULT_ANALYZE_STATE,
      tab: 'explore',
    })
    expect(next).toBe('/correlations?embed=1&foo=bar&tab=explore#top')
  })

  test('removes the selected item when it is cleared', () => {
    expect(withAnalyzeState(`${BASE}?embed=1&item=Office&item_type=location`, DEFAULT_ANALYZE_STATE)).toBe(
      '/correlations?embed=1',
    )
  })
})

describe('urlShowsAnalyzeState', () => {
  test('true for the URL the state writes, false once a link drops or changes it', () => {
    const written = `https://aurboda.example${withAnalyzeState(BASE, FULL)}`
    expect(urlShowsAnalyzeState(written, FULL)).toBe(true)
    expect(urlShowsAnalyzeState(BASE, FULL)).toBe(false)
    expect(urlShowsAnalyzeState(BASE, DEFAULT_ANALYZE_STATE)).toBe(true)
    expect(urlShowsAnalyzeState(`${BASE}?embed=1`, DEFAULT_ANALYZE_STATE)).toBe(true)
    expect(urlShowsAnalyzeState(`${BASE}?days=90`, DEFAULT_ANALYZE_STATE)).toBe(false)
  })
})

describe('selector encoding', () => {
  test('round trips each kind', () => {
    for (const selector of [
      { kind: 'metric', metric: 'sleep_score' },
      { kind: 'activity', pattern: 'run' },
      { kind: 'nutrition', nutrient: 'fiber' },
      { kind: 'productivity_category', pattern: 'Software Development' },
      { kind: 'productivity_app', pattern: 'vscode' },
      { flag: '11111111-1111-4111-8111-111111111111', kind: 'sensitivity' },
    ] as const) {
      expect(decodeSelector(encodeSelector(selector))).toEqual(selector)
    }
  })

  test('splits on the first colon, so a pattern may contain one', () => {
    expect(decodeSelector('activity:^a:b$')).toEqual({ kind: 'activity', pattern: '^a:b$' })
    expect(encodeSelector({ kind: 'activity', pattern: 'a:b' })).toBe('activity:a:b')
  })

  test('a people selector round-trips with and without a person', () => {
    const anna = { kind: 'people' as const, person_id: '7a0c1a62-3b5e-4d8f-9c1e-2f4a6b8d0e12' }
    expect(decodeSelector(encodeSelector(anna))).toEqual(anna)
    expect(decodeSelector('people:')).toEqual({ kind: 'people' })
    expect(decodeSelector('people:not-a-uuid')).toBeNull()
  })

  test('rejects unknown kinds, bad nutrients and missing separators', () => {
    expect(decodeSelector('planet:mars')).toBeNull()
    expect(decodeSelector('nutrition:sugar')).toBeNull()
    expect(decodeSelector('metric')).toBeNull()
  })
})

describe('isExploreRunnable', () => {
  test('needs a trigger and the active mode outcome', () => {
    expect(isExploreRunnable(DEFAULT_EXPLORE_STATE)).toBe(false)
    const trigger = { kind: 'activity' as const, pattern: 'alcohol' }
    expect(isExploreRunnable({ ...DEFAULT_EXPLORE_STATE, trigger })).toBe(false)
    expect(isExploreRunnable({ ...DEFAULT_EXPLORE_STATE, outcomeValue: 'headache', trigger })).toBe(true)
    expect(
      isExploreRunnable({ ...DEFAULT_EXPLORE_STATE, mode: 'continuous', outcomeValue: 'headache', trigger }),
    ).toBe(false)
    expect(isExploreRunnable(FULL.explore)).toBe(true)
  })

  test('the time with anyone needs no value', () => {
    const state = {
      ...DEFAULT_EXPLORE_STATE,
      mode: 'continuous' as const,
      trigger: { kind: 'people' as const },
    }
    expect(isExploreRunnable({ ...state, outcome: { kind: 'metric', metric: 'sleep_score' } })).toBe(true)
  })
})

describe('the "at least N minutes" of a people trigger', () => {
  const peopleState = (minMinutes: string, trigger: AnalyzeState['explore']['trigger']): AnalyzeState => ({
    ...DEFAULT_ANALYZE_STATE,
    explore: { ...DEFAULT_EXPLORE_STATE, minMinutes, trigger },
    tab: 'explore',
  })
  const anna = { kind: 'people' as const, person_id: '11111111-1111-4111-8111-111111111111' }

  test('round trips with one person and with anyone', () => {
    for (const trigger of [anna, { kind: 'people' as const }]) {
      const state = peopleState('60', trigger)
      const path = withAnalyzeState(BASE, state)
      expect(path).toContain('min_minutes=60')
      expect(parseAnalyzeState(searchOf(path))).toEqual(state)
    }
  })

  test('is left out of the URL for another trigger or in Continuous mode', () => {
    expect(withAnalyzeState(BASE, peopleState('60', { kind: 'activity', pattern: 'run' }))).not.toContain(
      'min_minutes',
    )
    const continuous = peopleState('60', anna)
    continuous.explore = { ...continuous.explore, mode: 'continuous' }
    expect(withAnalyzeState(BASE, continuous)).not.toContain('min_minutes')
    expect(parseAnalyzeState('?trigger=activity:run&min_minutes=60').explore.minMinutes).toBe('')
    expect(parseAnalyzeState('?mode=continuous&trigger=people:&min_minutes=60').explore.minMinutes).toBe('')
  })

  test('an invalid count is ignored, written or read', () => {
    for (const raw of ['', '0', '-5', 'abc', '1.5']) {
      expect(withAnalyzeState(BASE, peopleState(raw, anna))).not.toContain('min_minutes')
      expect(parseAnalyzeState(`?trigger=people:&min_minutes=${raw}`).explore.minMinutes).toBe('')
    }
  })
})
