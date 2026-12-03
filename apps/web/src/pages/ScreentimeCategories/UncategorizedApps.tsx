import type {
  ScreentimeCategory,
  UncategorizedApp,
  UncategorizedApps as UncategorizedAppsData,
} from '@aurboda/api-spec'

import { keepPreviousData, useQuery } from '@tanstack/react-query'
import { useState } from 'preact/hooks'

import { fetchScreentimeCategories, fetchUncategorizedApps } from '../../state/api'
import { type AddedPattern, CategorizeDialog } from './CategorizeDialog'
import { useOnRecategorized } from './recategorization'
import {
  filterUncategorizedApps,
  formatDuration,
  hideCategorized,
  periodWindow,
  UNCATEGORIZED_PERIODS,
} from './uncategorizedModel'

const SHOWN_AT_FIRST = 10

const plural = (n: number, one: string, many: string): string => `${n} ${n === 1 ? one : many}`

function AppRow({
  app,
  actionLabel,
  onCategorize,
}: {
  app: UncategorizedApp
  actionLabel: string
  onCategorize: (title?: string) => void
}) {
  const [expanded, setExpanded] = useState(false)
  const moreTitles = app.title_count - app.titles.length

  return (
    <div class="uncategorized-app">
      <div class="app-row">
        <div class="app-name-col">
          <span class="app-name" title={app.activity}>
            {app.activity}
          </span>
          {app.title_count > 0 && (
            <button
              type="button"
              class="uncategorized-titles-toggle"
              aria-expanded={expanded}
              onClick={() => setExpanded(!expanded)}
            >
              {plural(app.title_count, 'title', 'titles')}
            </button>
          )}
        </div>
        <div class="app-row-right">
          <span class="app-stats">{formatDuration(app.total_duration_sec)}</span>
          <button type="button" class="app-action-btn add" onClick={() => onCategorize()}>
            {actionLabel}
          </button>
        </div>
      </div>
      {expanded && (
        <div class="uncategorized-titles">
          {app.titles.map((t) => (
            <div key={t.title} class="app-row uncategorized-title-row">
              <div class="app-name-col">
                <span class="app-title" title={t.title}>
                  {t.title}
                </span>
              </div>
              <div class="app-row-right">
                <span class="app-stats">{formatDuration(t.total_duration_sec)}</span>
                <button type="button" class="app-action-btn add" onClick={() => onCategorize(t.title)}>
                  {actionLabel}
                </button>
              </div>
            </div>
          ))}
          {moreTitles > 0 && <p class="uncategorized-more uncategorized-title-more">and {moreTitles} more</p>}
        </div>
      )}
    </div>
  )
}

const PERIOD_ALL = 'all'

function PeriodSelect({ days, onChange }: { days: number | null; onChange: (days: number | null) => void }) {
  return (
    <select
      class="uncategorized-period"
      aria-label="Period"
      value={days === null ? PERIOD_ALL : String(days)}
      onChange={(e) => {
        const value = (e.target as HTMLSelectElement).value
        onChange(value === PERIOD_ALL ? null : Number(value))
      }}
    >
      {UNCATEGORIZED_PERIODS.map((p) => (
        <option key={p.label} value={p.days === null ? PERIOD_ALL : String(p.days)}>
          {p.label}
        </option>
      ))}
    </select>
  )
}

function EmptyMessage({ withSourceHint }: { withSourceHint: boolean }) {
  return (
    <p class="sc-empty">
      No uncategorized screen time in this period.
      {withSourceHint && (
        <>
          {' '}
          Screen time comes from a source like ActivityWatch or RescueTime, set up under{' '}
          <a href="/data-sources">Data sources</a>.
        </>
      )}
    </p>
  )
}

function AppList({
  data,
  actionLabel,
  onCategorize,
}: {
  data: UncategorizedAppsData
  actionLabel: string
  onCategorize: (app: { activity: string; title?: string }) => void
}) {
  const [search, setSearch] = useState('')
  const [showAll, setShowAll] = useState(false)
  const filtered = filterUncategorizedApps(data.items, search)
  const shown = search || showAll ? filtered : filtered.slice(0, SHOWN_AT_FIRST)

  return (
    <>
      <p class="uncategorized-summary">
        {formatDuration(data.total_duration_sec)} in {plural(data.distinct_apps, 'app', 'apps')} has no
        category.
      </p>
      {data.items.length > SHOWN_AT_FIRST && (
        <div class="uncategorized-search">
          <input
            type="search"
            value={search}
            onInput={(e) => setSearch((e.target as HTMLInputElement).value)}
            placeholder="Search apps and titles..."
            aria-label="Search uncategorized apps"
            class="auto-save-input"
          />
          {search && (
            <span class="uncategorized-filter-count">
              {filtered.length} match{filtered.length !== 1 ? 'es' : ''}
            </span>
          )}
        </div>
      )}
      {shown.length > 0 && (
        <div class="app-list">
          {shown.map((app) => (
            <AppRow
              key={app.activity}
              app={app}
              actionLabel={actionLabel}
              onCategorize={(title) => onCategorize({ activity: app.activity, title })}
            />
          ))}
        </div>
      )}
      {filtered.length > shown.length && (
        <button type="button" class="app-action-btn uncategorized-show-all" onClick={() => setShowAll(true)}>
          Show all {filtered.length}
        </button>
      )}
    </>
  )
}

export function UncategorizedApps({ category }: { category?: ScreentimeCategory }) {
  const [days, setDays] = useState<number | null>(30)
  const [target, setTarget] = useState<{ activity: string; title?: string } | null>(null)
  const [lastCategoryId, setLastCategoryId] = useState<string | undefined>(undefined)
  const [added, setAdded] = useState<AddedPattern[]>([])
  useOnRecategorized(() => setAdded([]))

  const { data: categories = [] } = useQuery({
    queryFn: fetchScreentimeCategories,
    queryKey: ['screentime-categories'],
    staleTime: 5 * 60 * 1000,
  })

  const query = useQuery({
    placeholderData: keepPreviousData,
    queryFn: () => fetchUncategorizedApps({ ...periodWindow(days, new Date()), limit: 500, titles: 20 }),
    queryKey: ['uncategorized-apps', days],
  })

  const Heading = category ? 'h3' : 'h2'
  const data = query.data && { ...query.data, items: hideCategorized(query.data.items, added) }

  return (
    <div class="category-section uncategorized-section">
      <div class="uncategorized-header">
        <Heading>Uncategorized apps</Heading>
        <PeriodSelect days={days} onChange={setDays} />
      </div>

      {query.isLoading && <p class="loading">Loading…</p>}
      {query.isError && !data && <p class="sc-empty">Could not load the uncategorized apps.</p>}
      {data && data.items.length === 0 && <EmptyMessage withSourceHint={!category} />}
      {data && data.items.length > 0 && (
        <AppList data={data} actionLabel={category ? 'Add here' : 'Categorize'} onCategorize={setTarget} />
      )}

      {target && (
        <CategorizeDialog
          app={target}
          categories={categories}
          category={category}
          initialCategoryId={lastCategoryId}
          onCancel={() => setTarget(null)}
          onDone={(id, pattern) => {
            setLastCategoryId(id)
            setAdded((patterns) => [...patterns, pattern])
            setTarget(null)
          }}
        />
      )}
    </div>
  )
}
