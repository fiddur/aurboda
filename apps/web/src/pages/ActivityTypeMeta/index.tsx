import { useQuery } from '@tanstack/react-query'
import { useLocation, useRoute } from 'preact-iso'

import {
  ACTIVITY_TYPE_TABS,
  activityTypeHref,
  activityTypeTab,
  type ActivityTypeTab,
} from '../../components/activity-type-tab'
import { IconPreview } from '../../components/IconPreview'
import { fetchActivityTypeDefinitions } from '../../state/api'
import { toDisplayName } from '../../utils/displayName'
import { usePageTitle } from '../../utils/pageTitle'
import { OverviewTab } from './OverviewTab'
import { SettingsTab } from './SettingsTab'
import { typeSettings } from './typeSettings'
import './style.css'

const DURATION_CATEGORIES = new Set(['exercise', 'sleep_rest'])

function ActivityTypeHeader({
  name,
  displayName,
  icon,
  color,
  category,
}: {
  name: string
  displayName: string
  icon: string
  color: string
  category: string
}) {
  return (
    <div class="activity-type-meta-header">
      <div class="activity-type-meta-title-row">
        {icon ? (
          <IconPreview icon={icon} size={32} />
        ) : (
          <span class="activity-type-meta-icon-placeholder">?</span>
        )}
        <h1>{displayName}</h1>
      </div>
      <div class="activity-type-meta-badges">
        <span class="activity-type-meta-category-badge">{toDisplayName(category)}</span>
        <span class="activity-type-meta-color-dot" style={{ background: color }} />
        {name !== displayName && <span class="activity-type-meta-name-muted">{name}</span>}
      </div>
    </div>
  )
}

const TabLinks = ({ name, tab, embed }: { name: string; tab: ActivityTypeTab; embed?: string }) => (
  <nav class="tabs" aria-label="Activity type">
    {ACTIVITY_TYPE_TABS.map(({ key, label }) => (
      <a
        key={key}
        href={activityTypeHref(name, { embed, tab: key })}
        class={key === tab ? 'tab tab--active' : 'tab'}
        aria-current={key === tab ? 'page' : undefined}
      >
        {label}
      </a>
    ))}
  </nav>
)

export function ActivityTypeMeta() {
  const { params } = useRoute()
  const { query } = useLocation()
  const name = params.name as string
  const tab = activityTypeTab(query)

  const { data: definitions } = useQuery({
    queryFn: fetchActivityTypeDefinitions,
    queryKey: ['activityTypeDefinitions'],
    staleTime: 5 * 60 * 1000,
  })

  const typeDef = definitions?.find((d) => d.name === name)
  const settings = typeSettings(typeDef, name)
  usePageTitle(settings.display_name)

  return (
    <div class="page page--full activity-type-meta-page">
      <ActivityTypeHeader
        name={name}
        displayName={settings.display_name}
        icon={settings.icon}
        color={settings.color}
        category={settings.display_category}
      />

      <TabLinks name={name} tab={tab} embed={query.embed} />

      {tab === 'settings' ? (
        <SettingsTab key={name} name={name} settings={settings} typeDef={typeDef} definitions={definitions} />
      ) : (
        <OverviewTab
          name={name}
          typeDef={typeDef}
          isDuration={DURATION_CATEGORIES.has(settings.display_category)}
        />
      )}
    </div>
  )
}
