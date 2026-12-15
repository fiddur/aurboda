import type { ScreentimeCategory } from '@aurboda/api-spec'

import { describe, expect, it } from 'vitest'

import type { Activity, Meal, Place } from '../../state/api'

import {
  categorizeLocations,
  categorizeMeals,
  categorizeOtherActivities,
  categorizeScreentimeActivities,
  uniqueNamedPlaces,
} from './categorize'

describe('categorizeLocations', () => {
  const makePlace = (region: string, start: string, end: string): Place =>
    ({
      end_time: new Date(end),
      region,
      start_time: new Date(start),
    }) as Place

  it('returns ChartItems for locations', () => {
    const places = [makePlace('Home', '2026-01-01T08:00:00Z', '2026-01-01T12:00:00Z')]
    const items = categorizeLocations(places, ['Home'])
    expect(items).toHaveLength(1)
    expect(items[0]!.column).toBe('Location')
    expect(items[0]!.label).toBe('Home')
    expect(items[0]!.isPoint).toBe(false)
  })

  it('uses "Unknown" for empty region', () => {
    const places = [makePlace('', '2026-01-01T08:00:00Z', '2026-01-01T12:00:00Z')]
    const items = categorizeLocations(places, [])
    expect(items[0]!.label).toBe('Unknown')
  })

  it('draws a stay at no known place grey, links it to the day alone and gives it no palette slot', () => {
    const somewhere = {
      ...makePlace('Somewhere', '2026-01-01T08:00:00Z', '2026-01-01T09:00:00Z'),
      source: 'unknown',
    } as Place
    const home = makePlace('Home', '2026-01-01T09:00:00Z', '2026-01-01T12:00:00Z')
    const names = uniqueNamedPlaces([somewhere, home])
    expect(names).toEqual(['Home'])
    const [unnamed] = categorizeLocations([somewhere], names)
    expect(unnamed!.color).toBe('#9ca3af')
    expect(unnamed!.label).toBe('Somewhere')
    expect(unnamed!.href).toBe('/places?date=2026-01-01')
  })

  it('generates href with date and name', () => {
    const places = [makePlace('Office', '2026-01-01T08:00:00Z', '2026-01-01T12:00:00Z')]
    const items = categorizeLocations(places, ['Office'])
    expect(items[0]!.href).toContain('/places?date=')
    expect(items[0]!.href).toContain('name=Office')
  })
})

describe('categorizeOtherActivities', () => {
  const makeActivity = (overrides: Partial<Activity> = {}): Activity =>
    ({
      activity_type: 'custom',
      id: '1',
      start_time: new Date('2026-01-01T08:00:00Z'),
      ...overrides,
    }) as Activity

  it('creates point items for activities without end_time', () => {
    const items = categorizeOtherActivities([makeActivity()], {})
    expect(items[0]!.isPoint).toBe(true)
  })

  it('creates duration items for activities with end_time', () => {
    const items = categorizeOtherActivities(
      [makeActivity({ end_time: new Date('2026-01-01T09:00:00Z') })],
      {},
    )
    expect(items[0]!.isPoint).toBe(false)
  })

  it('filters out lastfm source activities', () => {
    const items = categorizeOtherActivities([makeActivity({ source: 'lastfm' })], {})
    expect(items).toHaveLength(0)
  })

  it('resolves icon from itemIcons', () => {
    const items = categorizeOtherActivities([makeActivity({ title: 'Yoga' })], { Yoga: '🧘' })
    expect(items[0]!.icon).toBe('🧘')
  })

  it('reads the type id key before a name key from before and the type definition icon', () => {
    const typeDefsMap = new Map([['custom', { icon: '🎯' }]])
    const items = categorizeOtherActivities(
      [makeActivity({ title: 'Yoga' })],
      { 'activity:custom': '⭐', Yoga: '🧘', custom: '🔵' },
      typeDefsMap,
    )
    expect(items[0]!.icon).toBe('⭐')
  })

  it('resolves icon from type definition map', () => {
    const typeDefsMap = new Map([['custom', { icon: '🎯' }]])
    const items = categorizeOtherActivities([makeActivity()], {}, typeDefsMap)
    expect(items[0]!.icon).toBe('🎯')
  })

  it('prefers type definition icon over title-based itemIcons match', () => {
    // Activity originally synced as "meditation" then re-typed to "Pipeceremony".
    // The user's tag-based itemIcons still has "meditation" → 🧘, but the type
    // definition for "Pipeceremony" has its own icon — the type icon must win.
    const typeDefsMap = new Map([['Pipeceremony', { icon: '🪶' }]])
    const items = categorizeOtherActivities(
      [makeActivity({ activity_type: 'Pipeceremony', title: 'meditation' })],
      { meditation: '🧘' },
      typeDefsMap,
    )
    expect(items[0]!.icon).toBe('🪶')
  })

  it('falls back to title-based icon when type definition has no icon', () => {
    const typeDefsMap = new Map([['custom', {}]])
    const items = categorizeOtherActivities([makeActivity({ title: 'Yoga' })], { Yoga: '🧘' }, typeDefsMap)
    expect(items[0]!.icon).toBe('🧘')
  })
})

