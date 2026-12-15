import { describe, expect, it } from 'vitest'

import { appliesToPeriod, offeredWidgetTypes } from './periodWidgets'

describe('offeredWidgetTypes', () => {
  const templates = [
    { type: 'metric_card' as const },
    { type: 'last_sleep' as const },
    { type: 'goal_progress' as const },
    { type: 'sleep_debt' as const },
  ]

  it('offers everything on a rolling dashboard', () => {
    expect(offeredWidgetTypes(templates, false)).toEqual(templates)
  })

  it('hides last night, goal progress and sleep debt on a period dashboard', () => {
    expect(offeredWidgetTypes(templates, true)).toEqual([{ type: 'metric_card' }])
    expect(appliesToPeriod('activity_summary')).toBe(true)
    expect(appliesToPeriod('recent_activities')).toBe(true)
    expect(appliesToPeriod('fitness_scorecard')).toBe(true)
  })

  it('offers the day overview on every rolling dashboard, not on a period dashboard', () => {
    const withDay = [{ type: 'metric_card' as const }, { type: 'day_overview' as const }]
    expect(offeredWidgetTypes(withDay, false)).toEqual(withDay)
    expect(offeredWidgetTypes(withDay, true)).toEqual([{ type: 'metric_card' }])
  })

  it('offers activity timers on a rolling dashboard only', () => {
    const withTimer = [{ type: 'metric_card' as const }, { type: 'activity_timer' as const }]
    expect(offeredWidgetTypes(withTimer, false)).toEqual(withTimer)
    expect(offeredWidgetTypes(withTimer, true)).toEqual([{ type: 'metric_card' }])
  })

  it('offers challenge cards on a rolling dashboard only', () => {
    const withChallenge = [{ type: 'metric_card' as const }, { type: 'challenge_card' as const }]
    expect(offeredWidgetTypes(withChallenge, false)).toEqual(withChallenge)
    expect(offeredWidgetTypes(withChallenge, true)).toEqual([{ type: 'metric_card' }])
  })
})
