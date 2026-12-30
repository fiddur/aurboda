import type {
  ActivityMeasure,
  ChallengeAggregation,
  ChallengeBreakdownItem,
  ChallengeDataResponse,
  ChallengeEffectiveBucketSize,
  ChallengeOwnTestArea,
  ChallengeParticipation,
  ChallengeSpec,
  ChartDataBucket,
  ScorecardDefinition,
} from '@aurboda/api-spec'

import { isChangeAggregation, isKnownTimezone, metricDerivedFrom } from '@aurboda/api-spec'
import { isDeepStrictEqual } from 'node:util'

/**
 * Translate a stored challenge spec into a chart-data query and compute a
 * member's series + score. Reuses the same `getChartData` engine the dashboards
 * use, so a challenge is a bucketed series scored by its sum, count or best bucket.
 * An improvement in percent reads the values themselves (`challenge-improvement-data.ts`), and a scorecard
 * the results of its tests (`challenge-assessment-data.ts`).
 */
import type { ChallengeParticipationRecord, ChallengeSpecFields } from '../db/index.ts'
import type { MilestoneRows } from './challenge-milestones.ts'

import { expandActivityTypes, query } from '../db/index.ts'
import { normalizeItemValue } from './activity-measures.ts'
import {
  assessmentStamp,
  type AssessmentWindow,
  resolveAssessment,
  resolveAssessmentMilestoneRows,
  resolveOwnTests,
} from './challenge-assessment-data.ts'
import {
  improvementStamp,
  type ImprovementWindow,
  loadImprovementReadings,
  resolveImprovementMilestoneRows,
  scoreImprovement,
} from './challenge-improvement-data.ts'
import { baselineSince } from './challenge-improvement.ts'
import { getChartData } from './chart-data.ts'
import { metricLastChange } from './metric-last-change.ts'
import { measureFilter, queryMeasuredActivities } from './queries/activity-measure-series.ts'

const DAY_MS = 24 * 60 * 60 * 1000

/**
 * Resolve the concrete chart bucket size the race chart is rendered with. `auto`
 * adapts to the window — fine buckets so a short challenge shows intraday progress,
 * coarse buckets so a long one stays readable and keeps payloads/caches small — while
 * a fixed choice (a creator override for very long challenges) is used as-is. Derived
 * purely from the window, so every instance resolves the same size for a given
 * challenge without extra coordination. Bucket size never affects the cumulative
 * total (scoring), only chart granularity.
 */
export const effectiveBucketSize = (
  chosen: ChallengeSpecFields['bucket_size'],
  start: Date,
  end: Date,
): ChallengeEffectiveBucketSize => {
  if (chosen !== 'auto') return chosen
  const days = (end.getTime() - start.getTime()) / DAY_MS
  if (days <= 1) return '5m'
  if (days <= 3) return '15m'
  if (days <= 14) return '1h'
  if (days <= 120) return '1d'
  return '1w'
}

/** Convert a stored spec (nullable optionals) to the api-spec shape (omitted optionals). */
export const specToApi = (spec: ChallengeSpecFields): ChallengeSpec => ({
  aggregation: spec.aggregation,
  bucket_size: spec.bucket_size,
  pattern: spec.pattern,
  source_type: spec.source_type,
  unit: spec.unit,
  ...(spec.activity_type_id !== null ? { activity_type_id: spec.activity_type_id } : {}),
  ...(spec.measure !== null ? { measure: spec.measure } : {}),
  ...(spec.filter_field !== null ? { filter_field: spec.filter_field } : {}),
  ...(spec.filter_value !== null ? { filter_value: spec.filter_value } : {}),
  ...(spec.scorecard !== null ? { scorecard: spec.scorecard } : {}),
})

/** `announced` holds the addresses of the challenges the user posts their improvements in. */
export const announcesUpdates = (
  spec: Pick<ChallengeSpecFields, 'aggregation'>,
  challengeUrl: string,
  announced: ReadonlySet<string>,
): boolean => isChangeAggregation(spec.aggregation) && announced.has(challengeUrl)

