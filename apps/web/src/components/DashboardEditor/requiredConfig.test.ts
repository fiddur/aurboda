import { describe, expect, it } from 'vitest'

import { blankRequiredFields } from './requiredConfig'

describe('blankRequiredFields', () => {
  it('flags a record card whose activity type was cleared', () => {
    expect(blankRequiredFields('record_card', { measure: 'e1rm', pattern: '' })).toEqual(['pattern'])
    expect(blankRequiredFields('record_card', { measure: 'e1rm', pattern: '   ' })).toEqual(['pattern'])
  })

  it('passes a record card with an activity type', () => {
    expect(blankRequiredFields('record_card', { measure: 'e1rm', pattern: 'strength_training' })).toEqual([])
  })

  it('lists every blank required field, missing or empty', () => {
    expect(blankRequiredFields('quick_link', { label: '' })).toEqual(['href', 'label'])
  })

  it('requires nothing of widgets without required text fields', () => {
    expect(blankRequiredFields('last_sleep', {})).toEqual([])
    expect(blankRequiredFields('bar_chart', {})).toEqual([])
  })

  it('requires a pattern of a trend chart, except on the journal', () => {
    expect(blankRequiredFields('trend_chart', { source_type: 'activity_type' })).toEqual(['pattern'])
    expect(blankRequiredFields('trend_chart', { source_type: 'journal' })).toEqual([])
  })

  it('requires at least one activity type of an activity timer card', () => {
    expect(blankRequiredFields('activity_timer', { activity_types: [] })).toEqual(['activity_types'])
    expect(blankRequiredFields('activity_timer', {})).toEqual(['activity_types'])
    expect(blankRequiredFields('activity_timer', { activity_types: ['reading'] })).toEqual([])
  })

  it('requires the challenge of a challenge card', () => {
    expect(blankRequiredFields('challenge_card', {})).toEqual(['challenge_url'])
    expect(blankRequiredFields('challenge_card', { challenge_url: '  ' })).toEqual(['challenge_url'])
    expect(
      blankRequiredFields('challenge_card', { challenge_url: 'https://aurboda.net/u/anna/run-may' }),
    ).toEqual([])
  })
})
