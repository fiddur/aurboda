import type { ComponentChildren, ComponentProps } from 'preact'

import type { ImpactExtra, ImpactMetric } from '../../components/charts/impactMetrics'
import type { ActivityImpactData, BaselineData } from '../../state/api'
import type { SelectedItem } from './urlState'

import { ImpactFigure } from '../../components/charts/ImpactFigure'
import { BreakdownTable } from './BreakdownTable'
import { ImpactBreakdown } from './ImpactBreakdown'
import { ImpactSlicer } from './ImpactSlicer'
import { comparisonAsGroup, mealsWithLabel } from './mealSource'
import { describeMetrics } from './metrics'
import { describeImpactMeta, withImpactPeriod } from './occurrences'
import { breakdownMetricOptions } from './slicing'

function ImpactSubject({ item, name }: { item: SelectedItem; name: string }) {
  if (item.type === 'activity_type') {
    return <a href={`/activity-type/${encodeURIComponent(item.name)}`}>{name}</a>
  }
  return <>{item.type === 'meal_sensitivity' ? `meals with ${name}` : name}</>
}

const describeSessions = (data: ActivityImpactData, impactDays: number | null, filtered: boolean): string => {
  const meta = withImpactPeriod(
    describeImpactMeta(
      data.occurrences,
      data.activity_type === 'meal_sensitivity' ? undefined : data.avg_duration_min,
    ),
    impactDays,
  )
  return filtered && data.total_occurrences !== undefined
    ? `${meta} · filtered from ${data.total_occurrences}`
    : meta
}

/** The selected row's impact: what it is of, then the analysis, or that it is on its way or did not come. */
export function ImpactDetail({
  item,
  name,
  data,
  failed,
  onRetry,
  baseline,
  metrics,
  extras,
  slicer,
  breakdownMetric,
  onBreakdownMetricChange,
  longWindow,
  inSheet,
  children,
}: {
  item: SelectedItem
  /** What the item is called; a meal flag's `item.name` is its id. */
  name: string
  data: ActivityImpactData | undefined
  failed: boolean
  onRetry: () => void
  baseline: BaselineData | null
  metrics: readonly ImpactMetric[]
  extras: readonly (ImpactExtra & { unit: string | null })[]
  slicer: Omit<ComponentProps<typeof ImpactSlicer>, 'dimensions' | 'occurrences' | 'totalOccurrences'>
  breakdownMetric: string
  onBreakdownMetricChange: (metric: string) => void
  longWindow: boolean
  /** The page's own note on a long window is out of sight behind the sheet. */
  inSheet: boolean
  /** Controls to show above the slicing ones. */
  children?: ComponentChildren
}) {
  const comparisonGroup = data ? comparisonAsGroup(data) : null
  return (
    <>
      <h2>
        Impact of <ImpactSubject item={item} name={name} /> on{' '}
        {describeMetrics(
          metrics,
          'short',
          extras.map((e) => e.label),
        )}
        {data && (
          <span class="impact-meta">
            {describeSessions(data, slicer.impactDays, slicer.filters.length > 0)}
          </span>
        )}
      </h2>
      {!data && failed && (
        <div class="impact-error">
          <p role="alert">The impact could not be loaded.</p>
          <button type="button" class="btn-secondary" onClick={onRetry}>
            Try again
          </button>
        </div>
      )}
      {!data && !failed && (
        <p class="loading" role="status">
          Loading…
        </p>
      )}
      {data && (
        <>
          {longWindow && (
            <p class="window-note">
              {inSheet
                ? 'Part of the change is your daily rhythm: a few hours after an evening session is mostly sleep. Use Filter sessions → Sleep in the window to leave such sessions out, or tick Compare with days without it.'
                : 'Part of the change is your daily rhythm. Use Filter sessions → Sleep in the window to leave out sessions with sleep in the window, or tick Compare with days without it.'}
            </p>
          )}
          {children}
          <ImpactSlicer
            {...slicer}
            dimensions={data.dimensions}
            occurrences={data.occurrences}
            totalOccurrences={data.total_occurrences ?? data.occurrences}
          />
          <ImpactFigure data={data} baseline={baseline} metrics={metrics} extras={extras} />
          {comparisonGroup && (
            <div class="impact-breakdown">
              <div class="breakdown-heading">
                <h3>Compared with meals without {data.activity}</h3>
              </div>
              <BreakdownTable
                overall={data}
                groups={[comparisonGroup]}
                metrics={breakdownMetricOptions(metrics, extras)}
                overallLabel={mealsWithLabel(data.activity)}
                durations={false}
                differences={false}
              />
              <p class="breakdown-note">
                Only days marked as a complete meal log count for the comparison: on another day, a meal
                without {data.activity} does not show it was left out. Hover a change for its n and p.
              </p>
            </div>
          )}
          <ImpactBreakdown
            data={data}
            metrics={metrics}
            extras={extras}
            fieldGroups={slicer.fieldGroups}
            breakdownMetric={breakdownMetric}
            onBreakdownMetricChange={onBreakdownMetricChange}
          />
        </>
      )}
    </>
  )
}
