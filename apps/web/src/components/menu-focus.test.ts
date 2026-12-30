import { HIDEABLE_MENU_PATHS, NAV_SECTIONS, PINNABLE_MENU_PATHS } from '@aurboda/api-spec'
import { describe, expect, test } from 'vitest'

import {
  BASIC_PAGES,
  changesMenu,
  FOCUS_AREAS,
  focusFromHidden,
  type FocusId,
  focusPatch,
  hiddenForFocus,
  pinsForFocus,
  toggleFocus,
} from './menu-focus'

/** In no area, so the picker leaves them as the user has them. */
const LEFT_ALONE = ['/deduction-rules']

const STRENGTH_ONLY = [
  '/reports',
  '/tests',
  '/routes',
  '/segments',
  '/places',
  '/meals',
  '/journal',
  '/check-ins',
  '/people',
  '/reminders',
  '/screentime-categories',
  '/media',
  '/feed',
  '/dashboards',
  '/challenges',
]

describe('the focus areas', () => {
  const areaPages = FOCUS_AREAS.flatMap((area) => area.pages)

  test('name only pages the menu can hide, and pin only pages it can pin', () => {
    expect([...areaPages, ...BASIC_PAGES].filter((page) => !HIDEABLE_MENU_PATHS.includes(page))).toEqual([])
    expect(FOCUS_AREAS.filter((area) => !area.pages.includes(area.mainPage))).toEqual([])
    expect(FOCUS_AREAS.filter((area) => !PINNABLE_MENU_PATHS.includes(area.mainPage))).toEqual([])
  })

  test('hold every page of the menu sections that is no basic: a new page needs a place here', () => {
    const unplaced = NAV_SECTIONS.flatMap((section) => section.links.map((link) => link.href))
      .filter((page) => HIDEABLE_MENU_PATHS.includes(page) && !BASIC_PAGES.includes(page))
      .filter((page) => !areaPages.includes(page))
    expect(unplaced).toEqual(LEFT_ALONE)
  })
})

describe('hiddenForFocus', () => {
  test('hides the pages of the areas left out, never a basic one or one a chosen area shares', () => {
    expect(hiddenForFocus(['strength'], [])).toEqual(STRENGTH_ONLY)
    expect(hiddenForFocus(['endurance'], [])).toContain('/strength')
    expect(hiddenForFocus(['endurance'], [])).not.toContain('/training-load')
  })

  test('shows every page of a chosen area again, and keeps the rest as the user has it', () => {
    expect(hiddenForFocus(['strength'], ['/fitness', '/deduction-rules', '/chart', '/audit-log'])).toEqual([
      '/deduction-rules',
      '/chart',
      '/audit-log',
      ...STRENGTH_ONLY,
    ])
    expect(hiddenForFocus(['health', 'strength'], ['/chart'])).not.toContain('/chart')
  })

  test('hides nothing for Everything', () => {
    expect(hiddenForFocus(['everything'], ['/deduction-rules', '/meals'])).toEqual([])
  })
})

describe('focusFromHidden', () => {
  test('nothing hidden is Everything, and so is a path no menu has', () => {
    expect(focusFromHidden([])).toEqual(['everything'])
    expect(focusFromHidden(['/gone'])).toEqual(['everything'])
  })

  test('an area counts as chosen when none of its pages but the basic ones is hidden', () => {
    expect(focusFromHidden(STRENGTH_ONLY)).toEqual(['strength'])
    expect(focusFromHidden([...STRENGTH_ONLY, '/fitness'])).toEqual([])
    expect(focusFromHidden(['/chart', '/feed'])).toEqual([
      'health',
      'strength',
      'endurance',
      'nutrition',
      'journal',
      'screen',
    ])
  })

  test.each<[FocusId[]]>([
    ...FOCUS_AREAS.map((area): [FocusId[]] => [[area.id]]),
    [['health', 'nutrition']],
    [['strength', 'endurance', 'sharing']],
    [['everything']],
  ])('gives back %j', (selected) => {
    expect(focusFromHidden(hiddenForFocus(selected, ['/tests', '/meals']))).toEqual(selected)
  })
})

describe('pinsForFocus', () => {
  test('is the main page of each chosen area in the order of the table, at most four', () => {
    expect(pinsForFocus(['nutrition', 'health'])).toEqual(['/timeline', '/meals'])
    expect(pinsForFocus(FOCUS_AREAS.map((area) => area.id))).toEqual([
      '/timeline',
      '/strength',
      '/routes',
      '/meals',
    ])
    expect(pinsForFocus(['everything'])).toEqual([])
  })
})

describe('toggleFocus', () => {
  test('Everything and the areas put each other out', () => {
    expect(toggleFocus(['health', 'strength'], 'everything')).toEqual(['everything'])
    expect(toggleFocus(['everything'], 'strength')).toEqual(['strength'])
    expect(toggleFocus(['strength'], 'health')).toEqual(['strength', 'health'])
    expect(toggleFocus(['strength', 'health'], 'strength')).toEqual(['health'])
  })
})

describe('focusPatch', () => {
  test('sets pins only for a user who has none', () => {
    expect(focusPatch(['strength'], { hidden: [], pinned: [] })).toEqual({
      hidden_pages: STRENGTH_ONLY,
      pinned_pages: ['/strength'],
    })
    expect(focusPatch(['strength'], { hidden: [], pinned: ['/data'] })).toEqual({
      hidden_pages: STRENGTH_ONLY,
    })
    expect(focusPatch(['everything'], { hidden: ['/meals'], pinned: [] })).toEqual({ hidden_pages: [] })
  })

  test('changes the menu when it hides, shows or pins something', () => {
    expect(changesMenu({ hidden_pages: ['/meals', '/feed'] }, ['/feed', '/meals'])).toBe(false)
    expect(changesMenu({ hidden_pages: [] }, ['/gone'])).toBe(false)
    expect(changesMenu({ hidden_pages: [] }, ['/meals'])).toBe(true)
    expect(changesMenu({ hidden_pages: [], pinned_pages: ['/meals'] }, [])).toBe(true)
  })
})
