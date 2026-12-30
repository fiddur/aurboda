import {
  APP_SCREENS,
  APP_TAB_GROUPS,
  APP_TAB_PATHS,
  appTabsSchema,
  DEFAULT_APP_TABS,
  keepAppTabs,
  MAX_APP_TABS,
  menuSettingsResponseSchema,
  NAV_SECTIONS,
  updateSettingsInputSchema,
  userSettingsResponseSchema,
} from '@aurboda/api-spec'
import { describe, expect, test } from 'vitest'

describe('appTabsSchema', () => {
  test('accepts up to four menu paths and app screens, including ones nothing knows', () => {
    expect(appTabsSchema.safeParse([]).success).toBe(true)
    expect(appTabsSchema.safeParse(['/no-such-page', 'app:no-such-screen']).success).toBe(true)
    expect(MAX_APP_TABS).toBe(4)
    expect(appTabsSchema.safeParse(['/add', '/meals', 'app:sync', 'app:live']).success).toBe(true)
  })

  test.each([
    ['an entry that is neither a path nor an app screen', ['meals']],
    ['an entry over 200 characters', [`/${'a'.repeat(200)}`]],
    ['more than four entries', APP_TAB_PATHS.slice(0, 5)],
    ['a non-string entry', [42]],
  ])('rejects %s', (_label, value) => {
    expect(appTabsSchema.safeParse(value).success).toBe(false)
  })

  test('is optional and nullable in the update body', () => {
    expect(updateSettingsInputSchema.safeParse({}).success).toBe(true)
    expect(updateSettingsInputSchema.safeParse({ app_tabs: null }).success).toBe(true)
    expect(updateSettingsInputSchema.safeParse({ app_tabs: ['app:sync'] }).data?.app_tabs).toEqual([
      'app:sync',
    ])
    expect(updateSettingsInputSchema.safeParse({ app_tabs: ['sync'] }).success).toBe(false)
  })

  test('defaults to Add, Feed and Sync in both responses', () => {
    expect(DEFAULT_APP_TABS).toEqual(['/add', '/feed', 'app:sync'])
    expect(userSettingsResponseSchema.pick({ app_tabs: true }).parse({}).app_tabs).toEqual(DEFAULT_APP_TABS)
    expect(menuSettingsResponseSchema.parse({ success: true }).app_tabs).toEqual(DEFAULT_APP_TABS)
  })
})

describe('APP_TAB_GROUPS', () => {
  test('are Main, the menu sections and Other, each link once', () => {
    expect(APP_TAB_GROUPS.map((group) => group.id)).toEqual([
      'main',
      ...NAV_SECTIONS.map((s) => s.id),
      'other',
    ])
    expect(new Set(APP_TAB_PATHS).size).toBe(APP_TAB_PATHS.length)
  })

  test('hold the default places and every app screen, and not Home', () => {
    expect(APP_TAB_PATHS).toEqual(expect.arrayContaining([...DEFAULT_APP_TABS]))
    expect(APP_TAB_PATHS).toEqual(expect.arrayContaining(APP_SCREENS.map((screen) => screen.href)))
    expect(APP_TAB_PATHS).not.toContain('/')
  })
})

describe('keepAppTabs', () => {
  test('keeps menu paths and app screens in order and once', () => {
    expect(
      keepAppTabs(['app:live', '/admin', '/notifications', '/audit-log', '/add', 'app:live', '/add']),
    ).toEqual(['app:live', '/admin', '/notifications', '/audit-log', '/add'])
  })

  test('drops Home, unknown paths and unknown app screens', () => {
    expect(keepAppTabs(['/', '/nope', '/settings#menu', 'app:nope', 'app:sync'])).toEqual(['app:sync'])
  })
})
