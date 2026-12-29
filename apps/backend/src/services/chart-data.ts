import {
  type ActivityMeasure,
  type ActivityMeasures,
  type ChartDataAggregation,
  type ChartDataBreakdownBucket,
  type ChartDataBucket,
  type ChartDataSourceType,
  isPeopleBreakdownField,
  isTimeWeightedMetric,
  type JournalChartFilters,
  muscleGroupBreakdownPath,
  muscleGroupFilter,
  type MetricType,
  type MuscleGroupFilter,
} from '@aurboda/api-spec'

import { buildBucketExpr } from '../db/bucket-expr.ts'
import {
  type BreakdownPerson,
  expandActivityTypes,
  getBucketStarts,
  getHrZoneSecs,
  getPeopleForActivityGroups,
  getTimeBucketStarts,
  query,
  queryActivityGroups,
  queryUserPattern,
  sourceFilterFor,
} from '../db/index.ts'
import { sampleRowsSql } from '../db/time-weighted.ts'
import { combineMeasures, parseFieldPath } from './activity-measures.ts'
import { getContextualHrv, getHrvContextForMetric, type HrvContext } from './hrv-context.ts'
import { getJournalChartData } from './journal-chart.ts'
import { type ExerciseEntryResolver, muscleGroupName, round2 } from './muscle-group-measures.ts'
import { loadMuscleGroupResolvers } from './muscle-group-resolvers.ts'
import { maxOf } from './numeric-extremes.ts'
import {
  activityBreakdownSql,
  breakdownRowPeople,
  breakdownSeriesKeys,
  NONE_LABEL,
  stablePersonSeriesLabels,
} from './people-breakdown.ts'
import {
  type MeasuredActivity,
  type MeasureFilter,
  measureFilter,
  measuresByItemValue,
  measuresByMuscleGroupOf,
  muscleGroupContributionsOf,
  queryMeasuredActivities,
} from './queries/activity-measure-series.ts'
import { categoryPathMatchSql } from './screentime-sql.ts'
import { getEffectiveHrZones } from './settings.ts'

export { buildBucketExpr }

export interface ChartDataInput extends JournalChartFilters {
  activity_type_id?: string
  aggregation: ChartDataAggregation
  breakdown_fields?: string[]
  bucket_size: '1m' | '5m' | '15m' | '1M' | '1d' | '1h' | '1w'
  end: string
  /**
   * An item path and value whose items the measure is taken over (or a scalar field filtering
   * sessions), or a muscle-group path and a muscle group key.
   */
  filter_field?: string
  filter_value?: string
  /** With an activity_type source: aggregate this list-item measure per bucket instead of duration or count. */
  measure?: ActivityMeasure
  pattern?: string
  source_type: ChartDataSourceType
  start: string
  /** @deprecated Use activity_type_id instead */
  tag_definition_id?: string
  /** IANA zone the buckets align to; UTC when absent. */
  tz?: string
}

const queryActivitiesByType = async (
  user: string,
  activityType: string,
  start: string,
  end: string,
  bucketSize: string,
  tz: string,
): Promise<ChartDataBucket[]> => {
  const types = await expandActivityTypes(user, [activityType])
  const bucket = buildBucketExpr(bucketSize, 'start_time', 1, tz)
  const result = await query(
    user,
    `SELECT ${bucket.expr} AS bucket_start,
            count(*) AS value
       FROM activities
      WHERE activity_type = ANY($${bucket.params.length + 1})
        AND deleted_at IS NULL
        AND superseded_by IS NULL
        AND start_time BETWEEN $${bucket.params.length + 2} AND $${bucket.params.length + 3}
      GROUP BY 1
      ORDER BY 1`,
    [...bucket.params, types, start, end],
  )
  return result.rows.map((row) => ({
    bucket_start: row.bucket_start.toISOString(),
    value: Number(row.value),
  }))
}

const queryActivitiesByTypePattern = async (
  user: string,
  pattern: string,
  start: string,
  end: string,
  bucketSize: string,
  tz: string,
): Promise<ChartDataBucket[]> => {
  const bucket = buildBucketExpr(bucketSize, 'start_time', 1, tz)
  const result = await queryUserPattern(
    user,
    `SELECT ${bucket.expr} AS bucket_start,
            count(*) AS value
       FROM activities
      WHERE activity_type ~* $${bucket.params.length + 1}
        AND deleted_at IS NULL
        AND superseded_by IS NULL
        AND start_time BETWEEN $${bucket.params.length + 2} AND $${bucket.params.length + 3}
      GROUP BY 1
      ORDER BY 1`,
    [...bucket.params, pattern, start, end],
  )
  return result.rows.map((row) => ({
    bucket_start: row.bucket_start.toISOString(),
    value: Number(row.value),
  }))
}

