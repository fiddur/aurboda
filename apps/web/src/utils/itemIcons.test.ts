import type { ScreentimeCategory } from '@aurboda/api-spec'

import { describe, expect, it } from 'vitest'

import { activityItemIcon, categoryPathIcon } from './itemIcons'

const WORK = '11111111-1111-4111-8111-111111111111'
const PROGRAMMING = '22222222-2222-4222-8222-222222222222'

const category = (id: string, name: string[]): ScreentimeCategory => ({
  id,
  ignore_case: true,
  name,
  rule_type: 'none',
  sort_order: 0,
})

const categories = [category(WORK, ['Work']), category(PROGRAMMING, ['Work', 'Programming'])]

describe('activityItemIcon', () => {
  it('reads the id key first', () => {
    expect(activityItemIcon({ 'activity:coffee': '☕', coffee: '🍵' }, 'coffee', 'Coffee')).toBe('☕')
  })

  it('treats an id key set to an empty string as cleared', () => {
    expect(activityItemIcon({ 'activity:coffee': '', Coffee: '🍵' }, 'coffee', 'Coffee')).toBe('')
  })

  it('falls back to the type name, then the display name and its lowercase form', () => {
    expect(activityItemIcon({ coffee: '🍵' }, 'coffee')).toBe('🍵')
    expect(activityItemIcon({ 'Morning Coffee': '☕' }, 'morning_coffee', 'Morning Coffee')).toBe('☕')
    expect(activityItemIcon({ 'morning coffee': '☕' }, 'morning_coffee', 'Morning Coffee')).toBe('☕')
    expect(activityItemIcon({ 'Morning Coffee': '☕' }, 'morning_coffee')).toBeUndefined()
  })
})

describe('categoryPathIcon', () => {
  it('reads the category id key of the deepest category that has an icon', () => {
    const icons = { [`category:${PROGRAMMING}`]: '💻', [`category:${WORK}`]: '💼' }
    expect(categoryPathIcon(['Work', 'Programming'], categories, icons)).toBe('💻')
    expect(categoryPathIcon(['Work', 'Design'], categories, icons)).toBe('💼')
  })

  it('falls back to the path key from before', () => {
    expect(
      categoryPathIcon(['Work', 'Programming'], categories, { 'category:Work > Programming': '💻' }),
    ).toBe('💻')
    expect(categoryPathIcon(['Gaming', 'FPS'], [], { 'category:Gaming': '🎮' })).toBe('🎮')
  })

  it('lets an id key cleared with an empty string hide the path key and fall to the parent', () => {
    const icons = {
      [`category:${PROGRAMMING}`]: '',
      'category:Work > Programming': '💻',
      [`category:${WORK}`]: '💼',
    }
    expect(categoryPathIcon(['Work', 'Programming'], categories, icons)).toBe('💼')
  })

  it('is undefined without a path or an icon', () => {
    expect(categoryPathIcon([], categories, { [`category:${WORK}`]: '💼' })).toBeUndefined()
    expect(categoryPathIcon(undefined, categories, { [`category:${WORK}`]: '💼' })).toBeUndefined()
    expect(categoryPathIcon(['Gaming'], categories, {})).toBeUndefined()
  })
})
