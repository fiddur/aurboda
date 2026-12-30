/**
 * Challenge schemas — federated, cross-instance competitions.
 *
 * A *challenge* is hosted by one user and measures a single metric or activity
 * type over a date span. Members join — possibly from a
 * different Aurboda instance — and each contributes a bucketed series via a
 * capability data endpoint. Members are identified by their full public base
 * URL (the federation identity), and "same instance" is just the host reading a
 * member's data in-process instead of over HTTP.
 *
 * Challenges share the `/u/:username/:slug` public namespace with shared
 * dashboards; the public resolver returns a `type` discriminator.
 */

import { z } from 'zod'

import { activityMeasureSchema, recordMeasures } from './activity-measures.ts'
import { chartDataBucketSchema } from './chart-data.ts'
import {
  baseResponseSchema,
  dataFieldPathSchema,
  type MetricType,
  queryBooleanSchema,
  strengthScoreMetrics,
} from './common.ts'
import { httpUrlSchema } from './http-url.ts'
import {
  scorecardComputedAreaSchema,
  scorecardComputedRowSchema,
  type ScorecardDefinition,
  scorecardDefinitionSchema,
  type ScorecardRow,
} from './scorecard.ts'
import { shareVisibilitySchema } from './visibility.ts'

/** What a challenge measures: one built-in metric or activity type, or the tests of a scorecard. */
export const challengeSourceTypeSchema = z.enum(['metric', 'activity_type', 'scorecard']).meta({
  description:
    'Whether the challenge measures a metric, an activity type or the tests of a fitness scorecard (an assessment challenge)',
  id: 'ChallengeSourceType',
})

export type ChallengeSourceType = z.infer<typeof challengeSourceTypeSchema>

export const challengeAggregationSchema = z.enum(['sum', 'count', 'max', 'pct_change', 'change']).meta({
  description:
    "How a member's buckets are scored: `sum` or `count` of them, (with a measure) the best bucket as `max`, or by how much the member improved since their own start (`baseline`): `pct_change` in percent of it, `change` (a scorecard only) in points. With `pct_change` and `change` a bucket holds the change of the score in that bucket, so the buckets add up to the score as they do for `sum`",
  id: 'ChallengeAggregation',
})

export type ChallengeAggregation = z.infer<typeof challengeAggregationSchema>

/** The metrics an improvement in percent can be scored on. */
export const improvementMetrics = [
  ...strengthScoreMetrics,
  'vo2_max',
] as const satisfies readonly MetricType[]

export type ImprovementMetric = (typeof improvementMetrics)[number]

export const isImprovementMetric = (metric: string): metric is ImprovementMetric =>
  (improvementMetrics as readonly string[]).includes(metric)

/** The item path of the one exercise an improvement on a record is scored on. */
export const IMPROVEMENT_EXERCISE_FIELD = 'sets.exercise'

/** How long before the start of a challenge a member's start value may be from. */
export const IMPROVEMENT_BASELINE_DAYS = 90

interface ImprovementSource {
  filter_field?: string | null
  filter_value?: string | null
  measure?: string | null
  pattern: string
  source_type: ChallengeSourceType
}

/** Whether `pct_change` can score this source: a strength score, VO2 max, or a record on one exercise. */
export const canScoreImprovement = (spec: ImprovementSource): boolean =>
  spec.source_type === 'metric'
    ? isImprovementMetric(spec.pattern)
    : (recordMeasures as readonly unknown[]).includes(spec.measure) &&
      spec.filter_field === IMPROVEMENT_EXERCISE_FIELD &&
      !!spec.filter_value

/**
 * Chart bucket granularity the creator picks. `auto` adapts to the challenge window
 * (fine buckets for short challenges, coarse for long ones); a fixed coarser size can
 * be chosen for very long challenges where coarse points are preferred.
 */
export const challengeBucketSizeSchema = z.enum(['auto', '1d', '1w', '1M']).meta({
  description: 'Chart bucket granularity: "auto" adapts to the window, or a fixed coarser size',
  id: 'ChallengeBucketSize',
})

export type ChallengeBucketSizeChoice = z.infer<typeof challengeBucketSizeSchema>

/**
 * Shared by `ChallengeStanding.last_updated` and `ChallengeDataResponse.last_updated`
 * (one member's own report of the same value), so the two cannot drift.
 */
const lastUpdatedDescription =
  "When this member's contributing data last changed: the newest point's value-change time (daily aggregates like steps are rewritten in place all day), falling back to the point's own timestamp for data stored before that was tracked. A metric worked out from another series, such as time in a heart rate zone, goes by that series' newest reading. Null if they have no data yet"

