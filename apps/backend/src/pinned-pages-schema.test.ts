import {
  keepPinnableMenuPaths,
  MAX_PINNED_PAGES,
  NAV_SECTIONS,
  PINNABLE_MENU_PATHS,
  pinnedPagesSchema,
  updateSettingsInputSchema,
  userSettingsResponseSchema,
} from '@aurboda/api-spec'
import { describe, expect, test } from 'vitest'

describe('pinnedPagesSchema', () => {
  test('accepts up to six menu paths, including ones no menu knows', () => {
    expect(pinnedPagesSchema.safeParse([]).success).toBe(true)
    expect(pinnedPagesSchema.safeParse(['/no-such-page']).success).toBe(true)
    expect(MAX_PINNED_PAGES).toBe(6)
    expect(pinnedPagesSchema.safeParse(PINNABLE_MENU_PATHS.slice(0, 6)).success).toBe(true)
  })

  test.each([
    ['a path without a leading slash', ['meals']],
    ['a path over 200 characters', [`/${'a'.repeat(200)}`]],
    ['more than six paths', PINNABLE_MENU_PATHS.slice(0, 7)],
    ['a non-string entry', [42]],
  ])('rejects %s', (_label, value) => {
    expect(pinnedPagesSchema.safeParse(value).success).toBe(false)
  })

  test('is optional and nullable in the update body', () => {
    expect(updateSettingsInputSchema.safeParse({}).success).toBe(true)
    expect(updateSettingsInputSchema.safeParse({ pinned_pages: null }).success).toBe(true)
    expect(updateSettingsInputSchema.safeParse({ pinned_pages: ['/meals'] }).data?.pinned_pages).toEqual([
      '/meals',
    ])
    expect(updateSettingsInputSchema.safeParse({ pinned_pages: ['meals'] }).success).toBe(false)
  })

  test('defaults to an empty list in the response', () => {
    expect(userSettingsResponseSchema.pick({ pinned_pages: true }).parse({}).pinned_pages).toEqual([])
  })
})

describe('keepPinnableMenuPaths', () => {
  test('keeps the links of the sections, admin included, in order and once', () => {
    expect(keepPinnableMenuPaths(['/strength', '/admin', '/meals', '/strength'])).toEqual([
      '/strength',
      '/admin',
      '/meals',
    ])
    expect(PINNABLE_MENU_PATHS).toEqual(NAV_SECTIONS.flatMap((s) => s.links.map((l) => l.href)))
  })

  test('drops Home, Add, the footer links, the app-only pages and unknown paths', () => {
    expect(
      keepPinnableMenuPaths(['/', '/add', '/help', '/settings', '/notifications', '/audit-log', '/nope']),
    ).toEqual([])
  })
})
