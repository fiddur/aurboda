import { APP_TAB_GROUPS, DEFAULT_APP_TABS, keepAppTabs, MAX_APP_TABS } from '@aurboda/api-spec'

import { isPageHidden, type NavLink } from './nav-links'

export interface AppTabOptionGroup {
  id: string
  label: string
  options: { value: string; label: string }[]
}

/**
 * What a place on the Android app's bottom bar can be set to. A page that does not show in the menu (hidden, or
 * Admin for others) does not show on the bar either, so it is left out, unless it is `chosen`: then its row says so.
 */
export const appTabOptions = (
  hidden: readonly string[],
  isAdmin: boolean,
  chosen: readonly string[],
): AppTabOptionGroup[] => {
  const shows = (link: NavLink) => (isAdmin || !link.adminOnly) && !isPageHidden(link.href, hidden)
  return APP_TAB_GROUPS.map(({ id, label, links }) => ({
    id,
    label,
    options: links
      .filter((link) => shows(link) || chosen.includes(link.href))
      .map((link) => ({ label: shows(link) ? link.label : `${link.label} (hidden)`, value: link.href })),
  })).filter((group) => group.options.length > 0)
}

/**
 * `tabs` with `entry` at `index`; `''` takes the place away. An entry that is already in another place
 * swaps the two, and moves last when `index` is the empty place after them.
 */
export const setAppTab = (tabs: readonly string[], index: number, entry: string): string[] => {
  const kept = keepAppTabs(tabs)
  if (entry === '') return kept.filter((_, i) => i !== index)
  if (index >= kept.length) return [...kept.filter((tab) => tab !== entry), entry].slice(0, MAX_APP_TABS)
  const replaced = kept[index]
  return kept.map((tab, i) => (i === index ? entry : tab === entry ? replaced : tab))
}

export const isDefaultAppTabs = (tabs: readonly string[]): boolean => {
  const kept = keepAppTabs(tabs)
  return kept.length === DEFAULT_APP_TABS.length && kept.every((tab, i) => tab === DEFAULT_APP_TABS[i])
}
