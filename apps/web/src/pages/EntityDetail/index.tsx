import { type ActivityFeatures, isExerciseActivityType } from '@aurboda/api-spec'
import { useMutation, useQuery, useQueryClient } from '@tanstack/react-query'
import { format } from 'date-fns'
import { Fragment } from 'preact'
import { useLocation, useRoute } from 'preact-iso'
import { useCallback, useEffect, useMemo, useState } from 'preact/hooks'

import type { Activity, ActivityTypeDefinition, SourceRecord } from '../../state/api'

import {
  computeSleepMinutesFromStages,
  SLEEP_METRIC_LABELS,
  SLEEP_METRIC_UNITS,
  SLEEP_METRICS,
  type SleepMetricKey,
  parseSleepStages,
} from '../../components/charts/sleep-utils'
import { dropBlankListRows } from '../../components/listFieldRows'
import { stillUploading } from '../../components/MarkdownEditor/image-upload'
import { invalidateRunningViews } from '../../components/RunningActivities/queries'
import { RunningBanner } from '../../components/RunningActivities/RunningBanner'
import { isRunningActivity, runningWindowEnd } from '../../components/RunningActivities/runningModel'
import {
  categoricalFields,
  categoricalItemFields,
  categoricalValues,
  fieldLabel,
  itemPath,
} from '../../components/sessions/sessionView'
import { timerRunner } from '../../components/TimerPlayer/runner'
import { activityTimer } from '../../components/TimerPlayer/timerLabels'
import { useNow } from '../../components/useNow'
import { WithLine } from '../../components/WithPicker'
import {
  fetchActivityById,
  fetchActivitySessions,
  fetchActivityTypeDefinitions,
  fetchBucketedMetrics,
  fetchUserSettings,
  selectItemIcons,
  fetchMediaPlay,
  fetchMetricTimeSeries,
  fetchProductivityById,
  fetchScreentimeCategories,
  apiErrorMessage,
  resyncActivityDetail,
  softDeleteActivity,
  stopActivity,
  updateActivity,
} from '../../state/api'
import { useHeldPage } from '../../state/page-hold'
import { HR_ZONE_COLORS } from '../../theme'
import { toDisplayName } from '../../utils/displayName'
import { resolveItemIcon } from '../../utils/emojiLookup'
import { activityItemIcon } from '../../utils/itemIcons'
import { renderMarkdown } from '../../utils/markdown'
import { usePageTitle } from '../../utils/pageTitle'
import { ActivityCheckIns } from '../CheckIns/ActivityCheckIns'
import { garminConnectionFlags } from '../DataSources/garminConnection'
import { JournalEntryRefs } from '../Journal/JournalEntryRefs'
import { ActivityChart } from './ActivityChart'
import { ActivityNeighborsNav } from './ActivityNeighborsNav'
import {
  type ActivityStatRow,
  buildFieldRows,
  buildListTables,
  buildMetricRows,
  buildTimeRows,
  garminConnectActivityUrl,
  isSleepType,
  sourceDataEntries,
  typicalAvgHr,
} from './activityStats'
import { type ActivityDraft, EditableActivityFields } from './EditableActivityFields'
import { aurbodaStrengthMemberId, editableSetsRowId } from './editSets'
import { EntityActions, type EntityType } from './EntityActions'
import { formatDateTimeLocal, formatTime } from './format-utils'
import { ItemHistorySection } from './ItemHistorySection'
import { ListFieldTable } from './ListFieldTable'
import { LocationInfo, LocationStatRow } from './LocationInfo'
import { MediaPlayDetail } from './MediaPlayDetail'
import { mediaPlayRange } from './mediaPlayFields'
import { forceMergedSpanForOverride, mergedEditAction } from './mergedEdit'
import { MergePanel } from './MergePanel'
import { MetricContent } from './MetricContent'
import { MusicPlaylist } from './MusicPlaylist'
import { NotesSection } from './NotesSection'
import { ProductivityDetail } from './ProductivityDetail'
import { resyncErrorText } from './resyncError'
import { isRunType, type RunCategoryChanges, runCategories } from './runCategories'
import { RunCategories, RunFeatures } from './RunCategoryChips'
import { SameValueSessions } from './SameValueSessions'
import { activityRouteAfterSave } from './saveNavigation'
import { SchemaDataFields } from './SchemaDataFields'
import { ActivityMapWithSegmentCreator } from './SegmentCreator'
import { SegmentEfforts } from './SegmentEfforts'
import { ShareActivityButton } from './ShareActivityButton'
import { WeatherStatRow } from './WeatherInfo'
import { WorkoutEffortStatRows } from './WorkoutEffortRows'
import './style.css'

const SourceRecordsSection = ({ records }: { records: SourceRecord[] }) => (
  <div class="source-records">
    <h3>Sources ({records.length})</h3>
    {records.map((record) => (
      <a key={record.id} href={`/detail/activity/${record.id}`} class="source-record">
        <span class="source-record-source">
          {record.title ?? record.activity_type ?? record.data_origin ?? record.source}
        </span>
        <span class="source-record-time">
          {formatTime(new Date(record.start_time))}
          {record.end_time ? ` – ${formatTime(new Date(record.end_time))}` : ''}
        </span>
        {record.title && record.data_origin && <span class="source-record-title">{record.data_origin}</span>}
      </a>
    ))}
  </div>
)

