import type { MetricCatalogEntry, MetricListEntry } from '@aurboda/api-spec'

import { titleCaseMetric } from '@aurboda/api-spec'
import { useQuery } from '@tanstack/react-query'
import { useLocation } from 'preact-iso'
import { useMemo, useState } from 'preact/hooks'

import { TypeGroup } from '../../components/TypeGroup'
import { apiErrorMessage } from '../../state/api'
import { auth } from '../../state/auth'
import { measurementDay, measurementHref, measurementText } from '../../utils/measurement'
import { metricCatalogQuery, metricListQuery } from '../../utils/metricQueries'
import { AddMetricForm } from './AddMetricForm'
import { CatalogMetricRow } from './CatalogMetricRow'
import { catalogMetricGroups, type MetricGroup, metricSections, shownDescription } from './metricTypesView'
import '../../components/page-layout.css'
import './style.scss'

const NO_DEFINITION_NOTE =
  'These have measurements but no definition, as after the definition was deleted. Open one to define it again.'

function LatestValue({ metric, titles }: { metric: MetricListEntry; titles: ReadonlyMap<string, string> }) {
  if (metric.derived_from) {
    return (
      <span class="mt-latest-note">
        From {titles.get(metric.derived_from) ?? titleCaseMetric(metric.derived_from)}
      </span>
    )
  }
  if (!metric.latest) {
    return metric.origin === 'built_in' ? null : <span class="mt-latest-note">No values yet</span>
  }
  return (
    <span class="mt-latest">
      <a href={measurementHref(metric.latest.id)}>{measurementText(metric.latest.value, metric.unit)}</a>
      <span class="mt-latest-note">{measurementDay(new Date(metric.latest.time))}</span>
    </span>
  )
}

function MetricRow({ metric, titles }: { metric: MetricListEntry; titles: ReadonlyMap<string, string> }) {
  const description = shownDescription(metric)
  return (
    <div class="at-row">
      <div class="at-info mt-info">
        <a href={`/metric/${encodeURIComponent(metric.name)}`} class="at-display-name">
          {metric.display_name}
        </a>
        <span class="at-name-muted">{metric.name}</span>
        {metric.calculated && <span class="mt-mark">Calculated</span>}
        {description && <span class="mt-description">{description}</span>}
      </div>
      <LatestValue metric={metric} titles={titles} />
    </div>
  )
}

function MetricGroups({
  groups,
  titles,
  searching,
  startCollapsed,
}: {
  groups: MetricGroup<MetricListEntry>[]
  titles: ReadonlyMap<string, string>
  searching: boolean
  startCollapsed?: boolean
}) {
  return (
    <div class="at-container">
      {groups.map((group) => (
        <TypeGroup
          key={group.key}
          name={group.name}
          count={group.items.length}
          startCollapsed={startCollapsed}
          forceOpen={searching}
          note={group.key === 'no_definition' ? NO_DEFINITION_NOTE : undefined}
        >
          {group.items.map((metric) => (
            <MetricRow key={metric.name} metric={metric} titles={titles} />
          ))}
        </TypeGroup>
      ))}
    </div>
  )
}

function WithoutDataSection({
  groups,
  titles,
  searching,
}: {
  groups: MetricGroup<MetricListEntry>[]
  titles: ReadonlyMap<string, string>
  searching: boolean
}) {
  if (groups.length === 0) return null
  return (
    <section class="at-catalog">
      <h2 class="at-catalog-heading">Built-in, no data yet</h2>
      <MetricGroups groups={groups} titles={titles} searching={searching} startCollapsed />
    </section>
  )
}

function CatalogSection({
  groups,
  searching,
}: {
  groups: MetricGroup<MetricCatalogEntry>[]
  searching: boolean
}) {
  if (groups.length === 0) return null
  return (
    <section class="at-catalog">
      <h2 class="at-catalog-heading">Metric catalogue</h2>
      <p class="at-catalog-intro">
        Metrics Aurboda knows, with their units ready. One is added to your metrics the first time you use it,
        or here.
      </p>
      <div class="at-container">
        {groups.map((group) => (
          <TypeGroup
            key={group.key}
            name={group.name}
            count={group.items.length}
            startCollapsed
            forceOpen={searching}
          >
            {group.items.map((entry) => (
              <CatalogMetricRow key={entry.name} entry={entry} buttonLabel="Add" />
            ))}
          </TypeGroup>
        ))}
      </div>
    </section>
  )
}

function MetricLists({ search }: { search: string }) {
  const { data: list, error, isPending } = useQuery(metricListQuery)
  const { data: catalog } = useQuery(metricCatalogQuery)

  const sections = useMemo(() => (list ? metricSections(list, search) : undefined), [list, search])
  const catalogGroups = useMemo(
    () => (catalog ? catalogMetricGroups(catalog, search) : []),
    [catalog, search],
  )
  const titles = useMemo(() => new Map((list?.metrics ?? []).map((m) => [m.name, m.display_name])), [list])

  if (isPending) return <p class="loading">Loading metrics...</p>
  if (!sections) {
    return (
      <p class="at-add-error" role="alert">
        {apiErrorMessage(error, 'Failed to load the metrics')}
      </p>
    )
  }

  const searching = search.trim() !== ''
  const { withoutData, yours } = sections
  if (searching && yours.length + withoutData.length + catalogGroups.length === 0) {
    return <p class="at-empty">No matching metrics.</p>
  }
  return (
    <>
      {!searching && yours.length === 0 && (
        <p class="at-empty">No measurements yet, and no metrics of your own.</p>
      )}
      <MetricGroups groups={yours} titles={titles} searching={searching} />
      <WithoutDataSection groups={withoutData} titles={titles} searching={searching} />
      <CatalogSection groups={catalogGroups} searching={searching} />
    </>
  )
}

function RedefineForm({ metric }: { metric: string }) {
  const { route } = useLocation()
  const { data: list } = useQuery(metricListQuery)
  if (!list) return null
  return (
    <AddMetricForm
      redefine={metric}
      onAdded={() => route(`/metric/${encodeURIComponent(metric)}`)}
      onCancel={() => route('/metric-types', true)}
    />
  )
}

export function MetricTypes() {
  const { query } = useLocation()
  const [search, setSearch] = useState('')
  const [showAdd, setShowAdd] = useState(false)

  if (!auth.value.token) {
    return (
      <div class="page page--full data-sources-page">
        <p>Please log in to see your metrics.</p>
      </div>
    )
  }

  return (
    <div class="page page--full data-sources-page">
      <div class="page-header">
        <h1>Metric Types</h1>
        <p class="page-subtitle">
          Every kind of number Aurboda keeps for you. Open one for its trend, its settings and every
          measurement.
        </p>
      </div>

      <div class="at-toolbar">
        <input
          type="search"
          placeholder="Search by name..."
          aria-label="Search metrics"
          value={search}
          onInput={(e) => setSearch(e.currentTarget.value)}
          class="at-search-input"
        />
        {!showAdd && !query.define && (
          <button type="button" class="at-add-btn" onClick={() => setShowAdd(true)}>
            + Add Metric
          </button>
        )}
      </div>

      {query.define && <RedefineForm key={query.define} metric={query.define} />}
      {showAdd && !query.define && (
        <AddMetricForm onAdded={() => setShowAdd(false)} onCancel={() => setShowAdd(false)} />
      )}

      <MetricLists search={search} />
    </div>
  )
}
