import type { ActivityTypeDefinition, RecentActivity } from '@aurboda/api-spec'

import { describe, expect, test } from 'vitest'

import { distinctRecentTypes, recentTypesParams } from './recentTypes'

const def = (name: string, parent_type?: string): ActivityTypeDefinition => ({
  color: '#6b7280',
  display_category: 'other',
  display_name: name,
  is_builtin: false,
  name,
  show_on_timeline: true,
  timers: [],
  ...(parent_type ? { parent_type } : {}),
})

const recent = (activity_type: string): RecentActivity => ({
  activity_type,
  start_time: '2026-12-07T10:00:00.000Z',
  type_name: activity_type,
})

describe('recentTypesParams', () => {
  test('the latest hand-logged activities of the top-level types', () => {
    expect(recentTypesParams([def('exercise'), def('running', 'exercise'), def('coffee')])).toEqual({
      limit: 20,
      lookback_days: 90,
      manual_only: true,
      types: 'exercise,coffee',
      window: 'latest',
    })
  })

  test('leaves types out when there are no top-level types', () => {
    expect(recentTypesParams([])).not.toHaveProperty('types')
  })

  test('leaves types out when the list is too long for the query', () => {
    const many = Array.from({ length: 400 }, (_, i) => def(`type_number_${i}`))
    expect(recentTypesParams(many)).not.toHaveProperty('types')
  })
})

describe('distinctRecentTypes', () => {
  test('distinct types, newest first', () => {
    const activities = ['coffee', 'running', 'coffee', 'reading'].map(recent)
    expect(distinctRecentTypes(activities)).toEqual(['coffee', 'running', 'reading'])
  })

  test('at most four by default', () => {
    const activities = ['a', 'b', 'a', 'c', 'd', 'e', 'f'].map(recent)
    expect(distinctRecentTypes(activities)).toEqual(['a', 'b', 'c', 'd'])
  })

  test('a custom maximum', () => {
    expect(distinctRecentTypes(['a', 'b', 'c'].map(recent), 2)).toEqual(['a', 'b'])
  })

  test('none for no activities', () => {
    expect(distinctRecentTypes([])).toEqual([])
  })
})
