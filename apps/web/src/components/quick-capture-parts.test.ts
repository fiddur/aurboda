import type { ActivityTimerConfig, DashboardConfig, DueSlot } from '@aurboda/api-spec'

import { describe, expect, it } from 'vitest'

import { captureTiles, dueLink, quickTimers } from './quick-capture-parts'

const dashboard = (...cards: ActivityTimerConfig[]): DashboardConfig => ({
  sections: cards.map((config, i) => ({
    id: `s${i}`,
    title: 'Timers',
    type: 'metrics',
    widgets: [
      { config: { href: '/meals', title: 'Meals' }, id: `l${i}`, type: 'quick_link' },
      { config, id: `t${i}`, type: 'activity_timer' },
    ],
  })) as DashboardConfig['sections'],
  version: 1,
})

const slot = (form_id: string, state: DueSlot['state']): DueSlot =>
  ({ form_id, form_name: form_id, scheduled_for: '2026-12-29T08:00:00Z', state, time: '08:00' }) as DueSlot

describe('quickTimers', () => {
  it("lists the types of every timer card in order, a repeated one with the first card's settings", () => {
    const reading = { activity_types: ['reading', 'yoga'] }
    const coffee = { activity_types: ['coffee'], single_tap: true }
    const yoga = { activity_types: ['yoga', 'walking'], timer_ids: { yoga: 't1' } }
    expect(quickTimers(dashboard(reading, coffee, yoga))).toEqual([
      { card: reading, type: 'reading' },
      { card: reading, type: 'yoga' },
      { card: coffee, type: 'coffee' },
      { card: yoga, type: 'walking' },
    ])
  })

  it('is empty without a timer card', () => {
    expect(quickTimers(dashboard())).toEqual([])
  })
})

describe('dueLink', () => {
  it('goes to the form when one is due, and to the page when several are', () => {
    expect(dueLink([slot('a', 'due'), slot('b', 'upcoming')])).toEqual({
      href: '/check-ins/a?slot=2026-12-29T08%3A00%3A00Z',
      label: '1 check-in due',
    })
    expect(dueLink([slot('a', 'due'), slot('b', 'due'), slot('c', 'done')])).toEqual({
      href: '/check-ins',
      label: '2 check-ins due',
    })
  })

  it('is left out when none is due', () => {
    expect(dueLink([])).toBeUndefined()
    expect(dueLink([slot('a', 'upcoming'), slot('b', 'done')])).toBeUndefined()
  })
})

describe('captureTiles', () => {
  it("have the menu's icons", () => {
    expect(captureTiles([]).map((t) => [t.icon, t.label, t.href])).toEqual([
      ['🍽️', 'Meal', '/meals'],
      ['💪', 'Strength', '/strength/workouts'],
      ['📔', 'Journal', '/journal/new'],
      ['☑️', 'Check-in', '/check-ins'],
    ])
  })

  it('leave out the pages hidden from the menu', () => {
    expect(captureTiles(['/strength', '/journal', '/goals']).map((t) => t.label)).toEqual([
      'Meal',
      'Check-in',
    ])
  })
})
