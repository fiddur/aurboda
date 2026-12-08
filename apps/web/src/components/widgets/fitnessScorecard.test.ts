import type { FitnessScorecardWidgetData } from '@aurboda/api-spec'

import { describe, expect, it } from 'vitest'

import {
  areaLines,
  emptyState,
  fitnessScorecardTakesFullRow,
  fitnessScorecardTitle,
  scoreLine,
  testLine,
} from './fitnessScorecard'

const data: FitnessScorecardWidgetData = {
  areas: [
    {
      id: 'cardio',
      name: 'Cardio',
      rows: [
        { id: 'vo2', name: 'VO2 max', points: 110, unit: 'ml/kg/min', value: 55 },
        { expired: true, id: 'rhr', name: 'Resting HR', unit: 'bpm' },
        { id: 'jump', name: 'Broad jump' },
      ],
      score: 110,
    },
    { id: 'strength', name: 'Strength' },
  ],
  areas_scored: 1,
  areas_total: 2,
  name: 'Galpin',
  score: 110,
}

describe('fitnessScorecardTitle', () => {
  it('takes the config title, else the scorecard name, else a default', () => {
    expect(fitnessScorecardTitle({ title: 'Mine' }, data)).toBe('Mine')
    expect(fitnessScorecardTitle({ title: '  ' }, data)).toBe('Galpin')
    expect(fitnessScorecardTitle({}, null)).toBe('Fitness scorecard')
  })
})

describe('scoreLine', () => {
  it('shows the score and how many areas have one', () => {
    expect(scoreLine(data)).toEqual({ areas: '1 of 2 areas', score: '110' })
    expect(scoreLine({ ...data, score: null }).score).toBeNull()
  })
})

describe('areaLines', () => {
  it('gives each area its score, or none, and its tests when shown', () => {
    const lines = areaLines(data)
    expect(lines.map((l) => [l.name, l.score])).toEqual([
      ['Cardio', '110'],
      ['Strength', null],
    ])
    expect(lines[0]?.tests?.map((t) => t.kind)).toEqual(['value', 'expired', 'empty'])
    expect(lines[1]?.tests).toBeNull()
  })

  it('has no lines with show score', () => {
    const { areas: _areas, ...scoreOnly } = data
    expect(areaLines(scoreOnly)).toEqual([])
  })
})

describe('testLine', () => {
  it('writes the value with its unit and the points', () => {
    expect(testLine({ id: 'w', name: 'Weight', points: 95, unit: 'kg', value: 80 })).toEqual({
      id: 'w',
      kind: 'value',
      name: 'Weight',
      points: '95',
      value: '80 kg',
    })
    expect(testLine({ id: 'x', name: 'X', value: 3 })).toMatchObject({ points: null, value: '3' })
  })
})

describe('emptyState', () => {
  it('offers the owner to set one up, tells a visitor there is none', () => {
    expect(emptyState(true)).toEqual({
      link: { href: '/fitness', text: 'Set one up' },
      text: 'No scorecard yet.',
    })
    expect(emptyState(false)).toEqual({ link: null, text: 'No scorecard.' })
  })
})

describe('fitnessScorecardTakesFullRow', () => {
  it('takes the full row with areas or tests, the default included', () => {
    expect(fitnessScorecardTakesFullRow({ show: 'areas' })).toBe(true)
    expect(fitnessScorecardTakesFullRow({ show: 'tests' })).toBe(true)
    expect(fitnessScorecardTakesFullRow({})).toBe(true)
  })

  it('stays half a row with the score alone', () => {
    expect(fitnessScorecardTakesFullRow({ show: 'score' })).toBe(false)
  })
})
