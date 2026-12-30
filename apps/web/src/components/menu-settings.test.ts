import { describe, expect, test } from 'vitest'

import { customizeMenuLabel, menuSettingsView } from './menu-settings'

const switchFor = (view: ReturnType<typeof menuSettingsView>, path: string) =>
  view.groups.flatMap((g) => g.switches).find((s) => s.path === path)

describe('menuSettingsView', () => {
  test('shows every switch on when nothing is hidden', () => {
    const view = menuSettingsView([], [])
    expect(view.hiddenCount).toBe(0)
    expect(view.groups.every((g) => g.switches.every((s) => s.shown))).toBe(true)
  })

  test('turns off the switches of hidden pages and counts them', () => {
    const view = menuSettingsView(['/meals', '/feed', '/dashboards', '/challenges'], [])
    expect(switchFor(view, '/meals')?.shown).toBe(false)
    expect(switchFor(view, '/feed')?.shown).toBe(false)
    expect(switchFor(view, '/goals')?.shown).toBe(true)
    expect(view.hiddenCount).toBe(4)
  })

  test('groups the switches by menu section', () => {
    const view = menuSettingsView(['/strength'], [])
    expect(view.groups.map((g) => g.id)).toEqual([
      'main',
      'log',
      'training',
      'explore',
      'sharing',
      'setup',
      'app',
    ])
    expect(view.groups.find((g) => g.id === 'training')?.switches[0]).toMatchObject({
      path: '/strength',
      shown: false,
    })
    expect(switchFor(view, '/admin')).toBeUndefined()
  })

  test('does not count unknown or protected paths', () => {
    const view = menuSettingsView(['/no-such-page', '/settings', '/'], [])
    expect(view.hiddenCount).toBe(0)
    expect(switchFor(view, '/settings')).toBeUndefined()
  })

  test('counts the pinned pages, a hidden one included and one no menu has left out', () => {
    expect(menuSettingsView([], []).pinnedCount).toBe(0)
    expect(menuSettingsView(['/meals'], ['/meals', '/feed', '/no-such-page']).pinnedCount).toBe(2)
  })

  test('offers a pin for the section pages only', () => {
    const view = menuSettingsView([], [])
    const without = view.groups.flatMap((g) => g.switches).filter((s) => !s.pinnable)
    expect(without.map((s) => s.path)).toEqual(['/add', '/audit-log'])
  })
})

describe('customizeMenuLabel', () => {
  test('says how many pages the menu section shows as hidden', () => {
    expect(customizeMenuLabel([])).toBe('Customize menu')
    // The same list and number as in the Android app's MoreScreenTest.
    const hidden = ['/add', '/meals', '/audit-log', '/admin', '/settings', '/no-such-page', '/meals']
    expect(customizeMenuLabel(hidden)).toBe('Customize menu (3 hidden)')
    expect(menuSettingsView(hidden, []).hiddenCount).toBe(3)
  })
})