/**
 * Join all user-typed comments (no `source`) attached to the activity into a
 * single string. Source-tagged comments (e.g. health_connect, oura) live in
 * the NotesSection below — they're not user-editable from the inline notes
 * field, so we exclude them here to keep edit semantics 1:1 with the previous
 * `activity.notes` column.
 */
const getUserNotesContent = (activity: Activity): string => {
  if (!activity.comments) return ''
  return activity.comments
    .filter((c) => !c.source)
    .map((c) => c.content)
    .join('\n')
}

const formatExerciseTypeName = (name: string): string => name.replaceAll('_', ' ')

/**
 * Return the activity's specific exercise type (e.g. 'yoga') for exercise activities,
 * or undefined for non-exercise activities and the generic 'exercise' bucket.
 */
export const resolveExerciseType = (activity: Activity): string | undefined => {
  const type = activity.activity_type
  if (!type || type === 'exercise') return undefined
  return isExerciseActivityType(type) ? type : undefined
}

const hrZoneLabels = ['Rest', 'Zone 1', 'Zone 2', 'Zone 3', 'Zone 4', 'Zone 5']

const HrZoneBar = ({ zones }: { zones: Record<number, number> }) => {
  const total = Object.values(zones).reduce((s, v) => s + v, 0)
  if (total <= 0) return null

  return (
    <div class="hr-zones-detail">
      <h3>HR Zones</h3>
      <div class="hr-zone-visual-bar">
        {[0, 1, 2, 3, 4, 5].map((z) => {
          const secs = zones[z] ?? 0
          const pct = (secs / total) * 100
          if (pct <= 0) return null
          return (
            <span
              key={z}
              class="hr-zone-segment"
              style={{ background: HR_ZONE_COLORS[z], width: `${pct}%` }}
              title={`${hrZoneLabels[z]}: ${Math.round(secs / 60)}m`}
            />
          )
        })}
      </div>
      <div class="hr-zone-legend">
        {[0, 1, 2, 3, 4, 5].map((z) => {
          const secs = zones[z] ?? 0
          if (secs <= 0) return null
          return (
            <span key={z} class="hr-zone-entry">
              <span class="hr-zone-dot" style={{ background: HR_ZONE_COLORS[z] }} />
              {hrZoneLabels[z]}: {Math.round(secs / 60)}m
            </span>
          )
        })}
      </div>
    </div>
  )
}

const extractSleepMetrics = (
  buckets: Array<{ metrics: Record<string, { avg: number }> }>,
): Partial<Record<SleepMetricKey, number>> => {
  const result: Partial<Record<SleepMetricKey, number>> = {}
  for (const bucket of buckets) {
    for (const [metric, stats] of Object.entries(bucket.metrics)) {
      if (SLEEP_METRICS.includes(metric as SleepMetricKey)) {
        result[metric as SleepMetricKey] = stats.avg
      }
    }
  }
  return result
}

const SleepMetricsCards = ({ metrics }: { metrics: Partial<Record<SleepMetricKey, number>> }) => (
  <div class="detail-section">
    <h3>Sleep Metrics</h3>
    <div class="metric-cards">
      {SLEEP_METRICS.map((key) => {
        const value = metrics[key]
        if (value === undefined) return null
        return (
          <div class="metric-card" key={key}>
            <div class="metric-card-label">{SLEEP_METRIC_LABELS[key]}</div>
            <div class="metric-card-value">
              {Math.round(value)}
              {SLEEP_METRIC_UNITS[key] && <span class="metric-card-unit">{SLEEP_METRIC_UNITS[key]}</span>}
            </div>
          </div>
        )
      })}
    </div>
  </div>
)

const StatRow = ({ row, onFill }: { row: ActivityStatRow; onFill?: (field: string) => void }) => {
  const { missingField } = row
  return (
    <tr class={missingField ? 'activity-stat-missing' : undefined}>
      <th scope="row">{row.label}</th>
      <td title={row.title}>
        {missingField && onFill ? (
          <button type="button" class="link-button" onClick={() => onFill(missingField)}>
            Set…
          </button>
        ) : row.href ? (
          <a href={row.href}>{row.value}</a>
        ) : (
          row.value
        )}
      </td>
    </tr>
  )
}

const ActivityStatsTable = ({
  fieldRows,
  timeRows,
  metricRows,
  location,
  weather,
  effortStarts,
  people,
  onFill,
}: {
  fieldRows: ActivityStatRow[]
  timeRows: ActivityStatRow[]
  metricRows: ActivityStatRow[]
  location?: { start: Date; end: Date }
  weather?: { start: Date; end: Date }
  effortStarts?: Date[]
  people?: { id: string; name: string }[]
  onFill?: (field: string) => void
}) => (
  <table class="activity-stats-table">
    <tbody>
      {people && people.length > 0 && (
        <tr>
          <th scope="row">With</th>
          <td>
            <WithLine people={people} />
          </td>
        </tr>
      )}
      {(onFill ? fieldRows : fieldRows.filter((row) => !row.missingField)).map((row, i) => (
        <StatRow key={`field-${i}`} row={row} onFill={onFill} />
      ))}
      {timeRows.map((row) => (
        <StatRow key={`time-${row.label}`} row={row} />
      ))}
      {location && <LocationStatRow start={location.start} end={location.end} />}
      {weather && <WeatherStatRow start={weather.start} end={weather.end} />}
      {effortStarts && <WorkoutEffortStatRows starts={effortStarts} />}
      {metricRows.map((row) => (
        <StatRow key={`metric-${row.label}`} row={row} />
      ))}
    </tbody>
  </table>
)