const baselineDescription =
  "With aggregation pct_change or change: the value the improvement is measured from, in the measured value's own unit. For pct_change the latest reading (a metric) or best record (an exercise) in the 90 days before the start, or else the level at the end of the first day after the start that has one; for change the mean of the start points over each area's tests and then over the areas, an untested one as 0. Null while the member has none: they have no score yet and rank last"

const currentDescription =
  "With aggregation pct_change or change: the value now, in the measured value's own unit: the latest reading, the best record so far, or for change baseline + total. Null without a baseline"

const breakdownPointsSchema = z.number().nullable()

export const challengeBreakdownItemSchema = z
  .object({
    baseline: breakdownPointsSchema.meta({
      description:
        'Points at the start: at start_ts, or else at the end of the first day in the challenge with a result; null while there is none',
    }),
    current: breakdownPointsSchema.meta({ description: 'Points now; null without a result' }),
    id: z
      .string()
      .meta({ description: "The id of a test (row) of the challenge's scorecard, or a muscle group" }),
  })
  .meta({
    description: 'What a member has on one test or muscle group, in points and never as the result itself',
    id: 'ChallengeBreakdownItem',
  })

export type ChallengeBreakdownItem = z.infer<typeof challengeBreakdownItemSchema>

const breakdownSchema = z.array(challengeBreakdownItemSchema).optional().meta({
  description:
    "What the score is made of, for a comparison test by test: the tests of an assessment challenge's scorecard, or the muscle groups of an improvement challenge on the overall strength_score. Absent for other challenges and from servers that predate it",
})

/**
 * Concrete bucket size the race chart is actually rendered with, resolved from
 * `bucket_size` + the challenge window.
 */
export const challengeEffectiveBucketSizeSchema = z.enum(['5m', '15m', '1h', '1d', '1w', '1M']).meta({
  description: 'Resolved chart bucket size (from bucket_size + window) the race chart is rendered with',
  id: 'ChallengeEffectiveBucketSize',
})

export type ChallengeEffectiveBucketSize = z.infer<typeof challengeEffectiveBucketSizeSchema>

export const CHALLENGE_SCORECARD_PATTERN = 'scorecard'
export const CHALLENGE_SCORECARD_UNIT = 'points'
export const CHALLENGE_SCORECARD_MAX_TESTS = 60

const testsOf = ({ areas }: ScorecardDefinition): ScorecardRow[] => areas.flatMap((area) => area.rows)

