import { useState } from 'preact/hooks'

import { requestErrorMessage } from '../state/api'
import { useScrollToHash } from '../utils/useScrollToHash'
import { menuSettingsView } from './menu-settings'
import { MAX_PINNED_PAGES, toggleHiddenPage, togglePinnedPage } from './nav-links'
import { PinButton } from './PinButton'
import { type SaveStatus, SaveStatusIndicator } from './SaveStatusIndicator'
import { SettingsSection } from './SettingsSection'
import { type MenuSettingsPatch, useMenuSettings, useSaveMenuSettings } from './useMenuSettings'

const SECTION_ID = 'menu'

export function MenuSettings() {
  const [status, setStatus] = useState<SaveStatus>({ status: 'idle' })
  const { hidden, loaded, loading, pinned } = useMenuSettings()
  useScrollToHash(SECTION_ID, !loading)
  const save = useSaveMenuSettings({
    onError: (err) => setStatus({ error: requestErrorMessage(err, 'Could not save'), status: 'error' }),
    onSaved: () => setStatus({ status: 'saved', time: new Date() }),
  })
  const view = menuSettingsView(hidden, pinned)

  const submit = (patch: MenuSettingsPatch) => {
    setStatus({ status: 'saving' })
    save(patch)
  }

  const toggle = (path: string) => (e: Event) =>
    submit({ hidden_pages: toggleHiddenPage(hidden, path, (e.target as HTMLInputElement).checked) })

  return (
    <SettingsSection
      id={SECTION_ID}
      title="Menu"
      description="Choose which pages show in the menu, and pin the ones you use most to the top of it with the star. A hidden page keeps its data and still opens from links and its address; Home, Settings, Help and Notifications always show."
      headerExtra={<SaveStatusIndicator state={status} />}
    >
      <p class="menu-pinned-count">
        Pinned: {view.pinnedCount} of {MAX_PINNED_PAGES}. Pinned pages show at the top of the menu.
      </p>
      {view.hiddenCount > 0 && (
        <button
          type="button"
          class="btn-secondary menu-show-all"
          onClick={() => submit({ hidden_pages: [] })}
        >
          Show all pages ({view.hiddenCount} hidden)
        </button>
      )}
      {view.groups.map((group) => (
        <div class="menu-group" key={group.id}>
          <h4 class="menu-group-title">{group.label}</h4>
          {group.switches.map((item) => (
            <div class="menu-setting" key={item.path}>
              <label class="menu-setting-text" for={`menu-switch-${item.path.slice(1)}`}>
                <strong>{item.label}</strong>
                <span class="menu-setting-description">{item.description}</span>
              </label>
              {item.pinnable && (
                <PinButton
                  path={item.path}
                  label={item.label}
                  pinned={pinned}
                  loaded={loaded}
                  onToggle={(path) => submit({ pinned_pages: togglePinnedPage(pinned, path) })}
                />
              )}
              <input
                type="checkbox"
                id={`menu-switch-${item.path.slice(1)}`}
                class="menu-setting-switch"
                aria-label={`Show ${item.label} in the menu`}
                checked={item.shown}
                onChange={toggle(item.path)}
              />
            </div>
          ))}
        </div>
      ))}
    </SettingsSection>
  )
}