const SourceDataDetails = ({ entries }: { entries: { key: string; label: string; value: string }[] }) =>
  entries.length === 0 ? null : (
    <details class="source-data">
      <summary>Source data</summary>
      <table class="activity-stats-table">
        <tbody>
          {entries.map((e) => (
            <tr key={e.key}>
              <th scope="row">{e.label}</th>
              <td>{e.value.includes('\n') ? <pre>{e.value}</pre> : e.value}</td>
            </tr>
          ))}
        </tbody>
      </table>
    </details>
  )

/** Data-driven activity detail: shows features based on what data exists, not display_category. */
// eslint-disable-next-line complexity -- unified component replaces 3 separate ones
const ActivityDetailContent = ({
  activity,
  activityId,
  isEditing,
  draft,
  onDraftChange,
  itemIcons,
  typeDefinitions,
  referencedRules,
  onRevertOverride,
  isReverting,
  onChartMetricsChange,
  onFillField,
  focusField,
  features,
  onRunCategoriesChange,
  isSavingRunCategories,
  runCategoriesError,
}: {
  activity: Activity
  /** The id the page is viewed by: `merged:` prefixed for a merged view. */
  activityId: string
  isEditing: boolean
  draft: ActivityDraft
  onDraftChange: (d: ActivityDraft) => void
  itemIcons: Record<string, string>
  typeDefinitions?: ActivityTypeDefinition[]
  referencedRules?: Record<string, string>
  onRevertOverride?: () => void
  isReverting?: boolean
  onChartMetricsChange?: (metrics: string[]) => void
  onFillField?: (field: string) => void
  focusField?: string
  features?: ActivityFeatures
  onRunCategoriesChange?: (changes: RunCategoryChanges) => void
  isSavingRunCategories?: boolean
  runCategoriesError?: string
}) => {
  const displayStart = activity.merged_start_time ?? activity.start_time
  const running = !activity.deleted_at && isRunningActivity(activity)
  const now = useNow(60_000, running)
  // Memoised like `stages` below: a fresh Date on every hover re-render would redraw the chart.
  const runningEnd = useMemo(
    () => (running ? runningWindowEnd(displayStart, now) : undefined),
    [running, displayStart, now],
  )
  const realEnd = activity.merged_end_time ?? activity.end_time ?? runningEnd
  const displayEnd = realEnd ?? new Date(activity.start_time.getTime() + 60 * 60000)
  const musicStart = displayStart
  const musicEnd = displayEnd
  const hasSourceRecords = activity.source_records && activity.source_records.length > 1

  const exerciseType = resolveExerciseType(activity)
  const currentActivityType = isEditing ? draft.activity_type : activity.activity_type
  const typeDef = typeDefinitions?.find((d) => d.name === currentActivityType)
  const typeDisplayName = exerciseType
    ? formatExerciseTypeName(exerciseType)
    : (typeDef?.display_name ?? toDisplayName(activity.activity_type))

  const exerciseDisplayName = exerciseType ? formatExerciseTypeName(exerciseType) : undefined
  const title = activity.title || exerciseDisplayName || typeDisplayName
  usePageTitle(title)
  const exerciseIconKey = exerciseDisplayName ? `exercise:${exerciseDisplayName}` : undefined
  // For migrated exercise types (e.g., activity_type='yoga'), also try "exercise:Yoga"
  const formattedType = activity.activity_type
    .replaceAll('_', ' ')
    .replaceAll(/\b\w/g, (c) => c.toUpperCase())
  const icon =
    (exerciseIconKey && resolveItemIcon(exerciseIconKey, itemIcons)) ??
    resolveItemIcon(`exercise:${formattedType}`, itemIcons) ??
    typeDef?.icon ??
    activityItemIcon(itemIcons, activity.activity_type, typeDisplayName)

  // Data-driven: what exists on this activity? `stages` is memoised because it
  // is a dep of the chart's render effect, and `onHoverTime` re-renders this
  // component on every mousemove — a fresh array would redraw the chart and
  // wipe its crosshair on sleep activities (#1014).
  const activityData = activity.data as Record<string, unknown> | undefined
  const stages = useMemo(() => parseSleepStages(activityData), [activityData])
  const hasSleepStages = stages.length > 0
  const hrZoneSecs = activity.hr_zone_secs as Record<number, number> | undefined
  const hasHrZones =
    !isSleepType(activity.activity_type) && hrZoneSecs && Object.values(hrZoneSecs).some((v) => v > 0)
  const sleepMinutes =
    activity.total_sleep ?? (hasSleepStages ? computeSleepMinutesFromStages(stages) : undefined)
  const hasEndTime = Boolean(realEnd)
  const hasExerciseType = Boolean(exerciseType)
  const [hoverTime, setHoverTime] = useState<Date | null>(null)

  const endDateStr = hasSleepStages ? format(displayEnd, 'yyyy-MM-dd') : ''
  const sleepMetricsQuery = useQuery({
    enabled: hasSleepStages,
    queryFn: () => {
      const dayStart = new Date(`${endDateStr}T00:00:00`)
      const dayEnd = new Date(`${endDateStr}T23:59:59`)
      return fetchBucketedMetrics(dayStart, dayEnd, [...SLEEP_METRICS], '1d')
    },
    queryKey: ['detail-sleep-metrics', endDateStr],
    staleTime: 5 * 60 * 1000,
  })
  const sleepMetrics = hasSleepStages ? extractSleepMetrics(sleepMetricsQuery.data?.buckets ?? []) : {}
  const hasSleepMetrics = Object.keys(sleepMetrics).length > 0

  const caloriesQuery = useQuery({
    enabled: hasExerciseType && hasEndTime,
    queryFn: () => fetchMetricTimeSeries('calories_active', displayStart, displayEnd),
    queryKey: ['detail-calories', displayStart.toISOString(), displayEnd.toISOString()],
    staleTime: 5 * 60 * 1000,
  })
  const totalCalories =
    hasExerciseType && caloriesQuery.data && caloriesQuery.data.length > 0
      ? Math.round(caloriesQuery.data.reduce((sum, [, val]) => sum + val, 0))
      : undefined

  const ownTypeDef = typeDefinitions?.find((d) => d.name === activity.activity_type)
  const [groupValue] = categoricalValues(categoricalFields(ownTypeDef?.data_schema), activityData)
  const groupField = groupValue?.field.name
  const typicalQuery = useQuery({
    enabled: Boolean(groupField) && activity.avg_hr !== undefined,
    queryFn: () => fetchActivitySessions(activity.activity_type, { group_by: groupField }),
    queryKey: ['activity-sessions', activity.activity_type, 'group', groupField],
    staleTime: 5 * 60 * 1000,
  })
  const typical = groupValue && typicalAvgHr(typicalQuery.data, groupValue.field.name, groupValue.value)

  const badgeHref = `/activity-type/${encodeURIComponent(exerciseType ?? activity.activity_type)}`

  const description = getUserNotesContent(activity)

  return (
    <>
      {hasSourceRecords && (
        <div class="merged-indicator">Merged from {activity.source_records!.length} sources</div>
      )}
      {activity.override_target_ids && activity.override_target_ids.length > 0 && (
        <div class="merged-indicator">
          User override active &mdash; edits to this activity stay even when the synced source re-syncs.
          {onRevertOverride && (
            <>
              {' '}
              <button type="button" class="link-button" onClick={onRevertOverride} disabled={isReverting}>
                Revert to source
              </button>
            </>
          )}
        </div>
      )}

      <div class="entity-info">
        <div class="entity-meta">
          <a href={badgeHref} class="entity-type-badge">
            {typeDisplayName}
          </a>
          {activity.source && <span class="entity-source">Source: {activity.source}</span>}
        </div>

        {activity.route && (
          <div class="entity-route">
            Route: <a href={`/routes/${activity.route.id}`}>{activity.route.name}</a> ·{' '}
            {activity.route.activity_count} {activity.route.activity_count === 1 ? 'run' : 'runs'}
          </div>
        )}

        {!isEditing && <SegmentEfforts efforts={activity.segment_efforts} />}

        {!isEditing &&
          (runCategories(activityData).length > 0 || isRunType(activity.activity_type, typeDefinitions)) && (
            <RunCategories
              data={activityData}
              onChange={(changes) => onRunCategoriesChange?.(changes)}
              readOnly={!onRunCategoriesChange || Boolean(activity.deleted_at)}
              busy={isSavingRunCategories}
              error={runCategoriesError}
            />
          )}

        <EditableActivityFields
          title={title}
          isEditing={isEditing}
          draft={draft}
          onDraftChange={onDraftChange}
          icon={icon}
          durationLabel={hasSleepStages ? 'In Bed' : undefined}
        />

        {!isEditing && description && (
          <div
            class="entity-description note-content"
            dangerouslySetInnerHTML={{ __html: renderMarkdown(description) }}
          />
        )}

        {isEditing && typeDef?.data_schema && (
          <SchemaDataFields
            activityType={currentActivityType}
            data={draft.data ?? {}}
            schema={typeDef.data_schema}
            onDataChange={(newData) => onDraftChange({ ...draft, data: newData })}
            focusField={focusField}
          />
        )}

        {!isEditing && (
          <>
            <ActivityStatsTable
              fieldRows={buildFieldRows(typeDef?.data_schema, activityData, referencedRules)}
              timeRows={buildTimeRows({
                displayEnd: realEnd,
                displayStart,
                durationLabel: hasSleepStages ? 'In Bed' : 'Duration',
                running,
              })}
              metricRows={buildMetricRows({
                activity,
                sleepMinutes,
                totalCalories,
                typicalAvgHr: typical && {
                  ...typical,
                  field_label: fieldLabel(groupValue.field),
                  value: groupValue.value,
                },
              })}
              location={hasEndTime ? { end: displayEnd, start: displayStart } : undefined}
              weather={
                isSleepType(activity.activity_type) || hasSleepStages
                  ? undefined
                  : { end: realEnd ?? displayStart, start: displayStart }
              }
              effortStarts={
                hasEndTime && !running && !isSleepType(activity.activity_type) && !hasSleepStages
                  ? [displayStart, activity.start_time]
                  : undefined
              }
              people={activity.people}
              onFill={activity.deleted_at ? undefined : onFillField}
            />
            {buildListTables(typeDef?.data_schema, activityData).map((table) => {
              const summaries = categoricalItemFields(typeDef?.data_schema).filter(
                ({ list }) => list.name === table.field.name,
              )
              return (
                <Fragment key={table.field.name}>
                  {summaries.map(({ list, item }) => (
                    <ItemHistorySection
                      key={itemPath(list, item)}
                      activityId={activityId}
                      activityType={activity.activity_type}
                      path={itemPath(list, item)}
                      item={item}
                    />
                  ))}
                  <ListFieldTable table={table} collapsed={summaries.length > 0} />
                </Fragment>
              )
            })}
            {hasHrZones && <HrZoneBar zones={hrZoneSecs!} />}
            <RunFeatures features={features} />
          </>
        )}
      </div>

      {hasSleepMetrics && <SleepMetricsCards metrics={sleepMetrics} />}

      {hasEndTime && (
        <div class="detail-grid-full">
          <ActivityChart
            start={displayStart}
            end={displayEnd}
            stages={hasSleepStages ? stages : undefined}
            defaultMetrics={['heart_rate', 'hrv_rmssd']}
            onHoverTime={setHoverTime}
            onEnabledMetricsChange={onChartMetricsChange}
          />
          <ActivityMapWithSegmentCreator
            activityId={activity.id}
            hasTrack={activity.has_track === true}
            start={displayStart}
            end={displayEnd}
            hoverTime={hoverTime}
            canCreate={!isEditing && !activity.deleted_at}
          />
        </div>
      )}

      {hasSourceRecords && <SourceRecordsSection records={activity.source_records!} />}

      <SourceDataDetails entries={sourceDataEntries(activityData, typeDef?.data_schema)} />

      <div class="detail-grid">
        <MusicPlaylist start={musicStart} end={musicEnd} />
      </div>
    </>
  )
}

