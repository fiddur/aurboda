// The web menu and the Android More tab are both built from this file: `pnpm generate` writes it
// as Kotlin (`generate-menu-kotlin.ts`), so a change here reaches both.

export interface NavLink {
  href: string
  label: string
  icon?: string
  description?: string
  adminOnly?: boolean
}

export type NavSectionId = 'log' | 'training' | 'explore' | 'sharing' | 'setup'

export interface NavSection {
  id: NavSectionId
  label: string
  icon: string
  links: NavLink[]
}

export const NAV_TOP_LINKS: NavLink[] = [
  { href: '/', label: 'Home', icon: '🏠' },
  { href: '/add', label: 'Add', icon: '➕', description: 'Add an activity, a metric or a note.' },
]

export const NAV_SECTIONS: NavSection[] = [
  {
    id: 'log',
    label: 'Log',
    icon: '✏️',
    links: [
      {
        href: '/journal',
        label: 'Journal',
        icon: '📔',
        description: 'Dated entries in your own words, with pictures and voice notes.',
      },
      {
        href: '/meals',
        label: 'Meals',
        icon: '🍽️',
        description: 'Log what you eat and see calories and nutrients.',
      },
      {
        href: '/check-ins',
        label: 'Check-ins',
        icon: '☑️',
        description: 'Short forms you fill in, like a morning check-in, logged as metrics.',
      },
      {
        href: '/tests',
        label: 'Tests',
        icon: '🧠',
        description: 'Short reaction time and memory tests you take any time, logged as metrics.',
      },
      {
        href: '/reports',
        label: 'Reports',
        icon: '🧪',
        description: 'Lab results and other values you enter by hand.',
      },
      {
        href: '/people',
        label: 'People',
        icon: '👥',
        description: 'The people in your life, their birthdays and the dates that matter. Private.',
      },
    ],
  },
  {
    id: 'training',
    label: 'Training',
    icon: '🏋️',
    links: [
      {
        href: '/strength',
        label: 'Strength',
        icon: '💪',
        description:
          'See how each muscle stands, start or plan a workout, and follow your strength score and exercises.',
      },
      {
        href: '/fitness',
        label: 'Fitness',
        icon: '🏅',
        description:
          'Your fitness tests in one place, each scored against a level to reach, and one fitness score.',
      },
      {
        href: '/training-load',
        label: 'Training load',
        icon: '📈',
        description: 'Fitness, fatigue and form from your workouts.',
      },
      {
        href: '/routes',
        label: 'Routes',
        icon: '🗺️',
        description: 'The ways you run, walk or ride again and again.',
      },
      {
        href: '/segments',
        label: 'Segments',
        icon: '⏱️',
        description: 'Stretches of road with your best times.',
      },
    ],
  },
  {
    id: 'explore',
    label: 'Explore',
    icon: '🧭',
    links: [
      {
        href: '/timeline',
        label: 'Timeline',
        icon: '🕒',
        description: 'Your day, week or month on one scrolling line.',
      },
      {
        href: '/media',
        label: 'Media',
        icon: '🎧',
        description: 'What you listened to and watched: your top artists, albums and tracks.',
      },
      {
        href: '/data',
        label: 'Data',
        icon: '🗂️',
        description: 'Every metric and activity you have, to browse and edit.',
      },
      { href: '/chart', label: 'Chart', icon: '📊', description: 'Draw any of your data over time.' },
      {
        href: '/correlations',
        label: 'Analyze',
        icon: '🔍',
        description: 'Find out what goes together, like exercise and sleep.',
      },
      {
        href: '/goals',
        label: 'Goals',
        icon: '🎯',
        description: 'Targets for sleep, steps and more, and how you are doing.',
      },
      {
        href: '/places',
        label: 'Places',
        icon: '📍',
        description: 'A map of where you have been, and your named places.',
      },
    ],
  },
  {
    id: 'sharing',
    label: 'Sharing',
    icon: '🌐',
    links: [
      { href: '/feed', label: 'Feed', icon: '📰', description: 'Posts from you and the people you follow.' },
      {
        href: '/dashboards',
        label: 'Dashboards',
        icon: '🖼️',
        description: 'Public pages that show chosen parts of your data.',
      },
      {
        href: '/challenges',
        label: 'Challenges',
        icon: '🏆',
        description: 'Compete with friends, here or on other servers.',
      },
    ],
  },
  {
    id: 'setup',
    label: 'Setup',
    icon: '🛠️',
    links: [
      {
        href: '/data-sources',
        label: 'Data sources',
        icon: '🔌',
        description: 'Every source at a glance, and how to connect one.',
      },
      {
        href: '/activity-types',
        label: 'Activity types',
        icon: '🏷️',
        description: 'The kinds of activity you log, with their icons and fields.',
      },
      {
        href: '/metric-types',
        label: 'Metric types',
        icon: '🔢',
        description: 'Every kind of number you keep, built-in or your own, with its measurements.',
      },
      {
        href: '/screentime-categories',
        label: 'Screen time',
        icon: '📱',
        description: 'Sort your apps and sites into categories, and see what has none yet.',
      },
      {
        href: '/deduction-rules',
        label: 'Rules',
        icon: '🪄',
        description: 'Create activities from your data automatically.',
      },
      {
        href: '/reminders',
        label: 'Reminders',
        icon: '⏰',
        description: 'Recurring reminders to log or do something.',
      },
      {
        href: '/admin',
        label: 'Admin',
        icon: '🛡️',
        description: 'Server settings and users.',
        adminOnly: true,
      },
    ],
  },
]