export const challengeSpecSchema = z
  .object({
    activity_type_id: z
      .string()
      .uuid()
      .optional()
      .meta({ description: 'Reserved for future use; v1 measurement is driven entirely by `pattern`' }),
    aggregation: challengeAggregationSchema,
    bucket_size: challengeBucketSizeSchema.default('auto'),
    filter_field: dataFieldPathSchema.optional().meta({
      description: 'With measure: an item path (sets.exercise) whose items are measured',
    }),
    filter_value: z.string().min(1).optional().meta({
      description:
        'With filter_field: the item value to keep (compared trimmed, case-insensitively), e.g. Push-ups',
    }),
    measure: activityMeasureSchema.optional().meta({
      description:
        "For an activity_type source with list items (strength sets): score this measure of each session instead of its duration — e.g. total_reps summed for most push-ups in a month, max_reps with aggregation max for the most push-ups in one set. A member's instance must know the measure to join.",
    }),
    pattern: z.string().min(1).meta({
      description:
        'Metric name, or activity-type name/regex — what is measured; `scorecard` for a scorecard source',
    }),
    scorecard: scorecardDefinitionSchema.optional().meta({
      description: `With source_type scorecard: the scorecard every member is scored on, a copy kept in the challenge, with at least one test with a reference and at most ${CHALLENGE_SCORECARD_MAX_TESTS} tests. Its tests can not read a custom metric or an exercise given by name, which other servers do not have`,
    }),
    source_type: challengeSourceTypeSchema,
    unit: z.string().min(1).meta({
      description:
        'Display unit of the score (e.g. "steps", "hours", "reps"); "%" for pct_change, "points" for change',
    }),
  })
  .refine((spec) => spec.measure === undefined || spec.source_type === 'activity_type', {
    message: 'measure applies to activity_type sources only',
    path: ['measure'],
  })
  .refine((spec) => spec.measure !== undefined || spec.aggregation !== 'max', {
    message: 'aggregation max needs a measure',
    path: ['aggregation'],
  })
  .refine((spec) => (spec.filter_field === undefined) === (spec.filter_value === undefined), {
    message: 'filter_field and filter_value must be given together',
    path: ['filter_value'],
  })
  .refine((spec) => spec.filter_field === undefined || spec.measure !== undefined, {
    message: 'a filter needs a measure',
    path: ['filter_field'],
  })
  .refine(
    (spec) => spec.aggregation !== 'pct_change' || spec.source_type !== 'metric' || canScoreImprovement(spec),
    {
      message: 'Improvement can be scored for the strength scores and VO2 max only',
      path: ['pattern'],
    },
  )
  .refine(
    (spec) => spec.aggregation !== 'pct_change' || spec.source_type === 'metric' || canScoreImprovement(spec),
    {
      message:
        'Improvement on an activity needs one exercise and a record to beat: best e1RM, max weight, longest hold or most reps in a set',
      path: ['measure'],
    },
  )
  .refine((spec) => spec.aggregation !== 'pct_change' || spec.unit === '%', {
    message: 'The unit of an improvement is %',
    path: ['unit'],
  })
  .refine((spec) => (spec.source_type === 'scorecard') === (spec.aggregation === 'change'), {
    message: 'A scorecard is scored with aggregation change, and only a scorecard is',
    path: ['aggregation'],
  })
  .refine((spec) => (spec.source_type === 'scorecard') === (spec.scorecard !== undefined), {
    message: 'Give the scorecard for source_type scorecard, and only then',
    path: ['scorecard'],
  })
  .refine(
    (spec) =>
      spec.source_type !== 'scorecard' ||
      (spec.pattern === CHALLENGE_SCORECARD_PATTERN && spec.unit === CHALLENGE_SCORECARD_UNIT),
    {
      message: 'An assessment challenge has the pattern scorecard and the unit points',
      path: ['unit'],
    },
  )
  .refine((spec) => !spec.scorecard || testsOf(spec.scorecard).some((row) => row.reference), {
    message: 'The scorecard needs a test with a level that gives 100 points',
    path: ['scorecard'],
  })
  .refine((spec) => !spec.scorecard || testsOf(spec.scorecard).length <= CHALLENGE_SCORECARD_MAX_TESTS, {
    message: `The scorecard can have at most ${CHALLENGE_SCORECARD_MAX_TESTS} tests`,
    path: ['scorecard'],
  })
  .meta({
    description:
      'What a challenge measures and how it is scored. `source_type: scorecard` with `aggregation: change`, `pattern: scorecard`, unit `points` and a `scorecard` scores the points gained on its tests. `aggregation: pct_change` (unit `%`) scores improvement in percent and is for strength_score, strength_score_<group>, vo2_max, or an activity type with a record measure (e1rm, max_weight, max_time, max_reps) and filter_field `sets.exercise`',
    id: 'ChallengeSpec',
  })

export type ChallengeSpec = z.infer<typeof challengeSpecSchema>

export const challengeNameSchema = z.string().min(1).max(120).meta({ description: 'Challenge name' })

/**
 * Whether the host's instance publishes the final standings to the host's feed
 * when the challenge window closes (see `ChallengeResult`). Defaults on; the
 * host can switch it off per challenge.
 */
export const announceWinnerSchema = z.boolean().meta({
  description:
    'Publish the final standings (winner tagged) to the host feed when the challenge ends. Defaults to true.',
})

const announceUpdatesSchema = z.boolean().meta({
  description:
    "Post in the challenge's comment thread, for its participants, when you improve on a test, a muscle group or the one measure: at most one post a day. Only for a challenge scored by improvement (aggregation pct_change or change); it stays off for the others. Off unless given",
})

const announcesUpdatesSchema = z.boolean().default(false).meta({
  description:
    "Whether your improvements are posted in the challenge's comment thread; always false for a challenge that is not scored by improvement",
})

