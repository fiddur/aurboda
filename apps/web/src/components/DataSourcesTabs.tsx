import { useLocation } from 'preact-iso'

import { tabHref } from './tab-href'

const tabs = [
  { label: 'Live sync', path: '/data-sources' },
  { label: 'Import history', path: '/data-sources/import' },
]

export function DataSourcesTabs() {
  const { path, query } = useLocation()

  return (
    <nav class="tabs" aria-label="Data sources">
      {tabs.map((tab) => (
        <a
          key={tab.path}
          href={tabHref(tab.path, query)}
          class={tab.path === path ? 'tab tab--active' : 'tab'}
          aria-current={tab.path === path ? 'page' : undefined}
        >
          {tab.label}
        </a>
      ))}
    </nav>
  )
}
