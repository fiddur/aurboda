import { useState } from 'preact/hooks'

import { canChooseAppTabs, isEmbedded } from '../embed'
import { requestErrorMessage } from '../state/api'
import { auth } from '../state/auth'
import { useScrollToHash } from '../utils/useScrollToHash'
import { AppTabsSettings } from './AppTabsSettings'
import { FOCUS_QUESTION, FocusPicker, useFocusTailoring } from './FocusPicker'
import { menuSettingsView } from './menu-settings'
import { MAX_PINNED_PAGES, type MenuSwitch, toggleHiddenPage, togglePinnedPage } from './nav-links'
import { PinButton } from './PinButton'
import { type SaveStatus, SaveStatusIndicator } from './SaveStatusIndicator'
import { SettingsSection } from './SettingsSection'
import { type MenuSettingsPatch, useMenuSettings, useSaveMenuSettings } from './useMenuSettings'

const SECTION_ID = 'menu'

const switchId = (path: string) => `menu-switch-${path.slice(1)}`

function SettingText({ item }: { item: MenuSwitch }) {
  const text = (
    <>
      <strong>{item.label}</strong>
      <span class="menu-setting-description">{item.description}</span>
    </>
  )
  return item.hideable ? (
    <label class="menu-setting-text" for={switchId(item.path)}>
      {text}
    </label>
  ) : (
    <div class="menu-setting-text">{text}</div>
  )
}

export function MenuSettings() {
  const [status, setStatus] = useState<SaveStatus>({ status: 'idle' })
  const settings = useMenuSettings()
  const { appTabs, hidden, loaded, loading, pinned } = settings
  useScrollToHash(SECTION_ID, !loading)
  const save = useSaveMenuSettings({
    onError: (err) => setStatus({ error: requestErrorMessage(err, 'Could not save'), status: 'error' }),
    onSaved: () => setStatus({ status: 'saved', time: new Date() }),
  })
  const focus = useFocusTailoring(settings, {
    onSaved: () => setStatus({ status: 'saved', time: new Date() }),
  })
  const isAdmin = !!auth.value.is_admin
  const view = menuSettingsView(hidden, pinned, isAdmin)

  const submit = (patch: MenuSettingsPatch) => {
    setStatus({ status: 'saving' })
    save(patch)
  }

  const toggle = (path: string) => (e: Event) =>
    submit({ hidden_pages: toggleHiddenPage(hidden, path, (e.target as HTMLInputElement).checked) })

  const inApp = isEmbedded()
  const appTabsSettings = (
    <AppTabsSettings
      tabs={appTabs}
      hidden={hidden}
      isAdmin={isAdmin}
      loaded={loaded}
      outdatedApp={inApp && !canChooseAppTabs()}
      onSave={submit}
    />
  )

  return (
    <SettingsSection
      id={SECTION_ID}
      title="Menu"
      description="Choose which pages show in the menu, and pin the ones you use most to the top of it with the star. A hidden page keeps its data and still opens from links and its address; Home, Settings, Help and Notifications always show."
      headerExtra={<SaveStatusIndicator state={status} />}
    >
      <div class="menu-focus">
        <h4 class="menu-group-title">{FOCUS_QUESTION}</h4>
        <FocusPicker focus={focus} loaded={loaded} />
      </div>
      {inApp && appTabsSettings}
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
              <SettingText item={item} />
              {item.pinnable && (
                <PinButton
                  path={item.path}
                  label={item.label}
                  pinned={pinned}
                  loaded={loaded}
                  onToggle={(path) => submit({ pinned_pages: togglePinnedPage(pinned, path) })}
                />
              )}
              {item.hideable && (
                <input
                  type="checkbox"
                  id={switchId(item.path)}
                  class="menu-setting-switch"
                  aria-label={`Show ${item.label} in the menu`}
                  checked={item.shown}
                  disabled={!loaded}
                  onChange={toggle(item.path)}
                />
              )}
            </div>
          ))}
        </div>
      ))}
      {!inApp && appTabsSettings}
    </SettingsSection>
  )
}