export const challengeSchema = z
  .object({
    announce_updates: announcesUpdatesSchema,
    announce_winner: announceWinnerSchema.default(true),
    announcement_pending: z.boolean().default(false).meta({
      description:
        'Whether the completion announcement can still happen: not yet made or skipped, and the challenge either has not ended or ended within the announce window (3 days). The web shows the "Announce winner" toggle only while this is true.',
    }),
    banner_url: z.string().nullable().optional().meta({
      description:
        'Absolute URL of the host-set banner image (1200×630 WebP), versioned by a query parameter; null when none is set',
    }),
    created_at: z.string().meta({ description: 'Creation timestamp (ISO 8601)' }),
    end_ts: z.string().meta({ description: 'End instant, exclusive (ISO 8601)' }),
    id: z.string().uuid().meta({ description: 'Challenge ID' }),
    name: challengeNameSchema,
    result_published_at: z.string().nullable().optional().meta({
      description:
        'When the final standings were announced to the feed (or the announcement was deliberately skipped); null while still pending',
    }),
    share_url: z.string().meta({ description: 'Absolute URL of the challenge' }),
    slug: z.string().meta({ description: 'URL-safe public slug' }),
    spec: challengeSpecSchema,
    start_ts: z.string().meta({ description: 'Start instant, inclusive (ISO 8601)' }),
    timezone: z.string().meta({ description: 'IANA timezone the date range was chosen in' }),
    updated_at: z.string().meta({ description: 'Last update timestamp (ISO 8601)' }),
    visibility: shareVisibilitySchema.meta({
      description: 'public → listed on the public profile; unlisted → reachable only by its link',
    }),
  })
  .meta({ id: 'Challenge' })

export type Challenge = z.infer<typeof challengeSchema>

export const createChallengeBodySchema = z
  .object({
    announce_updates: announceUpdatesSchema.optional(),
    announce_winner: announceWinnerSchema.default(true),
    end_ts: z.iso.datetime().meta({ description: 'End instant, exclusive (ISO 8601)' }),
    name: challengeNameSchema,
    spec: challengeSpecSchema,
    start_ts: z.iso.datetime().meta({ description: 'Start instant, inclusive (ISO 8601)' }),
    timezone: z.string().min(1).meta({ description: 'IANA timezone the date range was chosen in' }),
    visibility: shareVisibilitySchema
      .default('unlisted')
      .meta({ description: 'public → listed on the public profile; unlisted (default) → link-only' }),
  })
  .meta({ id: 'CreateChallengeBody' })

export type CreateChallengeBody = z.infer<typeof createChallengeBodySchema>

export const updateChallengeBodySchema = z
  .object({
    announce_updates: announceUpdatesSchema.optional(),
    announce_winner: announceWinnerSchema.optional(),
    end_ts: z.iso.datetime().optional(),
    name: challengeNameSchema.optional(),
    spec: challengeSpecSchema.optional(),
    start_ts: z.iso.datetime().optional(),
    timezone: z.string().min(1).optional(),
    visibility: shareVisibilitySchema
      .optional()
      .meta({ description: 'public → listed on the public profile; unlisted → link-only' }),
  })
  .meta({ id: 'UpdateChallengeBody' })

export type UpdateChallengeBody = z.infer<typeof updateChallengeBodySchema>

export const challengeResponseSchema = baseResponseSchema
  .extend({ challenge: challengeSchema.optional() })
  .meta({ id: 'ChallengeResponse' })

export type ChallengeResponse = z.infer<typeof challengeResponseSchema>

export const challengesResponseSchema = baseResponseSchema
  .extend({ challenges: z.array(challengeSchema) })
  .meta({ id: 'ChallengesResponse' })

export type ChallengesResponse = z.infer<typeof challengesResponseSchema>

/** A member as listed publicly (no secret data-endpoint URL). */
export const challengeMemberSchema = z
  .object({
    display_name: z.string().meta({ description: 'Member display name' }),
    identity_base_url: z.string().meta({ description: 'Member public profile base URL' }),
  })
  .meta({ id: 'ChallengeMember' })

export type ChallengeMember = z.infer<typeof challengeMemberSchema>

export const challengeStandingSchema = z
  .object({
    baseline: z.number().nullable().optional().meta({ description: baselineDescription }),
    breakdown: breakdownSchema,
    buckets: z.array(chartDataBucketSchema).meta({
      description:
        'Per-bucket values over the window; for pct_change and change the change of the score in each bucket',
    }),
    current: z.number().nullable().optional().meta({ description: currentDescription }),
    display_name: z.string(),
    identity_base_url: z.string(),
    join_order: z.number().int().min(0).optional().meta({
      description:
        "The member's place in joining order (0 for the first to join, withdrawn members included); it does not change as places change (only when the host removes an earlier member), so clients colour a member by it rather than by leaderboard position. Absent from hosts that predate it.",
    }),
    last_updated: z.string().nullable().meta({ description: lastUpdatedDescription }),
    stale: z.boolean().meta({
      description:
        'True if the latest fetch failed: a remote member shows last-known data, a member on the host itself shows none',
    }),
    status: z.enum(['active', 'withdrawn']),
    total: z.number().meta({
      description:
        'The score over the window: the cumulative total, the best bucket for a max challenge, the improvement in percent for pct_change, or the points gained for change (0 without a baseline, which is no score)',
    }),
  })
  .meta({ id: 'ChallengeStanding' })