const peopleChanged = (next: readonly string[] = [], orig: readonly string[] = []): boolean =>
  next.length !== orig.length || next.some((id) => !orig.includes(id))

const makeDraft = (activity: Activity): ActivityDraft => {
  const displayStart = activity.merged_start_time ?? activity.start_time
  const displayEnd = activity.merged_end_time ?? activity.end_time
  return {
    activity_type: activity.activity_type,
    data: (activity.data as Record<string, unknown>) ?? {},
    end_time: displayEnd ? formatDateTimeLocal(displayEnd) : '',
    notes: getUserNotesContent(activity),
    people: (activity.people ?? []).map((person) => person.id),
    start_time: formatDateTimeLocal(displayStart),
    title: activity.title ?? '',
  }
}

const ResyncDetailButton = ({
  activity,
  activityId,
  onSuccess,
  isEditing,
}: {
  activity: Activity
  activityId: string
  onSuccess: () => void
  isEditing: boolean
}) => {
  const mutation = useMutation({
    mutationFn: () => resyncActivityDetail(activityId),
    onSuccess,
  })
  const settingsQuery = useQuery({ queryFn: fetchUserSettings, queryKey: ['userSettings'] })
  const canPull = settingsQuery.data !== undefined && garminConnectionFlags(settingsQuery.data).canPull

  const rawGarminId = (activity.data as Record<string, unknown> | undefined)?.garmin_activity_id
  const garminId =
    typeof rawGarminId === 'number' || (typeof rawGarminId === 'string' && rawGarminId !== '')
      ? rawGarminId
      : undefined
  if (garminId === undefined || isEditing) return null

  return (
    <div class="entity-actions">
      {canPull && (
        <button
          type="button"
          class="btn-secondary"
          disabled={mutation.isPending}
          onClick={() => mutation.mutate()}
        >
          {mutation.isPending ? 'Re-syncing...' : 'Re-sync Garmin Detail'}
        </button>
      )}
      <a
        class="btn-secondary"
        href={garminConnectActivityUrl(garminId)}
        target="_blank"
        rel="noopener noreferrer"
      >
        Open in Garmin Connect
      </a>
      {mutation.isSuccess && <span class="sync-result done">Synced {mutation.data.points} data points</span>}
      {mutation.isError && <span class="sync-result error">{resyncErrorText(mutation.error)}</span>}
    </div>
  )
}