export const HELP_LINK: NavLink = { href: '/help', label: 'Help & support', icon: '❓' }

export const SETTINGS_LINK: NavLink = { href: '/settings', label: 'Settings', icon: '⚙' }

/** The menus show it after the last section, with how many pages are hidden; it is no page of its own. */
export const CUSTOMIZE_MENU_LINK: NavLink = { href: '/settings#menu', label: 'Customize menu', icon: '🎛️' }

export const NOTIFICATIONS_LINK: NavLink = { href: '/notifications', label: 'Notifications', icon: '🔔' }

/** Pages that only the Android app's More tab lists; on the web they are reached from other pages. */
export const APP_ONLY_LINKS: NavLink[] = [
  { href: '/audit-log', label: 'Audit log', icon: '📋', description: 'Recent syncs, imports and errors.' },
]

/** Screens only the Android app has; `app:` keeps them apart from the paths of web pages. */
export const APP_SCREENS: NavLink[] = [
  { href: 'app:sync', label: 'Sync', icon: '🔄' },
  { href: 'app:live', label: 'Live sensors', icon: '📡' },
  { href: 'app:account', label: 'Account & server', icon: '👤' },
]

/** Menu paths that are never hidden, whatever `hidden_pages` says; everything under `/admin` too. */
export const MENU_ALWAYS_SHOWN = ['/', '/settings', '/help', '/notifications', '/admin'] as const

const isAlwaysShownPath = (path: string): boolean =>
  (MENU_ALWAYS_SHOWN as readonly string[]).includes(path) || path.startsWith('/admin/')

/**
 * The paths `hidden_pages` can hold: every menu link the web menu or the app's More tab can leave
 * out. A path no longer in a menu has no switch to clear it, so it is dropped when settings are saved.
 */
export const HIDEABLE_MENU_PATHS: readonly string[] = [
  ...NAV_TOP_LINKS,
  ...NAV_SECTIONS.flatMap((section) => section.links),
  ...APP_ONLY_LINKS,
]
  .map((link) => link.href)
  .filter((path) => !isAlwaysShownPath(path))

/** `paths` without the ones that are not hideable menu paths, and without repeats. */
export const keepHideableMenuPaths = (paths: readonly string[]): string[] => {
  const hideable = new Set(HIDEABLE_MENU_PATHS)
  return [...new Set(paths)].filter((path) => hideable.has(path))
}

export const MAX_PINNED_PAGES = 6

/** The paths `pinned_pages` can hold: every link in a menu section, the admin-only one included. */
export const PINNABLE_MENU_PATHS: readonly string[] = NAV_SECTIONS.flatMap((section) => section.links).map(
  (link) => link.href,
)

/** `paths` without the ones that are not pinnable menu paths, and without repeats. */
export const keepPinnableMenuPaths = (paths: readonly string[]): string[] => {
  const pinnable = new Set(PINNABLE_MENU_PATHS)
  return [...new Set(paths)].filter((path) => pinnable.has(path))
}

export const MAX_APP_TABS = 4

/** The places between Home and More on the Android app's bottom bar until the user chooses (`app_tabs`). */
export const DEFAULT_APP_TABS: readonly string[] = ['/add', '/feed', 'app:sync']

/** What the Android app's bottom bar can hold, grouped as the picker in Settings lists it. */
export const APP_TAB_GROUPS: { id: string; label: string; links: NavLink[] }[] = [
  {
    id: 'main',
    label: 'Main',
    links: [...NAV_TOP_LINKS.filter((link) => link.href !== '/'), NOTIFICATIONS_LINK],
  },
  ...NAV_SECTIONS.map(({ id, label, links }) => ({ id, label, links })),
  { id: 'other', label: 'Other', links: [...APP_SCREENS, SETTINGS_LINK, HELP_LINK, ...APP_ONLY_LINKS] },
]

/** The entries `app_tabs` can hold, the admin-only one included. */
export const APP_TAB_PATHS: readonly string[] = APP_TAB_GROUPS.flatMap((group) => group.links).map(
  (link) => link.href,
)

/** `entries` without the ones the bottom bar cannot hold, and without repeats. */
export const keepAppTabs = (entries: readonly string[]): string[] => {
  const known = new Set(APP_TAB_PATHS)
  return [...new Set(entries)].filter((entry) => known.has(entry))
}