export type ChallengeStanding = z.infer<typeof challengeStandingSchema>

export const challengeStandingsResponseSchema = baseResponseSchema
  .extend({
    effective_bucket_size: challengeEffectiveBucketSizeSchema.optional().meta({
      description:
        "The bucket size the members' series were aggregated with, so a client can plot bucket ends without inferring the size from the data",
    }),
    members: z.array(challengeStandingSchema).optional(),
  })
  .meta({ id: 'ChallengeStandingsResponse' })

export type ChallengeStandingsResponse = z.infer<typeof challengeStandingsResponseSchema>

export const challengeStandingsQuerySchema = z
  .object({
    refresh: queryBooleanSchema.optional().meta({
      description: 'Fetch every remote member again instead of using the cache (`1` or `true`)',
    }),
  })
  .meta({ id: 'ChallengeStandingsQuery' })

export type ChallengeStandingsQuery = z.infer<typeof challengeStandingsQuerySchema>

export const challengeBannerUploadBodySchema = z
  .object({
    banner: z.string().meta({ description: 'The picture file', format: 'binary' }),
  })
  .meta({ description: 'A banner picture for a hosted challenge', id: 'ChallengeBannerUploadBody' })

export const challengeResultEntrySchema = z
  .object({
    display_name: z
      .string()
      .meta({ description: 'Member display name at the time the result was published' }),
    identity_base_url: z
      .string()
      .meta({ description: 'Member public profile base URL (federation identity)' }),
    rank: z.number().int().min(1).meta({
      description: 'Competition rank (members with equal totals share a rank, e.g. 1, 1, 3)',
    }),
    total: z.number().meta({ description: 'Final score over the window' }),
  })
  .meta({ id: 'ChallengeResultEntry' })

export type ChallengeResultEntry = z.infer<typeof challengeResultEntrySchema>

/**
 * The final standings of a finished challenge, as snapshotted into the host's
 * completion post: the podium (every member ranked 1–3; a tie for first means
 * several winners) plus how many members competed. Rank-1 entries are the
 * winners, who get a `Mention` in the federated Note.
 */
export const challengeResultSchema = z
  .object({
    aggregation: challengeAggregationSchema.optional().meta({
      description:
        'How the totals were scored, so pct_change can be written as `+14.2%` and change as `+4.2 points`; absent on older posts',
    }),
    member_count: z
      .number()
      .int()
      .min(0)
      .meta({ description: 'Active members the result was computed over' }),
    podium: z
      .array(challengeResultEntrySchema)
      .max(10)
      .meta({ description: 'Members ranked 1–3 in rank order (rank 1 = the winner(s))' }),
    unit: z.string().meta({ description: 'Display unit of the totals (the challenge spec unit)' }),
  })
  .meta({ id: 'ChallengeResult' })

export type ChallengeResult = z.infer<typeof challengeResultSchema>

/** Body a joining instance POSTs back to the host to register a member. */
export const registerChallengeMemberBodySchema = z
  .object({
    data_endpoint_url: httpUrlSchema.meta({ description: "URL of the member's capability data endpoint" }),
    display_name: z.string().min(1).max(120),
    identity_base_url: httpUrlSchema.meta({ description: 'Member public profile base URL' }),
    join_token: z.string().min(1).meta({ description: 'Token from the challenge spec, proving spec fetch' }),
  })
  .meta({ id: 'RegisterChallengeMemberBody' })

export type RegisterChallengeMemberBody = z.infer<typeof registerChallengeMemberBodySchema>

export const publicChallengeSchema = z
  .object({
    banner_url: z.string().nullable().optional().meta({
      description:
        'Absolute URL of the host-set banner image (1200×630 WebP), versioned by a query parameter; null when none is set',
    }),
    effective_bucket_size: challengeEffectiveBucketSizeSchema.optional().meta({
      description:
        'Concrete bucket size the race chart is rendered with (resolved from spec.bucket_size + window). ' +
        'Optional for cross-version federation: only the viewing frontend reads it (falling back to a ' +
        'default), so a joiner parsing an older host that omits it can still join.',
    }),
    end_ts: z.string(),
    host_identity: z.string().meta({ description: 'Host public profile base URL' }),
    join_token: z.string().meta({ description: 'Token a joining instance presents when registering' }),
    members: z.array(challengeMemberSchema),
    name: challengeNameSchema,
    profile_url: z.string(),
    share_url: z.string(),
    spec: challengeSpecSchema,
    start_ts: z.string(),
    timezone: z.string(),
    visibility: shareVisibilitySchema,
  })
  .meta({ id: 'PublicChallenge' })

