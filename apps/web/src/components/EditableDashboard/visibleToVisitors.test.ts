import type { DashboardConfig } from '@aurboda/api-spec'

import { describe, expect, it } from 'vitest'

import { fitnessScorecardVisitorWarning, setVisibleToVisitors } from './visibleToVisitors'

const config: DashboardConfig = {
  sections: [
    {
      id: 's1',
      title: 'Today',
      type: 'charts',
      widgets: [
        { config: { metrics: ['stress_level'], window: 'today' }, id: 'day', type: 'day_overview' },
        { config: { metric: 'hrv_7day', title: 'HRV' }, id: 'mc', type: 'metric_card' },
        { config: { limit: 5, window: 'today' }, id: 'recent', type: 'recent_activities' },
        { config: { show: 'tests' }, id: 'fit', type: 'fitness_scorecard' },
      ],
    },
  ],
  version: 1,
}

describe('setVisibleToVisitors', () => {
  it('sets the switch on the one day overview and keeps the rest of its config', () => {
    const on = setVisibleToVisitors(config, 'day', true)
    expect(on.sections[0]?.widgets[0]).toEqual({
      config: { metrics: ['stress_level'], visible_to_visitors: true, window: 'today' },
      id: 'day',
      type: 'day_overview',
    })
    expect(on.sections[0]?.widgets[1]).toBe(config.sections[0]?.widgets[1])
    expect(setVisibleToVisitors(on, 'day', false).sections[0]?.widgets[0]).toMatchObject({
      config: { visible_to_visitors: false },
    })
    expect(config.sections[0]?.widgets[0]?.config).not.toHaveProperty('visible_to_visitors')
  })

  it('sets the switch on a latest activities card', () => {
    expect(setVisibleToVisitors(config, 'recent', true).sections[0]?.widgets[2]).toEqual({
      config: { limit: 5, visible_to_visitors: true, window: 'today' },
      id: 'recent',
      type: 'recent_activities',
    })
  })

  it('sets the switch on a fitness scorecard card', () => {
    expect(setVisibleToVisitors(config, 'fit', true).sections[0]?.widgets[3]).toEqual({
      config: { show: 'tests', visible_to_visitors: true },
      id: 'fit',
      type: 'fitness_scorecard',
    })
  })

  it('leaves other widgets alone', () => {
    expect(setVisibleToVisitors(config, 'mc', true)).toEqual(config)
  })
})

describe('fitnessScorecardVisitorWarning', () => {
  it('names what visitors see by show', () => {
    expect(fitnessScorecardVisitorWarning('score')).toBe('Visitors will see your fitness score.')
    expect(fitnessScorecardVisitorWarning('areas')).toBe(
      'Visitors will see your fitness score, your area scores.',
    )
    expect(fitnessScorecardVisitorWarning('tests')).toBe(
      "Visitors will see your fitness score, your area scores and every test's value.",
    )
    expect(fitnessScorecardVisitorWarning()).toBe(fitnessScorecardVisitorWarning('areas'))
  })
})