// eslint-disable-next-line complexity -- composite component with edit / save / merge / revert flows
const ActivityContent = ({ entityId }: { entityId: string }) => {
  const queryClient = useQueryClient()
  const { route, url } = useLocation()
  const isMerged = entityId.startsWith('merged:')
  const rawEntityId = isMerged ? entityId.slice('merged:'.length) : entityId

  const {
    data: activityResult,
    isLoading,
    isError,
    isFetching: isRefetchingActivity,
  } = useQuery({
    queryFn: () => fetchActivityById(entityId),
    queryKey: ['entity-detail', 'activity', entityId],
    staleTime: 60_000,
  })
  const activity = activityResult?.activity
  const referencedRules = activityResult?.referenced_rules

  const { data: itemIcons = {} } = useQuery({
    queryFn: fetchUserSettings,
    queryKey: ['userSettings'],
    select: selectItemIcons,
    staleTime: 30 * 60 * 1000,
  })

  const invalidate = useCallback(
    () =>
      Promise.all([
        queryClient.invalidateQueries({ queryKey: ['entity-detail', 'activity', entityId] }),
        // An edited name or time moves this activity between groups and neighbors
        queryClient.invalidateQueries({ queryKey: ['activity-sessions'] }),
        queryClient.invalidateQueries({ queryKey: ['activity-neighbors'] }),
        queryClient.invalidateQueries({ queryKey: ['activity-item-history'] }),
      ]),
    [queryClient, entityId],
  )

  // Invalidate timeline queries when leaving so parent views show fresh data
  useEffect(
    () => () =>
      void queryClient.invalidateQueries({
        predicate: (q) => {
          const key = String(q.queryKey[0])
          return key.startsWith('timeline-') || key === 'recent-activities'
        },
      }),
    [queryClient],
  )

  const { data: typeDefinitions } = useQuery({
    queryFn: fetchActivityTypeDefinitions,
    queryKey: ['activityTypeDefinitions'],
    staleTime: 30 * 60 * 1000,
  })

  const [isEditing, setIsEditing] = useState(false)
  const [focusField, setFocusField] = useState<string | undefined>(undefined)
  const [isMerging, setIsMerging] = useState(false)
  useHeldPage(isEditing || isMerging)
  // Metrics currently shown on the chart, mirrored into the share dialog defaults.
  const [chartMetrics, setChartMetrics] = useState<string[]>([])
  const emptyDraft: ActivityDraft = {
    activity_type: '',
    data: {},
    end_time: '',
    notes: '',
    start_time: '',
    title: '',
  }
  const [draft, setDraft] = useState<ActivityDraft>(emptyDraft)

  const isMergedActivity = Boolean(activity?.source_records && activity.source_records.length > 1)
  const aurbodaSource = activity?.source_records?.find((r) => r.source === 'aurboda')
  const setsMemberId = activity ? aurbodaStrengthMemberId(activity, isMerged || isMergedActivity) : undefined
  const { data: setsMember } = useQuery({
    enabled: setsMemberId !== undefined,
    queryFn: () => fetchActivityById(setsMemberId ?? ''),
    queryKey: ['entity-detail', 'activity', setsMemberId],
    select: (result) => result.activity,
    staleTime: 60_000,
  })

  const startEditing = useCallback(() => {
    if (!activity) return
    // Merged-view edit: if one of the merged sources is already an aurboda
    // override / native row, route there so the user edits that directly.
    // Otherwise fall through to in-place edit; the save handler forces the
    // merged span on the new override so it visually represents the group.
    const action = isMergedActivity ? mergedEditAction(activity.source_records) : null
    if (action?.kind === 'navigate') {
      route(action.url)
      return
    }
    setDraft(makeDraft(activity))
    setIsEditing(true)
  }, [activity, isMergedActivity, route])

  const fillField = (field: string) => {
    setFocusField(field)
    startEditing()
  }

  const revertOverrideMutation = useMutation({
    mutationFn: () => {
      if (!activity?.id) return Promise.resolve()
      // Activity ids in merged-detail responses carry a `merged:` prefix; strip
      // it so the DELETE endpoint receives a plain UUID.
      const id = activity.id.startsWith('merged:') ? activity.id.slice('merged:'.length) : activity.id
      return softDeleteActivity(id)
    },
    onSuccess: () => invalidate(),
  })

  const timerMutation = useMutation<unknown, Error, 'discard' | 'stop'>({
    mutationFn: (kind) => (kind === 'stop' ? stopActivity(rawEntityId) : softDeleteActivity(rawEntityId)),
    onMutate: () => timerRunner.release(rawEntityId),
    onSuccess: () => Promise.all([invalidate(), invalidateRunningViews(queryClient)]),
  })

  const saveMutation = useMutation<{ id: string | undefined } | null, Error, ActivityDraft | void>({
    // eslint-disable-next-line complexity -- linear field-by-field diff against orig draft
    mutationFn: async (edited) => {
      if (!activity) return null
      const next = edited ?? draft
      const body: {
        activity_type?: string
        start_time?: string
        end_time?: string | null
        title?: string
        notes?: string
        data?: Record<string, unknown>
        override_target_ids?: string[]
        people?: string[]
      } = {}
      const orig = makeDraft(activity)
      if (next.activity_type !== orig.activity_type) body.activity_type = next.activity_type
      if (next.title !== orig.title) body.title = next.title
      if (next.start_time !== orig.start_time) {
        body.start_time = new Date(next.start_time).toISOString()
      }
      if (next.end_time !== orig.end_time) {
        body.end_time = next.end_time ? new Date(next.end_time).toISOString() : null
      }
      if (next.notes !== orig.notes) body.notes = next.notes
      if (peopleChanged(next.people, orig.people)) body.people = next.people ?? []
      if (next.data && JSON.stringify(next.data) !== JSON.stringify(orig.data)) {
        body.data = dropBlankListRows(
          typeDefinitions?.find((d) => d.name === next.activity_type)?.data_schema,
          next.data,
        )
      }

      // Merged-view edit creating a brand-new override: force the merged
      // span as start_time/end_time so the override visually represents the
      // whole group, not just the targeted source's individual times. Also
      // guarantees `body` is non-empty, so the PATCH always reaches the
      // backend (which then creates the override row).
      const forced = forceMergedSpanForOverride(
        isMergedActivity,
        Boolean(aurbodaSource),
        activity.merged_start_time ?? activity.start_time,
        activity.merged_end_time ?? activity.end_time,
      )
      // Asymmetric on purpose: the `=== undefined` guards ensure an explicit
      // user edit on either side wins, but the merged-group span still fills
      // the *other* side. So shrinking only end_time still force-writes the
      // group-wide start_time. Don't simplify by removing the guards — that
      // would clobber explicit edits with the merged span.
      if (forced?.start_time && body.start_time === undefined) body.start_time = forced.start_time
      if (forced?.end_time && body.end_time === undefined) body.end_time = forced.end_time

      // Merged-view edit creating a fresh override: claim ALL the merged
      // sources as targets so the override hides the whole group, not just
      // the row whose id we PATCHed. Aurboda sources are excluded — those
      // can't be a target (only synced rows can).
      if (isMergedActivity && !aurbodaSource && activity.source_records) {
        const targets = activity.source_records.filter((r) => r.source !== 'aurboda').map((r) => r.id)
        if (targets.length > 0) body.override_target_ids = targets
      }

      if (Object.keys(body).length === 0) return null
      return updateActivity(rawEntityId, body)
    },
    onSuccess: (result) => {
      setIsEditing(false)
      invalidate()
      const target = activityRouteAfterSave(result?.id, rawEntityId)
      // `replace=true` so back-button doesn't return to the source-id detail
      // (which would now show the unedited source — exactly the confusing
      // state this fix avoids).
      if (target) route(target, true)
    },
  })

  const runCategoriesMutation = useMutation<unknown, Error, RunCategoryChanges>({
    mutationFn: async (changes) => {
      if (!activity) return null
      if (isMergedActivity && aurbodaSource) {
        await updateActivity(aurbodaSource.id, { data: { ...changes } })
        await invalidate()
        return null
      }
      // A synced activity gets an override like any other edit; the page moves to it on success.
      const current = makeDraft(activity)
      const result = await saveMutation.mutateAsync({ ...current, data: { ...current.data, ...changes } })
      await invalidate()
      return result
    },
  })

  if (isLoading) return <p class="loading">Loading...</p>
  if (isError || !activity) return <p class="error">Failed to load activity</p>

  const allEntityIds = activity.source_records ? activity.source_records.map((r) => r.id) : undefined
  const typeDef = typeDefinitions?.find((d) => d.name === activity.activity_type)
  const groupValues = categoricalValues(
    categoricalFields(typeDef?.data_schema),
    activity.data as Record<string, unknown> | undefined,
  )
  const showSiblings = !isEditing && !activity.deleted_at
  const isStrength = activity.activity_type === 'strength_training' && !activity.deleted_at
  const strengthInProgress = isStrength && activity.data?.in_progress === true
  const timerRunning = !isStrength && !activity.deleted_at && isRunningActivity(activity)
  const editSetsId = editableSetsRowId(activity, isMerged || isMergedActivity, setsMember)
  const editSetsBack = isMerged || isMergedActivity ? `?back=${encodeURIComponent(url)}` : ''

  return (
    <>
      {showSiblings && (
        <ActivityNeighborsNav
          activityId={entityId}
          start={activity.merged_start_time ?? activity.start_time}
          end={activity.merged_end_time ?? activity.end_time}
          typeLabel={typeDef?.display_name ?? toDisplayName(activity.activity_type)}
          values={groupValues}
        />
      )}
      {strengthInProgress && (
        <div class="strength-in-progress-banner">
          <span>This session is in progress</span>
          <a class="btn-primary" href={`/strength/session/${encodeURIComponent(rawEntityId)}`}>
            Continue
          </a>
        </div>
      )}
      {timerRunning && (
        <RunningBanner
          start={activity.start_time}
          timer={activityTimer(activity, typeDefinitions ?? [])}
          pending={timerMutation.isPending ? timerMutation.variables : undefined}
          error={
            timerMutation.isError
              ? apiErrorMessage(timerMutation.error, 'Could not update the timer')
              : undefined
          }
          onStop={() => timerMutation.mutate('stop')}
          onDiscard={() => timerMutation.mutate('discard')}
        />
      )}
      <EntityActions
        entityType="activity"
        entityId={rawEntityId}
        isDeleted={Boolean(activity.deleted_at)}
        onMutationSuccess={invalidate}
        canEdit={true}
        isMerged={isMergedActivity}
        isEditing={isEditing}
        onStartEditing={() => {
          setFocusField(undefined)
          startEditing()
        }}
        onCancelEditing={() => {
          setIsEditing(false)
          setDraft(emptyDraft)
        }}
        onSave={() => saveMutation.mutate()}
        isSaving={saveMutation.isPending}
        saveDisabled={stillUploading(draft.notes)}
        onStartMerging={!activity.deleted_at && !isMergedActivity ? () => setIsMerging(true) : undefined}
        extraActions={
          editSetsId ? (
            <a
              class="btn-secondary"
              href={`/strength/session/${encodeURIComponent(editSetsId)}${editSetsBack}`}
            >
              Edit sets
            </a>
          ) : undefined
        }
      />
      <ResyncDetailButton
        activity={activity}
        activityId={rawEntityId}
        onSuccess={() => queryClient.invalidateQueries()}
        isEditing={isEditing}
      />
      {!activity.deleted_at && !isEditing && (
        // `rawEntityId` is a plain activity UUID for both raw and merged views (a
        // `merged:<uuid>` id wraps a real anchor activity), so merged activities
        // — the common case — are shareable; the post references that anchor.
        // The merged span bounds the metric-availability lookup so the dialog
        // offers everything the activity has across its sources.
        <ShareActivityButton
          activityId={rawEntityId}
          activityTitle={activity.title}
          activityStart={activity.merged_start_time ?? activity.start_time}
          activityEnd={activity.merged_end_time ?? activity.end_time}
          chartMetrics={chartMetrics}
          // The user-typed comments (the edit Description field's text), shown
          // editable in the dialog — never auto-shared unseen (#995).
          defaultMessage={getUserNotesContent(activity) || undefined}
        />
      )}
      {isMerging && <MergePanel activityId={rawEntityId} onCancel={() => setIsMerging(false)} />}
      <ActivityDetailContent
        activity={activity}
        activityId={entityId}
        isEditing={isEditing}
        draft={draft}
        onDraftChange={setDraft}
        itemIcons={itemIcons}
        typeDefinitions={typeDefinitions}
        referencedRules={referencedRules}
        onChartMetricsChange={setChartMetrics}
        onFillField={fillField}
        focusField={focusField}
        onRevertOverride={() => revertOverrideMutation.mutate()}
        isReverting={revertOverrideMutation.isPending}
        features={activity.features}
        onRunCategoriesChange={(changes) => runCategoriesMutation.mutate(changes)}
        isSavingRunCategories={
          runCategoriesMutation.isPending || saveMutation.isPending || isRefetchingActivity
        }
        runCategoriesError={runCategoriesMutation.error?.message}
      />
      {showSiblings && (
        <SameValueSessions
          activityType={activity.activity_type}
          values={groupValues}
          start={activity.merged_start_time ?? activity.start_time}
        />
      )}
      {!activity.deleted_at && !isEditing && <ActivityCheckIns activityId={rawEntityId} />}
      <NotesSection entityType="activity" entityId={rawEntityId} allEntityIds={allEntityIds} />
      {(activity.journal_entries ?? []).length > 0 && (
        <JournalEntryRefs
          title="Mentioned in the journal"
          entries={activity.journal_entries ?? []}
          filter={{ id: rawEntityId.replace(/^merged:/, ''), type: 'activity' }}
        />
      )}
    </>
  )
}