export type PublicChallenge = z.infer<typeof publicChallengeSchema>

export const publicChallengeResponseSchema = baseResponseSchema
  .extend({
    challenge: publicChallengeSchema.optional(),
    type: z.literal('challenge').optional().meta({ description: 'Resource type discriminator' }),
  })
  .meta({ id: 'PublicChallengeResponse' })

export type PublicChallengeResponse = z.infer<typeof publicChallengeResponseSchema>

export const challengeDataResponseSchema = baseResponseSchema
  .extend({
    aggregation: challengeAggregationSchema.optional().meta({
      description: 'How this instance scored the series; echoed so the host can verify both sides agree',
    }),
    baseline: z.number().nullable().optional().meta({ description: baselineDescription }),
    breakdown: breakdownSchema,
    buckets: z.array(chartDataBucketSchema).optional(),
    current: z.number().nullable().optional().meta({ description: currentDescription }),
    display_name: z.string().optional(),
    filter_field: dataFieldPathSchema
      .optional()
      .meta({ description: 'The item filter this instance applied' }),
    filter_value: z.string().optional(),
    last_updated: z.string().nullable().optional().meta({ description: lastUpdatedDescription }),
    measure: activityMeasureSchema.optional().meta({
      description:
        "The measure this instance scored; a host refuses a member whose instance does not echo the challenge's measure, so an instance too old to know it cannot report hours as reps",
    }),
    source_type: challengeSourceTypeSchema.optional().meta({
      description:
        "What this instance measured; a host refuses a member whose instance does not echo an assessment challenge's scorecard",
    }),
    total: z.number().optional().meta({
      description:
        'The score: the buckets summed or counted, the best bucket for max, the improvement in percent for pct_change, or the points gained for change',
    }),
    unit: z.string().optional(),
  })
  .meta({ id: 'ChallengeDataResponse' })

export type ChallengeDataResponse = z.infer<typeof challengeDataResponseSchema>

export const challengeParticipationSchema = z
  .object({
    announce_updates: announcesUpdatesSchema,
    challenge_url: z.string().meta({ description: 'Absolute URL of the joined challenge' }),
    created_at: z.string(),
    end_ts: z.string(),
    host_identity: z.string(),
    id: z.string().uuid(),
    name: challengeNameSchema,
    spec: challengeSpecSchema,
    start_ts: z.string(),
    status: z.enum(['active', 'withdrawn']),
    timezone: z.string(),
  })
  .meta({ id: 'ChallengeParticipation' })

export type ChallengeParticipation = z.infer<typeof challengeParticipationSchema>

export const challengeParticipationsResponseSchema = baseResponseSchema
  .extend({ participations: z.array(challengeParticipationSchema) })
  .meta({ id: 'ChallengeParticipationsResponse' })

export type ChallengeParticipationsResponse = z.infer<typeof challengeParticipationsResponseSchema>

export const challengeParticipationResponseSchema = baseResponseSchema
  .extend({ participation: challengeParticipationSchema.optional() })
  .meta({ id: 'ChallengeParticipationResponse' })

export type ChallengeParticipationResponse = z.infer<typeof challengeParticipationResponseSchema>

export const joinedChallengeResponseSchema = baseResponseSchema
  .extend({
    challenge: publicChallengeSchema.optional().meta({
      description: "The challenge as its host's page shows it; absent when the host could not be read",
    }),
    host_page_url: z.string().optional().meta({ description: "The challenge's page on its host" }),
    participation: challengeParticipationSchema.optional(),
    standings: z.array(challengeStandingSchema).optional().meta({
      description: "The host's current standings; absent when the host could not be read",
    }),
  })
  .meta({
    description: 'A challenge the user joined, for the page on their own server',
    id: 'JoinedChallengeResponse',
  })

export type JoinedChallengeResponse = z.infer<typeof joinedChallengeResponseSchema>

export const challengeMembersResponseSchema = baseResponseSchema
  .extend({
    members: z.array(
      challengeMemberSchema.extend({ id: z.string().uuid(), status: z.enum(['active', 'withdrawn']) }),
    ),
  })
  .meta({ id: 'ChallengeMembersResponse' })

export type ChallengeMembersResponse = z.infer<typeof challengeMembersResponseSchema>