const metricAggFns: Record<ChartDataAggregation, string> = {
  count: 'SUM(n)',
  max: 'MAX(max_value)',
  mean: 'AVG(value)',
  sum: 'SUM(sum_value)',
}

const subBinBucketSizes = new Set(['1m', '5m'])

const hoursExpr =
  "EXTRACT(EPOCH FROM (COALESCE(end_time, start_time + interval '1 hour') - start_time)) / 3600.0"

/** Activity-type buckets are hours, except count; mean has always meant the summed hours. */
const activityValueExprs: Record<ChartDataAggregation, string> = {
  count: 'count(*)',
  max: `MAX(${hoursExpr})`,
  mean: `SUM(${hoursExpr})`,
  sum: `SUM(${hoursExpr})`,
}

const queryMetricBuckets = async (
  user: string,
  metric: string,
  start: string,
  end: string,
  bucketSize: string,
  tz: string,
  aggregation: ChartDataAggregation,
): Promise<ChartDataBucket[]> => {
  const aggFn = metricAggFns[aggregation]
  const bucket = buildBucketExpr(bucketSize, 'time', 1, tz)
  const p = bucket.params.length
  const params: unknown[] = [...bucket.params, metric, start, end]

  // Cumulative/derived metrics (steps, distance, calories, …) are stored from
  // multiple sources (raw per-minute + deduplicated daily aggregates + …), so
  // summing across all sources multiply-counts them. Restrict to the trusted
  // source(s) — the same rule the metric/period-summary read paths use — so the
  // chart (and challenges, which share this path) matches the real totals.
  const sourceFilter = await sourceFilterFor(user, metric)
  let sourceClause = ''
  if (sourceFilter !== null) {
    params.push(sourceFilter)
    sourceClause = ` AND source = ANY($${params.length})`
  }

  const timeWeighted =
    aggregation === 'mean' && isTimeWeightedMetric(metric) && !subBinBucketSizes.has(bucketSize)
  const result = await query(
    user,
    `SELECT bucket_start, ${aggFn} AS value
       FROM ${sampleRowsSql({
         keys: [{ as: 'bucket_start', expr: bucket.expr }],
         timeWeighted,
         where: `metric = $${p + 1}
        AND time BETWEEN $${p + 2} AND $${p + 3}
        AND deleted_at IS NULL${sourceClause}`,
       })} s
      GROUP BY 1
      ORDER BY 1`,
    params,
  )
  return result.rows.map((row) => ({
    bucket_start: row.bucket_start.toISOString(),
    value: Number(row.value),
  }))
}

/**
 * Bucketed seconds-in-zone for an `hr_zone_<n>_sec` metric. HR-zone metrics are
 * not stored — they're computed from heart-rate samples + the user's effective
 * zones (same as the period summary / HR-zones widget), per bucket in SQL.
 */
const queryHrZoneBuckets = async (
  user: string,
  metric: string,
  start: string,
  end: string,
  bucketSize: ChartDataInput['bucket_size'],
  tz: string,
): Promise<ChartDataBucket[]> => {
  const zoneIndex = Number.parseInt(metric.replace('hr_zone_', '').replace('_sec', ''), 10) as
    | 0
    | 1
    | 2
    | 3
    | 4
    | 5
  const { zones } = await getEffectiveHrZones(user)
  const rows = await getHrZoneSecs(user, new Date(start), new Date(end), zones, bucketSize, tz)
  return rows.map((row) => ({
    bucket_start: (row.bucket_start as Date).toISOString(),
    value: row.secs[zoneIndex],
  }))
}

/**
 * Sums screentime span hours from `activities`, walking the category hierarchy
 * by path prefix (categoryPath='Work' matches 'Work', 'Work > Programming').
 */
