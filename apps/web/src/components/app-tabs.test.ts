import { DEFAULT_APP_TABS } from '@aurboda/api-spec'
import { describe, expect, it } from 'vitest'

import { appTabOptions, isDefaultAppTabs, setAppTab } from './app-tabs'

const labels = (hidden: string[], isAdmin = false, chosen: string[] = []) =>
  appTabOptions(hidden, isAdmin, chosen).flatMap((group) => group.options.map((option) => option.label))

describe('appTabOptions', () => {
  it('lists everything the More tab can, grouped, Home included', () => {
    const groups = appTabOptions([], false, [])
    expect(groups.map((group) => group.label)).toEqual([
      'Main',
      'Log',
      'Training',
      'Explore',
      'Sharing',
      'Setup',
      'Other',
    ])
    expect(groups[0].options).toEqual([
      { label: 'Home', value: '/' },
      { label: 'Add', value: '/add' },
      { label: 'Notifications', value: '/notifications' },
    ])
    expect(groups.at(-1)?.options.map((option) => option.value)).toEqual([
      'app:sync',
      'app:live',
      'app:account',
      '/settings',
      '/help',
      '/audit-log',
    ])
  })

  it('offers Admin only to admins, and keeps it for a former one who has it chosen', () => {
    expect(labels([])).not.toContain('Admin')
    expect(labels([], true)).toContain('Admin')
    expect(labels([], false, ['/admin'])).toContain('Admin (hidden)')
  })

  it('leaves out a hidden page unless it is chosen, and then says so', () => {
    expect(labels(['/meals'])).not.toContain('Meals')
    expect(labels(['/meals'], false, ['/meals'])).toContain('Meals (hidden)')
  })

  it('leaves out a group without options', () => {
    const groups = appTabOptions(['/feed', '/dashboards', '/challenges'], false, [])
    expect(groups.map((group) => group.id)).not.toContain('sharing')
  })
})

describe('setAppTab', () => {
  const usual = [...DEFAULT_APP_TABS]

  it('replaces the entry of a place', () => {
    expect(setAppTab(usual, 2, '/strength')).toEqual(['/', '/add', '/strength', 'app:sync'])
  })

  it('fills the empty place after the last', () => {
    expect(setAppTab(usual, 4, '/meals')).toEqual(['/', '/add', '/feed', 'app:sync', '/meals'])
    expect(setAppTab([], 0, '/meals')).toEqual(['/meals'])
  })

  it('takes a place away and closes the gap', () => {
    expect(setAppTab(usual, 0, '')).toEqual(['/add', '/feed', 'app:sync'])
    expect(setAppTab(usual, 4, '')).toEqual(usual)
  })

  it('swaps with the place that has the entry, and moves it last from the empty place', () => {
    expect(setAppTab(usual, 0, 'app:sync')).toEqual(['app:sync', '/add', '/feed', '/'])
    expect(setAppTab(usual, 4, '/add')).toEqual(['/', '/feed', 'app:sync', '/add'])
    expect(setAppTab(usual, 2, '/feed')).toEqual(usual)
  })

  it('builds on the entries that can show, and never returns more than five', () => {
    expect(setAppTab(['/nope', '/add', '/add', '/feed'], 1, '/meals')).toEqual(['/add', '/meals'])
    expect(setAppTab(['/', '/add', '/feed', '/meals', '/goals'], 5, '/chart')).toHaveLength(5)
  })
})

describe('isDefaultAppTabs', () => {
  it('is about the places and their order', () => {
    expect(isDefaultAppTabs(DEFAULT_APP_TABS)).toBe(true)
    expect(isDefaultAppTabs(['/add', '/', '/feed', 'app:sync'])).toBe(false)
    expect(isDefaultAppTabs(['/', '/add', '/feed'])).toBe(false)
    expect(isDefaultAppTabs([])).toBe(false)
  })
})