/** Body for joining a challenge by its URL (on the joining user's own instance). */
export const joinChallengeBodySchema = z
  .object({
    announce_updates: announceUpdatesSchema.optional(),
    challenge_url: httpUrlSchema.meta({ description: 'Absolute URL of the challenge to join' }),
  })
  .meta({ id: 'JoinChallengeBody' })

export type JoinChallengeBody = z.infer<typeof joinChallengeBodySchema>

export const updateChallengeParticipationBodySchema = z
  .object({ announce_updates: announceUpdatesSchema })
  .meta({
    description: 'What a member can change about their own part in a joined challenge',
    id: 'UpdateChallengeParticipationBody',
  })

export type UpdateChallengeParticipationBody = z.infer<typeof updateChallengeParticipationBodySchema>

export const updateChallengeToolSchema = z
  .object({
    id: z.string().uuid().optional().meta({ description: 'A challenge you host, by its ID' }),
    participation_id: z.string().uuid().optional().meta({
      description:
        'A challenge you joined, by its participation ID from list_challenges (kind joined); takes only announce_updates',
    }),
    ...updateChallengeBodySchema.shape,
  })
  .meta({ description: 'Input for changing a challenge over MCP', id: 'UpdateChallengeToolInput' })

export const challengePreviewQuerySchema = z
  .object({
    challenge_url: httpUrlSchema.meta({ description: 'Absolute URL of the challenge to preview' }),
  })
  .meta({ id: 'ChallengePreviewQuery' })

export type ChallengePreviewQuery = z.infer<typeof challengePreviewQuerySchema>

export const challengeOwnTestRowSchema = scorecardComputedRowSchema
  .extend({
    current_points: z.number().optional().meta({
      description:
        'The points the test has in the challenge now; absent without a result. A result does not expire inside a challenge, and the best or latest one counts from the start value on, so it can differ from `points`',
    }),
    start_points: z.number().optional().meta({ description: 'The points the change is measured from' }),
  })
  .meta({
    description: "One of the caller's own tests in an assessment challenge",
    id: 'ChallengeOwnTestRow',
  })

export type ChallengeOwnTestRow = z.infer<typeof challengeOwnTestRowSchema>

export const challengeOwnTestAreaSchema = scorecardComputedAreaSchema
  .extend({ rows: z.array(challengeOwnTestRowSchema) })
  .meta({ id: 'ChallengeOwnTestArea' })

export type ChallengeOwnTestArea = z.infer<typeof challengeOwnTestAreaSchema>

export const challengeOwnTestsResponseSchema = baseResponseSchema
  .extend({
    areas: z.array(challengeOwnTestAreaSchema).optional().meta({
      description:
        "The areas of the challenge's scorecard, with the caller's own results: only the caller is ever shown them",
    }),
  })
  .meta({ id: 'ChallengeOwnTestsResponse' })

export type ChallengeOwnTestsResponse = z.infer<typeof challengeOwnTestsResponseSchema>

export const challengeListKinds = ['hosted', 'joined', 'open'] as const

export type ChallengeListKind = (typeof challengeListKinds)[number]

export const listChallengesToolSchema = z
  .object({
    kind: z.enum(challengeListKinds).optional().meta({
      description:
        'hosted (default): those you host; joined: those you joined; open: those of people you follow that you have not joined',
    }),
  })
  .meta({ description: 'Input for listing challenges over MCP', id: 'ListChallengesToolInput' })

export const challengeViews = ['challenge', 'standings', 'members', 'own_tests'] as const

export type ChallengeView = (typeof challengeViews)[number]

export const getChallengeToolSchema = z
  .object({
    challenge_url: challengePreviewQuerySchema.shape.challenge_url.optional().meta({
      description:
        'Any challenge, by its absolute URL, without joining it; with view own_tests one you host or have joined',
    }),
    id: z.string().uuid().optional().meta({ description: 'A challenge you host, by its ID' }),
    participation_id: z.string().uuid().optional().meta({
      description: 'A challenge you joined, by its participation ID from list_challenges (kind joined)',
    }),
    refresh: challengeStandingsQuerySchema.shape.refresh.meta({
      description: 'Only for the standings view: fetch every remote member again instead of using the cache',
    }),
    view: z.enum(challengeViews).optional().meta({
      description:
        'With id: the challenge itself (default), its standings or its members. With challenge_url: own_tests, your own results on the tests of an assessment challenge',
    }),
  })
  .meta({ description: 'Input for reading one challenge over MCP', id: 'GetChallengeToolInput' })