const queryProductivityCategoryBuckets = async (
  user: string,
  categoryPath: string,
  start: string,
  end: string,
  bucketSize: string,
  tz: string,
): Promise<ChartDataBucket[]> => {
  const bucket = buildBucketExpr(bucketSize, 'start_time', 1, tz)
  const result = await query(
    user,
    `SELECT ${bucket.expr} AS bucket_start,
            SUM(EXTRACT(EPOCH FROM (end_time - start_time))) / 3600.0 AS value
       FROM activities
      WHERE deleted_at IS NULL
        AND superseded_by IS NULL
        AND end_time IS NOT NULL
        AND ${categoryPathMatchSql(bucket.params.length + 1)}
        AND start_time BETWEEN $${bucket.params.length + 2} AND $${bucket.params.length + 3}
      GROUP BY 1
      ORDER BY 1`,
    [...bucket.params, categoryPath, start, end],
  )
  return result.rows.map((row) => ({
    bucket_start: row.bucket_start.toISOString(),
    value: Number(row.value),
  }))
}

const queryActivityTypeBuckets = async (
  user: string,
  pattern: string,
  start: string,
  end: string,
  bucketSize: string,
  tz: string,
  aggregation: ChartDataAggregation = 'sum',
): Promise<ChartDataBucket[]> => {
  const types = await expandActivityTypes(user, [pattern])
  const bucket = buildBucketExpr(bucketSize, 'start_time', 1, tz)
  const valueExpr = activityValueExprs[aggregation]
  const result = await query(
    user,
    `SELECT ${bucket.expr} AS bucket_start,
            ${valueExpr} AS value
       FROM activities
      WHERE activity_type = ANY($${bucket.params.length + 1})
        AND deleted_at IS NULL
        AND superseded_by IS NULL
        AND start_time BETWEEN $${bucket.params.length + 2} AND $${bucket.params.length + 3}
      GROUP BY 1
      ORDER BY 1`,
    [...bucket.params, types, start, end],
  )
  return result.rows.map((row) => ({
    bucket_start: row.bucket_start.toISOString(),
    value: Number(row.value),
  }))
}

/**
 * Multiple fields produce compound series keys like "spanda / external_monitor".
 */
const queryActivityTypeBreakdown = async (
  user: string,
  activityType: string,
  fields: string[],
  start: string,
  end: string,
  bucketSize: string,
  tz: string,
  aggregation: ChartDataAggregation = 'sum',
): Promise<{ buckets: ChartDataBreakdownBucket[]; series: string[] }> => {
  const breakdown = activityBreakdownSql(fields, 'a')
  if (!breakdown) return { buckets: [], series: [] }

  const types = await expandActivityTypes(user, [activityType])
  const bucket = buildBucketExpr(bucketSize, 'a.start_time', 1, tz)
  const valueExpr = activityValueExprs[aggregation]

  const result = await (breakdown.join ? queryActivityGroups : query)(
    user,
    `SELECT ${bucket.expr} AS bucket_start,
            ${breakdown.columns.join(', ')},
            ${valueExpr} AS value
       FROM activities a ${breakdown.join}
      WHERE a.activity_type = ANY($${bucket.params.length + 1})
        AND a.deleted_at IS NULL
        AND a.superseded_by IS NULL
        AND a.start_time BETWEEN $${bucket.params.length + 2} AND $${bucket.params.length + 3}
      GROUP BY 1, ${breakdown.groupBy.join(', ')}
      ORDER BY 1`,
    [...bucket.params, types, start, end],
  )

  const seriesKeys = breakdownSeriesKeys(
    result.rows,
    fields,
    await stablePersonSeriesLabels(user, breakdownRowPeople(result.rows, fields)),
  )
  const seriesSet = new Set<string>()
  const bucketMap = new Map<string, Record<string, number>>()
  result.rows.forEach((row, i) => {
    const bucketStart = (row.bucket_start as Date).toISOString()
    seriesSet.add(seriesKeys[i])
    bucketMap.getOrInsert(bucketStart, {})[seriesKeys[i]] = Number(row.value)
  })

  const series = [...seriesSet].sort()
  const buckets: ChartDataBreakdownBucket[] = [...bucketMap.entries()].map(([bucketStart, seriesData]) => ({
    bucket_start: bucketStart,
    series: seriesData,
  }))

  return { buckets, series }
}

const aggregateValues = (values: number[], aggregation: ChartDataAggregation): number => {
  if (aggregation === 'count') return values.length
  if (aggregation === 'max') return maxOf(values) ?? 0
  const sum = values.reduce((acc, v) => acc + v, 0)
  return aggregation === 'mean' ? sum / values.length : sum
}