const ProductivityContent = ({ entityId }: { entityId: string }) => {
  const queryClient = useQueryClient()
  const {
    data: record,
    isLoading,
    isError,
  } = useQuery({
    queryFn: () => fetchProductivityById(entityId),
    queryKey: ['entity-detail', 'productivity', entityId],
    staleTime: 60_000,
  })

  const { data: categories = [] } = useQuery({
    queryFn: fetchScreentimeCategories,
    queryKey: ['screentime-categories'],
    staleTime: 5 * 60 * 1000,
  })

  const { data: itemIcons = {} } = useQuery({
    queryFn: fetchUserSettings,
    queryKey: ['userSettings'],
    select: selectItemIcons,
    staleTime: 30 * 60 * 1000,
  })

  const invalidate = useCallback(
    () =>
      queryClient.invalidateQueries({
        queryKey: ['entity-detail', 'productivity', entityId],
      }),
    [queryClient, entityId],
  )

  if (isLoading) return <p class="loading">Loading...</p>
  if (isError || !record) {
    return <p class="error">Failed to load productivity record</p>
  }

  const allEntityIds = record.source_ids

  return (
    <>
      <EntityActions
        entityType="productivity"
        entityId={entityId}
        isDeleted={false}
        onMutationSuccess={invalidate}
        canEdit={false}
        isMerged={false}
        isEditing={false}
        onStartEditing={() => {}}
        onCancelEditing={() => {}}
        onSave={() => {}}
        isSaving={false}
      />
      <ProductivityDetail record={record} categories={categories} itemIcons={itemIcons} />
      <LocationInfo start={record.start_time} end={record.end_time} />
      <NotesSection entityType="productivity" entityId={entityId} allEntityIds={allEntityIds} />
    </>
  )
}

