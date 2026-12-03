import { useLocation } from 'preact-iso'
import { useEffect } from 'preact/hooks'

import { ensureStatusLoaded, officialFeedEnabled } from '../state/auth'
import { helpTabHref, helpTabs } from './help-tabs'

export function HelpTabs() {
  const { path, query } = useLocation()

  useEffect(() => {
    ensureStatusLoaded()
  }, [])

  return (
    <nav class="tabs" aria-label="Help & support">
      {helpTabs(officialFeedEnabled.value).map((tab) => (
        <a
          key={tab.path}
          href={helpTabHref(tab.path, query)}
          class={tab.path === path ? 'tab tab--active' : 'tab'}
          aria-current={tab.path === path ? 'page' : undefined}
        >
          {tab.label}
        </a>
      ))}
    </nav>
  )
}