/** Contextual HRV is the `hrv_rmssd` samples taken in that context, which only the sessions around them tell. */
const queryContextualHrvBuckets = async (
  user: string,
  context: HrvContext,
  start: string,
  end: string,
  bucketSize: ChartDataInput['bucket_size'],
  tz: string,
  aggregation: ChartDataAggregation,
): Promise<ChartDataBucket[]> => {
  const samples = await getContextualHrv(user, context, new Date(start), new Date(end))
  const bucketStarts = await getTimeBucketStarts(
    user,
    samples.map(([time]) => time),
    bucketSize,
    tz,
  )
  const byBucket = Map.groupBy(samples, (_, i) => bucketStarts[i].getTime())
  return [...byBucket].map(([time, inBucket]) => ({
    bucket_start: new Date(time).toISOString(),
    value: aggregateValues(
      inBucket.map(([, value]) => value),
      aggregation,
    ),
  }))
}

interface SeriesValue {
  /** Series identity: item values compare normalised. */
  key: string
  name: string
  value: number
}

interface SeriesPart {
  key: string
  name: string
  measures?: ActivityMeasures
}

const scalarPart = (m: MeasuredActivity, field: string): SeriesPart => {
  const name = String(m.activity.data?.[field] ?? NONE_LABEL)
  return { key: `field:${name}`, name }
}

/** A session's parts for a field without measures of its own: a scalar data field, or `@people`. */
type ScalarParts = (m: MeasuredActivity, field: string) => SeriesPart[]

const NO_PEOPLE: SeriesPart[] = [{ key: 'person:', name: NONE_LABEL }]

/** One part per person the session was with, labelled by `labels`. */
const scalarPartsWithPeople = (
  people: Map<string, BreakdownPerson[]> | undefined,
  labels: Map<string, string>,
): ScalarParts => {
  if (!people) return (m, field) => [scalarPart(m, field)]
  return (m, field) => {
    if (!isPeopleBreakdownField(field)) return [scalarPart(m, field)]
    const ids = new Set(
      [m.activity.id, ...(m.activity.source_ids ?? [])].flatMap((id) =>
        id === undefined ? [] : (people.get(id) ?? []).map((p) => p.id),
      ),
    )
    if (ids.size === 0) return NO_PEOPLE
    return [...ids].map((id) => ({ key: `person:${id}`, name: labels.get(id) ?? NONE_LABEL }))
  }
}

/** The cross product of the fields' parts, each valued by its last part with measures, else `fallback`. */
const comboValues = (
  partsPerField: SeriesPart[][],
  fallback: ActivityMeasures,
  measure: ActivityMeasure,
): SeriesValue[] => {
  const combos = partsPerField.reduce<SeriesPart[][]>(
    (acc, parts) => acc.flatMap((combo) => parts.map((p) => [...combo, p])),
    [[]],
  )
  return combos.flatMap((combo) => {
    const value = (combo.findLast((p) => p.measures)?.measures ?? fallback)[measure]
    if (value === undefined) return []
    return [
      { key: combo.map((p) => p.key).join('\u0000'), name: combo.map((p) => p.name).join(' / '), value },
    ]
  })
}

/** One activity's contributions per breakdown series: the cross product of its fields' values. */
const seriesValues = (
  m: MeasuredActivity,
  fields: string[],
  measure: ActivityMeasure,
  filter: MeasureFilter | undefined,
  resolverFor: (path: string) => ExerciseEntryResolver,
  scalarParts: ScalarParts,
): SeriesValue[] => {
  const partsPerField = fields.map((field): SeriesPart[] => {
    const musclePath = muscleGroupBreakdownPath(field)
    if (musclePath !== undefined) {
      return measuresByMuscleGroupOf(m.activity, musclePath, resolverFor(musclePath), filter).map((g) => ({
        key: `muscle:${g.muscle_group ?? (g.in_catalogue ? 'none' : 'unmapped')}`,
        measures: g.measures,
        name: muscleGroupName(g),
      }))
    }
    if (parseFieldPath(field).key === undefined) return scalarParts(m, field)
    return measuresByItemValue(m.activity, field, filter).map((g) => ({
      key: `item:${g.normalized}`,
      measures: g.measures,
      name: g.value,
    }))
  })
  return comboValues(partsPerField, m.measures, measure)
}

/**
 * One activity's values under a muscle-group filter: only the exercises training the group count,
 * each weighted by its recruitment. Its own item path breaks down per exercise; other fields are
 * scalar. Nothing when no exercise of the session trains the group.
 */
