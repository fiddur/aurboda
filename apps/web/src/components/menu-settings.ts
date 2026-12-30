import {
  countPinnedPages,
  CUSTOMIZE_MENU_LINK,
  isPageHidden,
  type MenuSwitch,
  menuSwitches,
} from './nav-links'

export interface MenuSettingsGroup {
  id: string
  label: string
  switches: (MenuSwitch & { shown: boolean })[]
}

export interface MenuSettingsView {
  groups: MenuSettingsGroup[]
  hiddenCount: number
  pinnedCount: number
}

/** What the Settings → Menu section shows: each switch's state, how many are off, and how many pages are pinned. */
export const menuSettingsView = (
  hidden: readonly string[],
  pinned: readonly string[],
  isAdmin = false,
): MenuSettingsView => {
  const groups = menuSwitches(isAdmin).map((group) => ({
    ...group,
    switches: group.switches.map((s) => ({ ...s, shown: !isPageHidden(s.path, hidden) })),
  }))
  const hiddenCount = groups.flatMap((g) => g.switches).filter((s) => !s.shown).length
  return { groups, hiddenCount, pinnedCount: countPinnedPages(pinned) }
}

export const customizeMenuLabel = (hidden: readonly string[]): string => {
  const { hiddenCount } = menuSettingsView(hidden, [])
  return hiddenCount > 0 ? `${CUSTOMIZE_MENU_LINK.label} (${hiddenCount} hidden)` : CUSTOMIZE_MENU_LINK.label
}