export const serializeParticipation = (
  p: ChallengeParticipationRecord,
  announced: ReadonlySet<string>,
): ChallengeParticipation => ({
  announce_updates: announcesUpdates(p.spec, p.challenge_url, announced),
  challenge_url: p.challenge_url,
  created_at: p.created_at.toISOString(),
  end_ts: p.end_ts.toISOString(),
  host_identity: p.host_identity,
  id: p.id,
  name: p.name,
  spec: specToApi(p.spec),
  start_ts: p.start_ts.toISOString(),
  status: p.status,
  timezone: p.timezone,
})

/** A copy of a scorecard to score a challenge on, without the reminders its owner set for themselves. */
const challengeCard = ({ areas, name }: ScorecardDefinition): ScorecardDefinition => ({
  areas: areas.map((area) => ({
    ...area,
    rows: area.rows.map(({ remind: _remind, remind_days_before: _days, ...row }) => row),
  })),
  name,
})

/** Convert an api-spec spec (omitted optionals) to the stored shape (nullable optionals). */
export const toSpecFields = (spec: ChallengeSpec): ChallengeSpecFields => ({
  activity_type_id: spec.activity_type_id ?? null,
  aggregation: spec.aggregation,
  bucket_size: spec.bucket_size,
  filter_field: spec.filter_field ?? null,
  filter_value: spec.filter_value ?? null,
  measure: spec.measure ?? null,
  pattern: spec.pattern,
  scorecard: spec.scorecard ? challengeCard(spec.scorecard) : null,
  source_type: spec.source_type,
  unit: spec.unit,
})

const SPEC_KEYS = [
  'source_type',
  'pattern',
  'activity_type_id',
  'aggregation',
  'unit',
  'bucket_size',
  'measure',
  'filter_field',
  'filter_value',
  'scorecard',
] as const satisfies readonly (keyof ChallengeSpecFields)[]

/** Whether two specs score the same thing; an omitted optional equals a null one. */
export const sameSpec = (a: Partial<ChallengeSpecFields>, b: Partial<ChallengeSpecFields>): boolean =>
  SPEC_KEYS.every((key) => isDeepStrictEqual(a[key] ?? null, b[key] ?? null))

/** A member's score from their buckets: the best bucket for `max` (0 with none), else their sum (the buckets of a change are changes). */
export const scoreBuckets = (buckets: { value: number }[], aggregation: ChallengeAggregation): number =>
  aggregation === 'max'
    ? buckets.reduce((best, b) => Math.max(best, b.value), 0)
    : buckets.reduce((sum, b) => sum + b.value, 0)

/**
 * Whether a member's data response was scored the way a measure challenge asks: the same measure,
 * aggregation and item filter. An instance too old to know the measure omits it (and would report
 * plain duration), so it does not match. An improvement must be echoed for a metric too, and an
 * assessment with its source. Any other spec without a measure matches any response.
 */
export const memberEchoMatches = (spec: ChallengeSpecFields, data: ChallengeDataResponse): boolean =>
  (!isChangeAggregation(spec.aggregation) || data.aggregation === spec.aggregation) &&
  (spec.source_type !== 'scorecard' || data.source_type === 'scorecard') &&
  (spec.measure === null ||
    (data.measure === spec.measure &&
      data.aggregation === spec.aggregation &&
      (data.filter_field ?? null) === spec.filter_field &&
      normalizeItemValue(data.filter_value) === normalizeItemValue(spec.filter_value)))

export const unsupportedMeasureMessage = (measure: string): string =>
  `Your instance does not support this challenge's measure (${measure}); update Aurboda to join`

export const UNSUPPORTED_IMPROVEMENT_MESSAGE =
  'Your instance does not support challenges scored by improvement; update Aurboda to join'

export const UNSUPPORTED_ASSESSMENT_MESSAGE =
  'Your instance does not support assessment challenges; update Aurboda to join'

export const echoMismatchMessage = (spec: ChallengeSpecFields, data: ChallengeDataResponse): string => {
  if (spec.source_type === 'scorecard') return UNSUPPORTED_ASSESSMENT_MESSAGE
  return spec.aggregation === 'pct_change' && data.aggregation !== 'pct_change'
    ? UNSUPPORTED_IMPROVEMENT_MESSAGE
    : (data.measure ?? null) === spec.measure
      ? 'Your instance scored this challenge differently (aggregation/filter); update Aurboda and rejoin'
      : unsupportedMeasureMessage(spec.measure ?? '')
}