const muscleFilterValues = (
  m: MeasuredActivity,
  muscle: MuscleGroupFilter,
  fields: string[] | undefined,
  measure: ActivityMeasure,
  resolveEntry: ExerciseEntryResolver,
  scalarParts: ScalarParts,
): SeriesValue[] => {
  const contributions = muscleGroupContributionsOf(m.activity, muscle, resolveEntry)
  if (contributions.length === 0) return []
  const total = combineMeasures(contributions.map((c) => c.measures))
  if (!fields) {
    const value = total[measure]
    return value === undefined ? [] : [{ key: '', name: '', value }]
  }
  const partsPerField = fields.map((f): SeriesPart[] =>
    f === muscle.path
      ? contributions.map((c) => ({ key: `item:${c.normalized}`, measures: c.measures, name: c.value }))
      : scalarParts(m, f),
  )
  return comboValues(partsPerField, total, measure)
}

interface MeasureChartContext {
  fields: string[] | undefined
  filter: MeasureFilter | undefined
  measure: ActivityMeasure
  muscle: MuscleGroupFilter | undefined
  resolverOf: (activityType: string, path: string) => ExerciseEntryResolver
  scalarParts: ScalarParts
}

const sessionValues = (m: MeasuredActivity, ctx: MeasureChartContext): SeriesValue[] => {
  const resolverFor = (path: string) => ctx.resolverOf(m.activity.activity_type, path)
  if (ctx.muscle) {
    return muscleFilterValues(
      m,
      ctx.muscle,
      ctx.fields,
      ctx.measure,
      resolverFor(ctx.muscle.path),
      ctx.scalarParts,
    )
  }
  if (ctx.fields) return seriesValues(m, ctx.fields, ctx.measure, ctx.filter, resolverFor, ctx.scalarParts)
  const value = m.measures[ctx.measure]
  return value === undefined ? [] : [{ key: '', name: '', value }]
}

/**
 * Charts a list-item measure of an activity type's sessions: each session's measure (over the
 * filtered items when filtered) aggregated per bucket, buckets bucketed by the same SQL as the other
 * sources. With breakdown fields, an item path gives one series per item value (spelled as in the
 * latest session), a muscle-group path (`sets.exercise.muscle_group`) one per muscle group the
 * exercises train, and a scalar field one per field value. A muscle-group filter takes a summed
 * measure over the exercises training one group, weighted by their recruitment of it.
 */
const queryMeasureChart = async (
  user: string,
  input: ChartDataInput & { measure: ActivityMeasure; pattern: string },
  tz: string,
): Promise<{ buckets: (ChartDataBucket | ChartDataBreakdownBucket)[]; series?: string[] }> => {
  const { aggregation, measure } = input
  const muscle = muscleGroupFilter(input.filter_field, input.filter_value)
  const filter = muscle ? undefined : measureFilter(input.filter_field, input.filter_value)
  const fields = input.breakdown_fields?.length ? input.breakdown_fields : undefined
  const measured = await queryMeasuredActivities(
    user,
    input.pattern,
    new Date(input.start),
    new Date(input.end),
    filter,
  )
  const musclePaths = [
    ...new Set([
      ...(fields ?? []).flatMap((f) => muscleGroupBreakdownPath(f) ?? []),
      ...(muscle ? [muscle.path] : []),
    ]),
  ]
  const resolverOf = await loadMuscleGroupResolvers(
    user,
    input.pattern,
    measured.map((m) => m.activity.activity_type),
    musclePaths,
  )
  const bucketStarts = await getBucketStarts(
    user,
    measured.flatMap((m) => m.activity.id ?? []),
    input.bucket_size,
    tz,
  )
  const people = fields?.some(isPeopleBreakdownField)
    ? await getPeopleForActivityGroups(
        user,
        measured.flatMap((m) => [
          ...(m.activity.id === undefined ? [] : [m.activity.id]),
          ...(m.activity.source_ids ?? []),
        ]),
      )
    : undefined

  const ctx: MeasureChartContext = {
    fields,
    filter,
    measure,
    muscle,
    resolverOf,
    scalarParts: scalarPartsWithPeople(
      people,
      people ? await stablePersonSeriesLabels(user, [...people.values()].flat()) : new Map(),
    ),
  }
  const names = new Map<string, string>()
  const byBucket = new Map<number, Map<string, number[]>>()
  for (const m of measured) {
    const bucketStart = m.activity.id === undefined ? undefined : bucketStarts.get(m.activity.id)
    if (!bucketStart) continue
    const contributions = sessionValues(m, ctx)
    if (contributions.length === 0) continue
    const series = byBucket.getOrInsertComputed(bucketStart.getTime(), () => new Map<string, number[]>())
    for (const { key, name, value } of contributions) {
      names.set(key, name)
      series.getOrInsert(key, []).push(value)
    }
  }

  const finish = (values: number[]): number => {
    const value = aggregateValues(values, aggregation)
    return muscle ? round2(value) : value
  }
  const ordered = [...byBucket.entries()].toSorted(([a], [b]) => a - b)
  if (!fields) {
    return {
      buckets: ordered.map(([time, series]) => ({
        bucket_start: new Date(time).toISOString(),
        value: finish(series.get('') ?? []),
      })),
    }
  }
  return {
    buckets: ordered.map(([time, series]) => ({
      bucket_start: new Date(time).toISOString(),
      series: Object.fromEntries([...series].map(([key, values]) => [names.get(key) ?? key, finish(values)])),
    })),
    series: [...new Set(names.values())].toSorted(),
  }
}