const MediaContent = ({ entityId }: { entityId: string }) => {
  const {
    data: play,
    isLoading,
    isError,
  } = useQuery({
    queryFn: () => fetchMediaPlay(entityId),
    queryKey: ['entity-detail', 'media', entityId],
    staleTime: 60_000,
  })

  if (isLoading) return <p class="loading">Loading...</p>
  if (isError) return <p class="error">Failed to load media play</p>
  if (!play) return <p class="error">Media play not found</p>

  const { start, end } = mediaPlayRange(play)
  return (
    <>
      <MediaPlayDetail play={play} />
      <LocationInfo start={start} end={end} />
    </>
  )
}

const VALID_ENTITY_TYPES = new Set<string>(['activity', 'productivity', 'metric', 'media'])

export const EntityDetail = () => {
  const { params } = useRoute()
  const rawEntityType = params.type as string
  const entityId = params.id as string

  // Tags are now activities — redirect tag routes to activity
  const entityType: EntityType = rawEntityType === 'tag' ? 'activity' : (rawEntityType as EntityType)

  if (!VALID_ENTITY_TYPES.has(entityType) && rawEntityType !== 'tag') {
    return (
      <div class="page page--full entity-detail-page">
        <p class="error">Unknown entity type: {rawEntityType}</p>
      </div>
    )
  }

  return (
    <div class="page page--full entity-detail-page">
      {entityType === 'activity' && <ActivityContent entityId={entityId} />}
      {entityType === 'productivity' && <ProductivityContent entityId={entityId} />}
      {entityType === 'metric' && <MetricContent entityId={entityId} />}
      {entityType === 'media' && <MediaContent entityId={entityId} />}
    </div>
  )
}