describe('categorizeMeals', () => {
  const makeMeal = (overrides: Partial<Meal> = {}): Meal =>
    ({
      id: '1',
      meal_type: 'breakfast',
      time: new Date('2026-01-01T08:00:00Z'),
      ...overrides,
    }) as Meal

  it('creates point items for meals', () => {
    const items = categorizeMeals([makeMeal()], {})
    expect(items[0]!.isPoint).toBe(true)
    expect(items[0]!.entity_type).toBe('meal')
  })

  it('uses default icon when no custom icon', () => {
    const items = categorizeMeals([makeMeal()], {})
    expect(items[0]!.icon).toBeDefined()
  })

  it('capitalizes meal type for label', () => {
    const items = categorizeMeals([makeMeal({ meal_type: 'lunch' })], {})
    expect(items[0]!.label).toBe('Lunch')
  })

  it('uses meal name when available', () => {
    const items = categorizeMeals([makeMeal({ name: 'Oatmeal' })], {})
    expect(items[0]!.label).toBe('Oatmeal')
  })

  it('creates separate items for food items with icons', () => {
    const meal = makeMeal({
      food_items: [
        { icon: '🥚', name: 'Egg' } as Meal['food_items'] extends (infer T)[] | undefined ? T : never,
        { icon: '🥓', name: 'Bacon' } as Meal['food_items'] extends (infer T)[] | undefined ? T : never,
      ],
    })
    const items = categorizeMeals([meal], {})
    expect(items).toHaveLength(2)
    expect(items[0]!.icon).toBe('🥚')
    expect(items[1]!.icon).toBe('🥓')
  })
})