export interface MemberSeries {
  buckets: ChartDataBucket[]
  total: number
  /**
   * When the member's contributing data last changed (ISO 8601): the newest
   * value-change stamp among the points in the window (falling back to a
   * point's own time for rows stored before that was tracked), or the latest
   * matching activity start; null if they have no data. This is the honest
   * "last updated" for standings — a member with no data reports null, not "now".
   */
  last_updated: string | null
  /** `pct_change` and `change` only: the start value (null while the member has none) and the value now. */
  baseline?: number | null
  /** What a comparable score is made of (`challengeBreakdownKind`) */
  breakdown?: ChallengeBreakdownItem[]
  current?: number | null
}

/** The start of the latest session in the window that has the measure (over the filtered items). */
const latestMeasuredStart = async (
  user: string,
  spec: ChallengeSpecFields,
  measure: ActivityMeasure,
  start: Date,
  end: Date,
): Promise<Date | null> => {
  const measured = await queryMeasuredActivities(
    user,
    spec.pattern,
    start,
    end,
    measureFilter(spec.filter_field ?? undefined, spec.filter_value ?? undefined),
  )
  return measured.findLast((m) => m.measures[measure] !== undefined)?.activity.start_time ?? null
}

/**
 * When a member's contributing data for a challenge spec last changed.
 *
 * Mirrors the filters `getChartData` uses to build the total so the timestamp
 * belongs to a record that actually counts:
 *  - `metric`: the newest of each contributing point's `updated_at` (when its
 *    value last changed) or, for rows from before that column existed, its
 *    `time`. Daily aggregates such as steps keep one row per day at local
 *    midnight and are rewritten all day, so `time` alone would always read
 *    "00:00" no matter how often the total moved. Respects the metric's trusted
 *    source filter; a metric computed from another series (HR zones, HRV by
 *    context) reads that series instead.
 *  - `activity_type`: MAX(start_time) of the matching (non-deleted, current)
 *    activities; with a measure, the latest session that has measured items
 *    (under the item filter), so a session without the filtered exercise is
 *    not data.
 * Returns null when there is no matching data (e.g. a member on 0).
 */
const resolveLastDataTime = async (
  user: string,
  spec: ChallengeSpecFields,
  start: Date,
  end: Date,
): Promise<Date | null> => {
  if (spec.source_type === 'metric') {
    // Same routing as chart-data's queryMetricSource: zone2_weekly is an alias for zone-2 seconds.
    const pattern = spec.pattern === 'zone2_weekly' ? 'hr_zone_2_sec' : spec.pattern
    const metric = metricDerivedFrom(pattern) ?? pattern
    return metricLastChange(user, metric, start, end)
  }

  if (spec.source_type === 'activity_type' && spec.measure !== null) {
    return latestMeasuredStart(user, spec, spec.measure, start, end)
  }

  if (spec.source_type === 'activity_type') {
    const types = await expandActivityTypes(user, [spec.pattern])
    const result = await query<{ latest: Date | null }>(
      user,
      `SELECT MAX(start_time) AS latest
         FROM activities
        WHERE activity_type = ANY($1)
          AND deleted_at IS NULL
          AND superseded_by IS NULL
          AND start_time BETWEEN $2 AND $3`,
      [types, start.toISOString(), end.toISOString()],
    )
    return result.rows[0]?.latest ?? null
  }

  return null
}

/** A start value from before the window counts as contributing data, so `last_updated` looks at it too. */
const resolveImprovement = async (
  user: string,
  spec: ChallengeSpecFields,
  window: ImprovementWindow,
  now: Date,
): Promise<MemberSeries> => {
  const { end, start } = window
  const { breakdown, readings } = await loadImprovementReadings(user, spec, window, now)
  const [improvement, lastDataTime] = await Promise.all([
    scoreImprovement(user, spec, readings, {
      ...window,
      bucketSize: effectiveBucketSize(spec.bucket_size, start, end),
    }),
    spec.source_type === 'metric'
      ? resolveLastDataTime(user, spec, baselineSince(start), new Date(end.getTime() - 1))
      : (readings.at(-1)?.time ?? null),
  ])
  return {
    ...improvement,
    last_updated: lastDataTime?.toISOString() ?? null,
    ...(breakdown && { breakdown }),
  }
}

const knownZone = (timezone: string): string => (isKnownTimezone(timezone) ? timezone : 'UTC')

