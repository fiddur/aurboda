import type { ActivityTypeCatalogEntry } from '@aurboda/api-spec'

import { describe, expect, it } from 'vitest'

import type { Activity, ActivityTypeDefinition } from '../../state/api'

import {
  canUndo,
  durationLabel,
  isMisTap,
  isSingleTap,
  loggedLabel,
  savedLabel,
  switchStops,
  timerTiles,
  todayLabel,
  todayMinutes,
} from './activityTimer'

const at = (iso: string) => new Date(iso)

const running = (id: string, activity_type: string, start: string): Activity => ({
  activity_type,
  data: { in_progress: true },
  id,
  start_time: at(start),
})

const finished = (activity_type: string, start: string, end: string): Activity => ({
  activity_type,
  end_time: at(end),
  start_time: at(start),
})

const def = (name: string, display_name: string, icon?: string): ActivityTypeDefinition =>
  ({ display_category: 'other', display_name, icon, name }) as ActivityTypeDefinition

const entry = (name: string, display_name: string, icon: string): ActivityTypeCatalogEntry => ({
  aliases: [],
  color: '#123456',
  display_category: 'meditation',
  display_name,
  group: 'recovery',
  icon,
  in_use: false,
  missing_fields: [],
  name,
  same_as: {},
})

describe('timerTiles', () => {
  it('one tile per configured type in config order, named from a definition, the catalogue or the name', () => {
    const tiles = timerTiles(
      ['reading', 'meditation', 'my_custom_thing'],
      [],
      [def('reading', 'Reading', '📖')],
      [entry('meditation', 'Meditation', '🧘')],
    )
    expect(tiles.map((t) => [t.name, t.displayName, t.icon, t.running])).toEqual([
      ['reading', 'Reading', '📖', undefined],
      ['meditation', 'Meditation', '🧘', undefined],
      ['my_custom_thing', 'My Custom Thing', undefined, undefined],
    ])
  })

  it('a type runs when a running activity has it, the newest one when several', () => {
    const older = running('a', 'reading', '2026-03-15T08:00:00Z')
    const newer = running('b', 'reading', '2026-03-15T09:00:00Z')
    const other = running('c', 'walking', '2026-03-15T09:30:00Z')
    const done = { ...finished('meditation', '2026-03-15T07:00:00Z', '2026-03-15T07:10:00Z'), id: 'd' }
    const tiles = timerTiles(['reading', 'meditation'], [older, newer, other, done], [], [])
    expect(tiles[0].running?.id).toBe('b')
    expect(tiles[1].running).toBeUndefined()
  })
})

describe('switchStops', () => {
  const now = at('2026-03-15T10:00:00Z').getTime()

  it("stops the card's other running types, deleting a mis-tap, and leaves types off the card alone", () => {
    const list = [
      running('r', 'reading', '2026-03-15T09:00:00Z'),
      running('m', 'meditation', '2026-03-15T09:59:50Z'),
      running('w', 'walking', '2026-03-15T09:00:00Z'),
    ]
    expect(switchStops(['reading', 'meditation', 'yoga'], list, 'yoga', now)).toEqual([
      { discard: false, id: 'r', type: 'reading' },
      { discard: true, id: 'm', type: 'meditation' },
    ])
  })

  it('leaves a running live strength session alone: it is finished on its own page', () => {
    const list = [running('s', 'strength_training', '2026-03-15T09:00:00Z')]
    expect(switchStops(['strength_training', 'yoga'], list, 'yoga', now)).toEqual([])
  })

  it('does not stop the started type itself', () => {
    const list = [running('y', 'yoga', '2026-03-15T09:00:00Z')]
    expect(switchStops(['yoga', 'reading'], list, 'yoga', now)).toEqual([])
  })
})

describe('isMisTap', () => {
  const start = at('2026-03-15T10:00:00Z')

  it('is under 30 seconds after the start', () => {
    expect(isMisTap(start, start.getTime() + 29_999)).toBe(true)
    expect(isMisTap(start, start.getTime() + 30_000)).toBe(false)
  })
})

describe('todayMinutes', () => {
  const dayStart = at('2026-03-15T00:00:00Z')

  it("sums each type's finished activities, from the start of the day", () => {
    const list = [
      finished('reading', '2026-03-15T08:00:00Z', '2026-03-15T08:20:00Z'),
      finished('reading', '2026-03-14T23:50:00Z', '2026-03-15T00:10:00Z'),
      finished('meditation', '2026-03-15T07:00:00Z', '2026-03-15T07:12:30Z'),
      running('r', 'reading', '2026-03-15T09:00:00Z'),
      { activity_type: 'reading', start_time: at('2026-03-15T09:30:00Z') },
    ]
    expect(todayMinutes(list, dayStart)).toEqual({ meditation: 12.5, reading: 30 })
  })
})

describe('labels', () => {
  it('durations in minutes, then hours and minutes', () => {
    expect(durationLabel(0.4)).toBe('1 min')
    expect(durationLabel(35)).toBe('35 min')
    expect(durationLabel(60)).toBe('1 h')
    expect(durationLabel(95)).toBe('1 h 35 min')
  })

  it('today only once there is a minute of it', () => {
    expect(todayLabel(undefined)).toBeUndefined()
    expect(todayLabel(0.4)).toBeUndefined()
    expect(todayLabel(12.2)).toBe('Today 12 min')
  })

  it('saved and logged', () => {
    expect(savedLabel(at('2026-03-15T10:00:00Z'), at('2026-03-15T10:35:10Z').getTime())).toBe(
      'Saved · 35 min',
    )
    expect(loggedLabel(new Date(2026, 2, 15, 14, 5))).toBe('Logged 14:05')
  })
})

describe('isSingleTap', () => {
  it('needs the flag and exactly one type', () => {
    expect(isSingleTap({ activity_types: ['coffee'], single_tap: true })).toBe(true)
    expect(isSingleTap({ activity_types: ['coffee'] })).toBe(false)
    expect(isSingleTap({ activity_types: ['coffee', 'tea'], single_tap: true })).toBe(false)
  })
})

describe('canUndo', () => {
  it('for ten minutes after the log', () => {
    const loggedAt = at('2026-03-15T10:00:00Z')
    expect(canUndo(loggedAt, loggedAt.getTime() + 10 * 60_000 - 1)).toBe(true)
    expect(canUndo(loggedAt, loggedAt.getTime() + 10 * 60_000)).toBe(false)
  })
})
