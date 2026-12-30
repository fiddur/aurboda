import { APP_TAB_GROUPS, DEFAULT_APP_TABS, keepAppTabs, MAX_APP_TABS } from '@aurboda/api-spec'

import type { MenuSettingsPatch } from './useMenuSettings'

import { appTabOptions, isDefaultAppTabs, setAppTab } from './app-tabs'

const appTabLabel = (entry: string): string =>
  APP_TAB_GROUPS.flatMap((group) => group.links).find((link) => link.href === entry)?.label ?? entry

const USUAL_TABS = DEFAULT_APP_TABS.map(appTabLabel).join(', ')

/** Home is the app's first tab. */
const FIRST_CHOSEN_TAB = 2

interface Props {
  tabs: readonly string[]
  hidden: readonly string[]
  isAdmin: boolean
  loaded: boolean
  /** The page is in a version of the app whose tabs are always the same. */
  outdatedApp: boolean
  onSave: (patch: MenuSettingsPatch) => void
}

export function AppTabsSettings({ hidden, isAdmin, loaded, onSave, outdatedApp, tabs }: Props) {
  const chosen = keepAppTabs(tabs)
  const places = chosen.length < MAX_APP_TABS ? [...chosen, ''] : chosen
  const groups = appTabOptions(hidden, isAdmin, chosen)

  return (
    <div class="app-tabs">
      <h4 class="menu-group-title">Bottom bar in the Android app</h4>
      <p class="app-tabs-text">
        Home is always first and More is always last. Choose up to {MAX_APP_TABS} places to go between them.
        Everything else is under More.
      </p>
      {outdatedApp && (
        <p class="app-tabs-text">
          This version of the app always has the usual tabs. Update it to use yours.
        </p>
      )}
      {places.map((entry, index) => (
        <label class="app-tab" key={index}>
          <span class="app-tab-name">Tab {index + FIRST_CHOSEN_TAB}</span>
          <select
            value={entry}
            disabled={!loaded}
            onChange={(e) =>
              onSave({ app_tabs: setAppTab(chosen, index, (e.target as HTMLSelectElement).value) })
            }
          >
            <option value="">None</option>
            {groups.map((group) => (
              <optgroup key={group.id} label={group.label}>
                {group.options.map((option) => (
                  <option key={option.value} value={option.value}>
                    {option.label}
                  </option>
                ))}
              </optgroup>
            ))}
          </select>
        </label>
      ))}
      <p class="app-tabs-text">Choose one that is already on the bar to swap the two.</p>
      {!isDefaultAppTabs(tabs) && (
        <button type="button" class="btn-secondary" onClick={() => onSave({ app_tabs: null })}>
          Use the usual tabs ({USUAL_TABS})
        </button>
      )}
    </div>
  )
}