/** What a member is scored over: a hosted challenge, or a participation in one. */
export interface ScoredChallenge {
  end_ts: Date
  spec: ChallengeSpecFields
  start_ts: Date
  timezone: string
}

const assessmentWindow = ({ end_ts, spec, start_ts, timezone }: ScoredChallenge): AssessmentWindow => ({
  bucketSize: effectiveBucketSize(spec.bucket_size, start_ts, end_ts),
  end: end_ts,
  start: start_ts,
  tz: knownZone(timezone),
})

/** What a local member's stored standing is valid for; null for a challenge that is computed on every read. */
export const memberStamp = async (
  user: string,
  challenge: ScoredChallenge,
  now: Date,
): Promise<string | null> =>
  challenge.spec.scorecard
    ? assessmentStamp(user, challenge.spec.scorecard, assessmentWindow(challenge), now)
    : null

/** What a member can have got better at in a challenge scored by improvement, with their score. */
export const memberMilestoneRows = (
  user: string,
  challenge: ScoredChallenge,
  now: Date,
): Promise<MilestoneRows> => {
  const { spec } = challenge
  const window = assessmentWindow(challenge)
  return spec.scorecard
    ? resolveAssessmentMilestoneRows(user, spec.scorecard, window, now)
    : resolveImprovementMilestoneRows(user, spec, window, now)
}

/** What `memberMilestoneRows` is valid for, from a few aggregates. */
export const memberMilestoneStamp = (
  user: string,
  challenge: ScoredChallenge,
  now: Date,
): Promise<string> => {
  const { spec } = challenge
  const window = assessmentWindow(challenge)
  return spec.scorecard
    ? assessmentStamp(user, spec.scorecard, window, now)
    : improvementStamp(user, spec, window, now)
}

/** The member's own results on the challenge's tests; null for a challenge without a scorecard. */
export const memberOwnTests = async (
  user: string,
  challenge: ScoredChallenge,
  now: Date,
): Promise<ChallengeOwnTestArea[] | null> =>
  challenge.spec.scorecard
    ? resolveOwnTests(user, challenge.spec.scorecard, assessmentWindow(challenge), now)
    : null

/**
 * Resolve a member's series for a challenge window. `user` is the *local* user
 * whose data is being measured (the member, on this instance). Buckets follow
 * the challenge's `timezone` (UTC when unknown), not the member's, so every
 * member's days line up.
 */
export const resolveMemberSeries = async (
  user: string,
  spec: ChallengeSpecFields,
  start: Date,
  end: Date,
  timezone: string,
  now: Date = new Date(),
): Promise<MemberSeries> => {
  // `end` is exclusive but the queries below use an inclusive BETWEEN, and daily aggregates
  // sit at local midnight — exactly at `end` — so without this step back the day after the
  // challenge would count.
  const lastInstant = new Date(end.getTime() - 1)
  const tz = knownZone(timezone)
  if (spec.scorecard) {
    const window = assessmentWindow({ end_ts: end, spec, start_ts: start, timezone })
    return resolveAssessment(user, spec.scorecard, window, now)
  }
  if (spec.aggregation === 'pct_change') {
    return resolveImprovement(user, spec, { end, start, tz }, now)
  }
  if (spec.aggregation === 'change' || spec.source_type === 'scorecard') {
    return { baseline: null, buckets: [], current: null, last_updated: null, total: 0 }
  }
  const [{ buckets }, lastDataTime] = await Promise.all([
    getChartData(user, {
      activity_type_id: spec.activity_type_id ?? undefined,
      aggregation: spec.aggregation,
      bucket_size: effectiveBucketSize(spec.bucket_size, start, end),
      end: lastInstant.toISOString(),
      filter_field: spec.filter_field ?? undefined,
      filter_value: spec.filter_value ?? undefined,
      measure: spec.measure ?? undefined,
      pattern: spec.pattern ?? undefined,
      source_type: spec.source_type,
      start: start.toISOString(),
      tz,
    }),
    resolveLastDataTime(user, spec, start, lastInstant),
  ])

  // We never request breakdown series, so every bucket has a scalar `value`.
  const plain = buckets.flatMap((b) =>
    'value' in b ? [{ bucket_start: b.bucket_start, value: b.value }] : [],
  )
  const total = scoreBuckets(plain, spec.aggregation)
  return { buckets: plain, last_updated: lastDataTime?.toISOString() ?? null, total }
}