export const challengePreviewSchema = z
  .object({
    end_ts: z.string().meta({ description: 'End instant, exclusive (ISO 8601)' }),
    host_handle: z.string().meta({ description: 'The host handle, e.g. `@alice@aurboda.net`' }),
    host_identity: z.string().meta({
      description:
        "The host's identity URL (`<instance>/u/<username>`), as in `ChallengeParticipation.host_identity`",
    }),
    name: challengeNameSchema,
    share_url: z.string().meta({ description: "The challenge's public URL — the join-by-URL target" }),
    spec: challengeSpecSchema,
    start_ts: z.string().meta({ description: 'Start instant, inclusive (ISO 8601)' }),
    timezone: z.string().meta({ description: 'IANA timezone the date range was chosen in' }),
    visibility: shareVisibilitySchema.optional().meta({
      description:
        "Whether the challenge is listed on the host's profile (public) or reachable only by its link (unlisted); absent when its host does not say",
    }),
  })
  .meta({
    description: 'What joining a challenge by its URL would join, read from its host without joining',
    id: 'ChallengePreview',
  })

export type ChallengePreview = z.infer<typeof challengePreviewSchema>

export const challengePreviewResponseSchema = baseResponseSchema
  .extend({ challenge: challengePreviewSchema.optional() })
  .meta({ id: 'ChallengePreviewResponse' })

export type ChallengePreviewResponse = z.infer<typeof challengePreviewResponseSchema>

export const discoveredChallengeSchema = z
  .object({
    end_ts: z.string().meta({ description: 'End instant, exclusive (ISO 8601)' }),
    host_actor_uri: z
      .string()
      .meta({ description: "The host's ActivityPub actor URI — the followee this came from" }),
    host_display_name: z
      .string()
      .nullable()
      .meta({ description: "The host's display name as cached from their actor, if known" }),
    host_handle: z
      .string()
      .nullable()
      .meta({ description: 'The host handle, e.g. `@alice@aurboda.net`, if known' }),
    host_identity: z.string().meta({
      description:
        "The host's identity URL (`<instance>/u/<username>`), as in `ChallengeParticipation.host_identity`",
    }),
    name: challengeNameSchema,
    share_url: z.string().meta({ description: "The challenge's public URL — the join-by-URL target" }),
    spec: challengeSpecSchema,
    start_ts: z.string().meta({ description: 'Start instant, inclusive (ISO 8601)' }),
    status: z.enum(['ongoing', 'upcoming']).meta({
      description: 'Whether the window is already running or starts later; ended challenges are never listed',
    }),
    timezone: z.string().meta({ description: 'IANA timezone the date range was chosen in' }),
  })
  .meta({
    description: 'A public challenge hosted by someone the user follows that the user has not joined',
    id: 'DiscoveredChallenge',
  })

export type DiscoveredChallenge = z.infer<typeof discoveredChallengeSchema>

export const discoverChallengesResponseSchema = baseResponseSchema
  .extend({
    challenges: z.array(discoveredChallengeSchema).meta({
      description: 'Ongoing challenges first (soonest to end), then upcoming ones (soonest to start)',
    }),
    peers_unreachable: z.number().int().nonnegative().meta({
      description:
        'Followed Aurboda instances that could not be listed this time; their challenges may be missing from the list',
    }),
  })
  .meta({ id: 'DiscoverChallengesResponse' })

export type DiscoverChallengesResponse = z.infer<typeof discoverChallengesResponseSchema>

export const wellKnownAurbodaSchema = z
  .object({
    api_base: z.string().meta({ description: 'Absolute base URL of this instance API' }),
    federation: z.boolean().meta({ description: 'Whether this instance supports federation' }),
    product: z.literal('aurboda'),
    version: z.string().meta({ description: 'Instance build/version identifier' }),
  })
  .meta({ id: 'WellKnownAurboda' })

export type WellKnownAurboda = z.infer<typeof wellKnownAurbodaSchema>

/** QuantPub discovery document (FEP §4, `/.well-known/quantpub`). */
export const wellKnownQuantpubSchema = z
  .object({
    apiBase: z
      .string()
      .meta({ description: 'Absolute base URL under which the structured-post and series endpoints live' }),
    challenges: z
      .boolean()
      .optional()
      .meta({ description: 'Whether this implementation serves and accepts QuantPub Challenges endpoints' }),
    product: z.string().meta({ description: 'Free-form implementation identity' }),
    quantpub: z.string().meta({ description: 'QuantPub spec version implemented' }),
    version: z.string().meta({ description: 'Implementation build/version identifier' }),
  })
  .meta({ id: 'WellKnownQuantpub' })

export type WellKnownQuantpub = z.infer<typeof wellKnownQuantpubSchema>