describe('categorizeScreentimeActivities', () => {
  const makeActivity = (overrides: Partial<Activity> = {}): Activity =>
    ({
      activity_type: 'screentime',
      data: { category_path: 'Work > Programming' },
      end_time: new Date('2026-01-01T09:00:00Z'),
      id: 'act-1',
      source: 'rescuetime',
      start_time: new Date('2026-01-01T08:00:00Z'),
      ...overrides,
    }) as Activity

  const makeCategory = (overrides: Partial<ScreentimeCategory>): ScreentimeCategory =>
    ({
      id: 'cat-1',
      name: ['Work', 'Programming'],
      ...overrides,
    }) as ScreentimeCategory

  it('returns Screen Time column items routed to the activity entity', () => {
    const items = categorizeScreentimeActivities([makeActivity()], [], {}, new Set(), new Map())
    expect(items).toHaveLength(1)
    expect(items[0]!.column).toBe('Screen Time')
    expect(items[0]!.entity_type).toBe('activity')
  })

  it('uses last category-path segment as label', () => {
    const items = categorizeScreentimeActivities([makeActivity()], [], {}, new Set(), new Map())
    expect(items[0]!.label).toBe('Programming')
  })

  it('skips activities without an end_time', () => {
    const items = categorizeScreentimeActivities(
      [makeActivity({ end_time: undefined })],
      [],
      {},
      new Set(),
      new Map(),
    )
    expect(items).toEqual([])
  })

  it('skips activities of other types', () => {
    // `exercise` is neither the legacy umbrella nor in screentimeDerivedTypes — skip.
    const items = categorizeScreentimeActivities(
      [makeActivity({ activity_type: 'exercise' })],
      [],
      {},
      new Set(),
      new Map(),
    )
    expect(items).toEqual([])
  })

  it('includes derived screentime types via screentimeDerivedTypes (#718)', () => {
    const derived = makeActivity({
      activity_type: 'programming',
      data: { category_path: 'Work > Programming' },
    })
    const items = categorizeScreentimeActivities(
      [derived],
      [],
      {},
      new Set(['programming']),
      new Map([['programming', { color: '#22c55e', display_name: 'Programming' }]]),
    )
    expect(items).toHaveLength(1)
    expect(items[0]!.column).toBe('Screen Time')
  })

  it('includes a "Merged: ..." line when collapsed_types is present (#657)', () => {
    const collapsed = makeActivity({
      activity_type: 'work',
      collapsed_types: [
        { count: 2, type: 'programming' },
        { count: 1, type: 'meetings' },
      ],
      data: { category_path: 'Work' },
    })
    const items = categorizeScreentimeActivities(
      [collapsed],
      [],
      {},
      new Set(['work']),
      new Map([['work', { color: '#22c55e', display_name: 'Work' }]]),
    )
    expect(items[0]!.tooltip.details).toContain('Merged: Programming, Meetings')
  })

  it('names the sub-category of a nested bar without its sampling-span count', () => {
    const collapsed = makeActivity({
      activity_type: 'work',
      collapsed_types: [{ count: 47, type: 'programming' }],
      data: { category_path: 'Work > Programming' },
    })
    const items = categorizeScreentimeActivities(
      [collapsed],
      [],
      {},
      new Set(['work', 'programming']),
      new Map([['work', { color: '#22c55e', display_name: 'Work' }]]),
    )
    const merged = items[0]?.tooltip.details.filter((d) => d.startsWith('Merged:'))
    expect(merged).toEqual(['Merged: Programming'])
  })

  it('omits the "Merged: ..." line when the provenance only restates the bar', () => {
    // A top-level category's derived type has no parent_type, so it is never
    // retyped and a merged run carries [{ <own type>, N }]. N counts raw
    // sampling spans, and the bar links to its category rather than to a member,
    // so "Merged: Programming ×47" would be noise.
    const collapsed = makeActivity({
      activity_type: 'programming',
      collapsed_types: [{ count: 47, type: 'programming' }],
      data: { category_path: 'Programming' },
    })
    const items = categorizeScreentimeActivities(
      [collapsed],
      [],
      {},
      new Set(['programming']),
      new Map([['programming', { color: '#22c55e', display_name: 'Programming' }]]),
    )
    expect(items[0]!.tooltip.details.some((d) => d.startsWith('Merged:'))).toBe(false)
  })

  it('matches category by exact path for href and clears entity_id', () => {
    const items = categorizeScreentimeActivities(
      [makeActivity()],
      [makeCategory({ id: 'cat-prog' })],
      {},
      new Set(),
      new Map(),
    )
    expect(items[0]!.href).toBe('/screentime-categories/cat-prog')
    expect(items[0]!.entity_id).toBeUndefined()
  })

  it('walks up the path to find a parent-category match', () => {
    const items = categorizeScreentimeActivities(
      [makeActivity()],
      [makeCategory({ id: 'cat-work', name: ['Work'], color: '#abc' })],
      {},
      new Set(),
      new Map(),
    )
    expect(items[0]!.color).toBe('#abc')
    expect(items[0]!.href).toBe('/screentime-categories/cat-work')
  })

  it('keeps the activity id as entity_id when no category matches', () => {
    const items = categorizeScreentimeActivities([makeActivity()], [], {}, new Set(), new Map())
    expect(items[0]!.entity_id).toBe('act-1')
    expect(items[0]!.href).toBeUndefined()
  })

  it('uses the category icon keyed by the category id, before a path key from before', () => {
    const items = categorizeScreentimeActivities(
      [makeActivity()],
      [makeCategory({ id: 'cat-prog' })],
      { 'category:Work > Programming': '⌨️', 'category:cat-prog': '💻' },
      new Set(),
      new Map(),
    )
    expect(items[0]!.icon).toBe('💻')
  })

  it('uses category icon from itemIcons', () => {
    const items = categorizeScreentimeActivities(
      [makeActivity()],
      [],
      { 'category:Work > Programming': '💻' },
      new Set(),
      new Map(),
    )
    expect(items[0]!.icon).toBe('💻')
  })

  it('handles missing category_path gracefully', () => {
    const items = categorizeScreentimeActivities([makeActivity({ data: {} })], [], {}, new Set(), new Map())
    expect(items[0]!.label).toBe('Screen time')
  })

  // Hierarchy collapse retypes a derived activity to its parent slug while
  // leaving `data.category_path` set to the first child's path. The bar's
  // identity (label / color / href / icon) must come from the linked
  // category — the one whose `activity_type_name` matches the activity's
  // current type — not from the stale path.
  describe('after hierarchy collapse (retyped activity)', () => {
    const cat = (overrides: Partial<ScreentimeCategory>): ScreentimeCategory =>
      ({
        ignore_case: true,
        rule_type: 'regex',
        sort_order: 0,
        ...overrides,
      }) as ScreentimeCategory

    const workCategory = cat({
      activity_type_name: 'work_dev',
      color: '#9333ea',
      id: 'cat-work-dev',
      name: ['Work & Dev'],
    })
    const commsCategory = cat({
      activity_type_name: 'communications',
      color: '#0ea5e9',
      id: 'cat-comms',
      name: ['Work & Dev', 'Communications'],
    })

    const collapsedToWorkDev = makeActivity({
      activity_type: 'work_dev',
      collapsed_types: [
        { count: 1, type: 'communications' },
        { count: 1, type: 'software_dev' },
      ],
      data: { category_path: 'Work & Dev > Communications' }, // first member's path
    })

    it('labels the bar with the linked category leaf, not the stale path leaf', () => {
      const items = categorizeScreentimeActivities(
        [collapsedToWorkDev],
        [workCategory, commsCategory],
        {},
        new Set(['work_dev', 'communications']),
        new Map([
          ['work_dev', { color: '#9333ea', display_name: 'Work & Dev' }],
          ['communications', { color: '#0ea5e9', display_name: 'Communications' }],
        ]),
      )
      expect(items[0]!.label).toBe('Work & Dev')
    })

    it('uses the linked parent category color, not the first child', () => {
      const items = categorizeScreentimeActivities(
        [collapsedToWorkDev],
        [workCategory, commsCategory],
        {},
        new Set(['work_dev', 'communications']),
        new Map(),
      )
      expect(items[0]!.color).toBe('#9333ea')
    })

    it('hrefs to the parent category, not to the first child', () => {
      const items = categorizeScreentimeActivities(
        [collapsedToWorkDev],
        [workCategory, commsCategory],
        {},
        new Set(['work_dev', 'communications']),
        new Map(),
      )
      expect(items[0]!.href).toBe('/screentime-categories/cat-work-dev')
    })

    it('clears entity_id when the bar is linked to the parent category', () => {
      const items = categorizeScreentimeActivities(
        [collapsedToWorkDev],
        [workCategory, commsCategory],
        {},
        new Set(['work_dev', 'communications']),
        new Map(),
      )
      expect(items[0]!.entity_id).toBeUndefined()
    })

    it('icon comes from the parent category path, not the first child', () => {
      // itemIcons has both — the resolver should walk the parent's path.
      const items = categorizeScreentimeActivities(
        [collapsedToWorkDev],
        [workCategory, commsCategory],
        {
          'category:Work & Dev': '🏢',
          'category:Work & Dev > Communications': '💬',
        },
        new Set(['work_dev', 'communications']),
        new Map(),
      )
      expect(items[0]!.icon).toBe('🏢')
    })

    it('icon comes from the parent category id key, not the first child', () => {
      const items = categorizeScreentimeActivities(
        [collapsedToWorkDev],
        [workCategory, commsCategory],
        { 'category:cat-comms': '💬', 'category:cat-work-dev': '🏢' },
        new Set(['work_dev', 'communications']),
        new Map(),
      )
      expect(items[0]!.icon).toBe('🏢')
    })

    it('uses def display_name + def color + no href when the parent category is deleted', () => {
      // Edge case: the parent category was deleted between sync and render.
      // We must NOT fall back to matching the first-child path — that would
      // mislabel the bar and link to a fragment. def carries the right name.
      const items = categorizeScreentimeActivities(
        [collapsedToWorkDev],
        [commsCategory], // workCategory deleted
        {},
        new Set(['work_dev', 'communications']),
        new Map([['work_dev', { color: '#9333ea', display_name: 'Work & Dev' }]]),
      )
      expect(items[0]!.label).toBe('Work & Dev')
      expect(items[0]!.color).toBe('#9333ea')
      expect(items[0]!.href).toBeUndefined()
    })

    it('tooltip falls through to def display_name when there is no path or category', () => {
      // Derived activity with no `data.category_path` — exercise the
      // tooltipPath chain end-to-end. Without || (vs ??) the chain would
      // stop at categoryPathStr=='' and never reach def.display_name.
      const noPathActivity = makeActivity({
        activity_type: 'work_dev',
        data: {},
      })
      const items = categorizeScreentimeActivities(
        [noPathActivity],
        [],
        {},
        new Set(['work_dev']),
        new Map([['work_dev', { color: '#9333ea', display_name: 'Work & Dev' }]]),
      )
      expect(items[0]!.label).toBe('Work & Dev')
      expect(items[0]!.tooltip.details.some((d) => d === 'Work & Dev')).toBe(true)
    })
  })

  // Legacy v1 umbrella activities (activity_type='screentime') must keep
  // their pre-#728 label behaviour: the label is the actual leaf of
  // `data.category_path`, even when only an ancestor category is registered.
  it('legacy umbrella keeps path leaf as label even when only parent matches', () => {
    const items = categorizeScreentimeActivities(
      [makeActivity()], // activity_type='screentime', path='Work > Programming'
      [makeCategory({ id: 'cat-work', name: ['Work'], color: '#abc' })], // only Work registered
      {},
      new Set(),
      new Map(),
    )
    expect(items[0]!.label).toBe('Programming') // path leaf preserved
    expect(items[0]!.color).toBe('#abc') // color walks up to Work
    expect(items[0]!.href).toBe('/screentime-categories/cat-work')
  })
})