/**
 * Route a metric-source query: HR-zone metrics are computed from heart-rate data and
 * contextual HRV from `hrv_rmssd`, `zone2_weekly` is a dashboard alias for zone-2 seconds,
 * everything else is a stored time-series metric.
 */
const queryMetricSource = async (
  user: string,
  pattern: string | undefined,
  start: string,
  end: string,
  bucketSize: ChartDataInput['bucket_size'],
  tz: string,
  aggregation: ChartDataAggregation,
): Promise<ChartDataBucket[]> => {
  const metric = pattern === 'zone2_weekly' ? 'hr_zone_2_sec' : pattern
  if (!metric) return []
  if (/^hr_zone_[0-5]_sec$/.test(metric)) return queryHrZoneBuckets(user, metric, start, end, bucketSize, tz)
  const context = getHrvContextForMetric(metric as MetricType)
  if (context) return queryContextualHrvBuckets(user, context, start, end, bucketSize, tz, aggregation)
  return queryMetricBuckets(user, metric, start, end, bucketSize, tz, aggregation)
}

export interface ChartDataResult {
  buckets: (ChartDataBucket | ChartDataBreakdownBucket)[]
  breakdown_fields?: string[]
  breakdown_series?: string[]
}

/** An activity type's buckets: a list-item measure, a breakdown by fields, or plain duration or count. */
const queryActivityTypeChart = async (
  user: string,
  input: ChartDataInput,
  pattern: string,
  tz: string,
): Promise<ChartDataResult> => {
  const { aggregation, breakdown_fields, bucket_size, end, measure, start } = input

  if (measure) {
    const result = await queryMeasureChart(user, { ...input, measure, pattern }, tz)
    return result.series
      ? { breakdown_fields, breakdown_series: result.series, buckets: result.buckets }
      : { buckets: result.buckets }
  }

  if (breakdown_fields && breakdown_fields.length > 0) {
    const result = await queryActivityTypeBreakdown(
      user,
      pattern,
      breakdown_fields,
      start,
      end,
      bucket_size,
      tz,
      aggregation,
    )
    return { breakdown_fields, breakdown_series: result.series, buckets: result.buckets }
  }

  return { buckets: await queryActivityTypeBuckets(user, pattern, start, end, bucket_size, tz, aggregation) }
}

export const getChartData = async (user: string, input: ChartDataInput): Promise<ChartDataResult> => {
  const { activity_type_id, aggregation, bucket_size, end, pattern, source_type, start, tag_definition_id } =
    input
  const tz = input.tz ?? 'UTC'

  if (source_type === 'journal') return getJournalChartData(user, input, tz)

  if (source_type === 'activity_type') {
    return pattern ? queryActivityTypeChart(user, input, pattern, tz) : { buckets: [] }
  }

  let buckets: ChartDataBucket[]

  switch (source_type) {
    case 'tag': {
      // 'tag' is a backward-compat alias for activity_type count
      const typeId = activity_type_id ?? tag_definition_id
      if (typeId) {
        buckets = await queryActivitiesByType(user, typeId, start, end, bucket_size, tz)
      } else if (pattern) {
        buckets = await queryActivitiesByTypePattern(user, pattern, start, end, bucket_size, tz)
      } else {
        buckets = []
      }
      break
    }

    case 'metric':
      buckets = await queryMetricSource(user, pattern, start, end, bucket_size, tz, aggregation)
      break

    case 'productivity_category':
      buckets = pattern
        ? await queryProductivityCategoryBuckets(user, pattern, start, end, bucket_size, tz)
        : []
      break

    default:
      buckets = []
  }

  return { buckets }
}
