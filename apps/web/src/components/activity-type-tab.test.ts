import { describe, expect, test } from 'vitest'

import { activityTypeHref, activityTypeTab } from './activity-type-tab'

describe('activityTypeTab', () => {
  test('is the overview unless the address asks for the settings', () => {
    expect(activityTypeTab({})).toBe('overview')
    expect(activityTypeTab({ tab: 'other' })).toBe('overview')
    expect(activityTypeTab({ tab: 'settings' })).toBe('settings')
  })
})

describe('activityTypeHref', () => {
  test('leaves the overview without a parameter', () => {
    expect(activityTypeHref('sauna')).toBe('/activity-type/sauna')
    expect(activityTypeHref('sauna', { tab: 'overview' })).toBe('/activity-type/sauna')
    expect(activityTypeHref('sauna', { tab: 'settings' })).toBe('/activity-type/sauna?tab=settings')
  })

  test('keeps embed and encodes the name', () => {
    expect(activityTypeHref('a/b c', { embed: '1' })).toBe('/activity-type/a%2Fb%20c?embed=1')
    expect(activityTypeHref('sauna', { embed: '1', tab: 'settings' })).toBe(
      '/activity-type/sauna?tab=settings&embed=1',
    )
  })
})
