import {
  type ActivityItemGroup,
  type ActivityMeasures,
  activityMeasureLabels,
  type DataItemFieldDefinition,
} from '@aurboda/api-spec'
import { useQuery } from '@tanstack/react-query'
import { Fragment } from 'preact'

import type { WeightUnit } from '../../utils/weightUnit'

import {
  fieldLabel,
  itemPageHref,
  muscleGroupHref,
  muscleGroupsHref,
} from '../../components/sessions/sessionView'
import { useActivityWeightUnit } from '../../components/useWeightUnit'
import { fetchActivityItemHistory } from '../../state/api'
import { formatMeasure, formatSet, muscleGroupEntries, recordBadge, trendParts } from '../../utils/measures'

const Parts = ({ parts, separator = ' · ' }: { parts: string[]; separator?: string }) => (
  <>
    {parts.map((part, i) => (
      <Fragment key={i}>
        {i > 0 && separator}
        <span class="item-history-part">{part}</span>
      </Fragment>
    ))}
  </>
)

const MuscleGroups = ({
  activityType,
  entries,
  path,
}: {
  activityType: string
  entries: ReturnType<typeof muscleGroupEntries>
  path: string
}) => (
  <>
    {entries.map(({ label, muscle_group }, i) => (
      <Fragment key={label}>
        {i > 0 && ' · '}
        {muscle_group === null ? (
          <span class="item-history-part">{label}</span>
        ) : (
          <a class="item-history-part" href={muscleGroupHref(activityType, path, muscle_group)}>
            {label}
          </a>
        )}
      </Fragment>
    ))}
  </>
)

const measureParts = (measures: ActivityMeasures, unit: WeightUnit): string[] =>
  [
    measures.e1rm !== undefined && `e1RM ${formatMeasure('e1rm', measures.e1rm, unit)}`,
    measures.volume !== undefined && `volume ${formatMeasure('volume', measures.volume, unit)}`,
  ].filter((part) => part !== false)

const Measures = ({ measures, unit }: { measures: ActivityMeasures; unit: WeightUnit }) => {
  const parts = measureParts(measures, unit)
  return parts.length > 0 ? (
    <span class="item-history-measures">
      {' · '}
      <Parts parts={parts} />
    </span>
  ) : null
}

const TrendLine = ({
  group,
  halfLifeDays,
  unit,
}: {
  group: ActivityItemGroup
  halfLifeDays: number
  unit: WeightUnit
}) => {
  const parts = trendParts(group.trend, unit)
  if (parts) {
    return (
      <div class="item-history-line">
        <span class="item-history-when" title={`Decaying best with a ${halfLifeDays}-day half-life`}>
          Trend
        </span>{' '}
        <Parts parts={parts} />
      </div>
    )
  }
  return group.previous ? null : (
    <div class="item-history-line">
      <span class="item-history-when">First time</span>
    </div>
  )
}

const ItemGroup = ({
  group,
  activityType,
  path,
  halfLifeDays,
  unit,
}: {
  group: ActivityItemGroup
  activityType: string
  path: string
  halfLifeDays: number
  unit: WeightUnit
}) => (
  <li class="item-history-group">
    <div class="item-history-name">
      <a href={itemPageHref(activityType, path, group.value)}>{group.value}</a>
      {group.records.map((m) => (
        <span key={m} class="item-history-pr" title={activityMeasureLabels[m]}>
          {recordBadge(m)}
        </span>
      ))}
    </div>
    <div class="item-history-line">
      <span class="item-history-when">This time</span>{' '}
      <Parts parts={group.items.map((set) => formatSet(set, unit))} separator=", " />
      <Measures measures={group.measures} unit={unit} />
    </div>
    <TrendLine group={group} halfLifeDays={halfLifeDays} unit={unit} />
  </li>
)

/** The session's items grouped by an item field (its exercises), each with its trend before and after the session. */
export const ItemHistorySection = ({
  activityId,
  activityType,
  path,
  item,
}: {
  activityId: string
  activityType: string
  path: string
  item: DataItemFieldDefinition
}) => {
  const { data } = useQuery({
    queryFn: () => fetchActivityItemHistory(activityId, path),
    queryKey: ['activity-item-history', activityId, path],
    staleTime: 5 * 60 * 1000,
  })
  const unit = useActivityWeightUnit(activityType)
  if (!data || data.groups.length === 0) return null

  const { set_count: sets, volume } = data.totals
  const totals = [
    volume !== undefined && `Volume ${formatMeasure('volume', volume, unit)}`,
    sets !== undefined && `${sets} ${sets === 1 ? 'set' : 'sets'}`,
  ].filter(Boolean)
  const muscleEntries = muscleGroupEntries(data.muscle_groups ?? [])

  return (
    <div class="item-history">
      <h3>
        {`${fieldLabel(item)}s`}
        {totals.length > 0 && <span class="item-history-totals"> {totals.join(' · ')}</span>}
      </h3>
      <ul class="item-history-groups">
        {data.groups.map((g) => (
          <ItemGroup
            key={g.value}
            group={g}
            activityType={activityType}
            path={path}
            halfLifeDays={data.trend_half_life_days}
            unit={unit}
          />
        ))}
      </ul>
      {muscleEntries.length > 0 && (
        <div class="item-history-muscles">
          <h4>
            <a href={muscleGroupsHref(activityType, path)}>Sets per muscle group</a>
          </h4>
          <div class="item-history-line">
            <MuscleGroups activityType={activityType} entries={muscleEntries} path={path} />
          </div>
        </div>
      )}
    </div>
  )
}
