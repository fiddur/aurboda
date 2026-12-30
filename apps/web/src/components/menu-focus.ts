import { HIDEABLE_MENU_PATHS, keepHideableMenuPaths, keepPinnableMenuPaths } from '@aurboda/api-spec'

export type FocusAreaId = 'health' | 'strength' | 'endurance' | 'nutrition' | 'journal' | 'screen' | 'sharing'

/** `everything` stands alone: it is never selected together with an area. */
export type FocusId = FocusAreaId | 'everything'

export interface FocusArea {
  id: FocusAreaId
  label: string
  pages: readonly string[]
  /** The page pinned for the area when the user has no pins of their own. */
  mainPage: string
}

export const FOCUS_AREAS: readonly FocusArea[] = [
  {
    id: 'health',
    label: 'Sleep and health',
    mainPage: '/timeline',
    pages: ['/timeline', '/chart', '/correlations', '/goals', '/reports', '/tests'],
  },
  {
    id: 'strength',
    label: 'Strength and fitness',
    mainPage: '/strength',
    pages: ['/strength', '/fitness', '/training-load'],
  },
  {
    id: 'endurance',
    label: 'Running and endurance',
    mainPage: '/routes',
    pages: ['/training-load', '/routes', '/segments', '/places'],
  },
  { id: 'nutrition', label: 'Nutrition', mainPage: '/meals', pages: ['/meals'] },
  {
    id: 'journal',
    label: 'Journal and habits',
    mainPage: '/journal',
    pages: ['/journal', '/check-ins', '/people', '/reminders'],
  },
  {
    id: 'screen',
    label: 'Screen time and media',
    mainPage: '/screentime-categories',
    pages: ['/screentime-categories', '/media'],
  },
  {
    id: 'sharing',
    label: 'Sharing and challenges',
    mainPage: '/feed',
    pages: ['/feed', '/dashboards', '/challenges'],
  },
]

export const FOCUS_CHOICES: readonly { id: FocusId; label: string }[] = [
  ...FOCUS_AREAS.map(({ id, label }) => ({ id, label })),
  { id: 'everything', label: 'Everything' },
]

/** Pages that leaving an area out never hides. */
export const BASIC_PAGES: readonly string[] = [
  '/add',
  '/timeline',
  '/data',
  '/chart',
  '/correlations',
  '/goals',
  '/data-sources',
  '/activity-types',
  '/metric-types',
]

const MAX_FOCUS_PINS = 4

const pagesOf = (areas: readonly FocusArea[]): string[] => [...new Set(areas.flatMap((area) => area.pages))]

const isEverything = (selected: readonly FocusId[]): boolean => selected.includes('everything')

/** The `hidden_pages` that tailoring to `selected` gives; a page in no area stays as it is in `hidden`. */
export const hiddenForFocus = (selected: readonly FocusId[], hidden: readonly string[]): string[] => {
  if (isEverything(selected)) return []
  const chosen = pagesOf(FOCUS_AREAS.filter((area) => selected.includes(area.id)))
  const leftOut = pagesOf(FOCUS_AREAS).filter((page) => !chosen.includes(page) && !BASIC_PAGES.includes(page))
  return [...new Set([...hidden.filter((page) => !chosen.includes(page)), ...leftOut])]
}

export const focusFromHidden = (hidden: readonly string[]): FocusId[] => {
  const hiddenPages = keepHideableMenuPaths(hidden)
  if (hiddenPages.length === 0) return ['everything']
  return FOCUS_AREAS.filter(
    (area) => !area.pages.some((page) => !BASIC_PAGES.includes(page) && hiddenPages.includes(page)),
  ).map((area) => area.id)
}

export const pinsForFocus = (selected: readonly FocusId[]): string[] =>
  isEverything(selected)
    ? []
    : FOCUS_AREAS.filter((area) => selected.includes(area.id))
        .map((area) => area.mainPage)
        .slice(0, MAX_FOCUS_PINS)

export const toggleFocus = (selected: readonly FocusId[], id: FocusId): FocusId[] => {
  if (selected.includes(id)) return selected.filter((s) => s !== id)
  return id === 'everything' ? [id] : [...selected.filter((s) => s !== 'everything'), id]
}

export interface MenuPages {
  hidden: readonly string[]
  pinned: readonly string[]
}

export interface FocusPatch {
  hidden_pages: string[]
  pinned_pages?: string[]
}

/** The one settings change that tailors the menu; pins are set only for a user who has none. */
export const focusPatch = (selected: readonly FocusId[], current: MenuPages): FocusPatch => {
  const pins = keepPinnableMenuPaths(current.pinned).length === 0 ? pinsForFocus(selected) : []
  return {
    hidden_pages: hiddenForFocus(selected, current.hidden),
    ...(pins.length > 0 ? { pinned_pages: pins } : {}),
  }
}

const sameList = (a: readonly string[], b: readonly string[]): boolean => a.join() === b.join()

/** Whether `pages` are the ones that sending a patch over `before` gives. */
export const samePages = (
  { before, sent }: { before: MenuPages; sent: FocusPatch },
  pages: MenuPages,
): boolean =>
  sameList(sent.hidden_pages, pages.hidden) && sameList(sent.pinned_pages ?? before.pinned, pages.pinned)

export const changesMenu = (patch: FocusPatch, hidden: readonly string[]): boolean =>
  patch.pinned_pages !== undefined ||
  HIDEABLE_MENU_PATHS.some((page) => patch.hidden_pages.includes(page) !== hidden.includes(page))
