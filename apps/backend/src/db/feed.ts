import type {
  ArticleContent,
  ChallengeShare,
  DashboardShare,
  ExerciseShare,
  FeedPostKind,
  FeedPostVisibility,
  FeedVisibility,
  PostMention,
} from '@aurboda/api-spec'

/**
 * Posts live in the user's own database. Each records the explicit metric
 * selection that bounds what leaves the instance: `included_metrics` (scalar
 * summaries) and `series_metrics` (high-resolution opt-in). The latter is the
 * authorization set the public `/series` endpoint checks against.
 *
 * `activity_id` is a soft reference (no FK): activities are soft-deleted and the
 * series lookup re-checks `deleted_at`, so a removed activity simply stops
 * resolving rather than cascading a delete.
 */
import type { AutoshareCandidate } from './autoshare-rules.ts'
import type { FeedQuoteAuthorizationRecord } from './feed-quotes.ts'
import type { Queryable } from './pool.ts'

import { UUID_RE } from '../utils.ts'
import { query } from './connection.ts'

export interface FeedPostRecord {
  id: string
  /** `activity` (shares an activity) or `article` (long-form prose + chart blocks). */
  kind: FeedPostKind
  activity_id: string | null
  included_metrics: string[]
  series_metrics: string[]
  visibility: FeedPostVisibility
  include_map: boolean
  include_chart: boolean
  include_exercises: boolean
  /** Share each exercise's trend; effective only with `include_exercises`. */
  include_exercise_trends: boolean
  /** Stored article payload (title + default window + blocks); null for `activity` posts. */
  article: ArticleContent | null
  /** Stored challenge link payload (name + canonical URL); null unless kind = 'challenge'. */
  challenge: ChallengeShare | null
  /** Stored exercise share pointer (type, item path, value, opt-ins); null unless kind = 'exercise'. */
  exercise: ExerciseShare | null
  /** Stored dashboard period and config snapshot; null unless kind = 'dashboard'. */
  dashboard: DashboardShare | null
  /** The author's personal message (plain text), or null when none was shared. */
  message: string | null
  /** The replied-to object id; null unless kind = 'reply'. */
  in_reply_to_uri: string | null
  /** The replied-to post author's actor URI; null unless kind = 'reply'. */
  in_reply_to_actor_uri: string | null
  /** The replied-to author's `@user@host` at reply time (names the `Mention`). */
  in_reply_to_handle: string | null
  /** The auto-share rule that created this post (#903), or null for manual posts. */
  autoshare_rule_id: string | null
  /** The object id of the challenge whose thread this post is in; null for most posts. */
  challenge_uri: string | null
  tags: string[]
  /** The accounts an activity share mentions (absent in hand-built records: none). */
  mentions?: PostMention[]
  /** The connected app that made the post (its OAuth client id); null or absent for any other. Never public. */
  app_client_id?: string | null
  /** Unguessable capability token for `followers`-only image URLs (see schema). */
  image_token: string
  created_at: Date
  updated_at: Date
}

export interface FeedPostInput {
  activity_id: string | null
  included_metrics: string[]
  series_metrics: string[]
  visibility: FeedVisibility
  include_map: boolean
  include_chart: boolean
  /** Omitted stores false. */
  include_exercises?: boolean
  include_exercise_trends?: boolean
  /** The author's personal message; omitted/undefined stores NULL. */
  message?: string | null
  /** The auto-share rule creating this post (#903); omitted for manual shares. */
  autoshare_rule_id?: string | null
  /** Normalised hashtags; omitted stores none. */
  tags?: string[]
  /** The accounts the share mentions; omitted stores none (an auto-share never mentions anyone). */
  mentions?: PostMention[]
}

/** Input for creating an `article` post (no activity anchor / shared metrics). */
export interface ArticlePostInput {
  visibility: FeedVisibility
  article: ArticleContent
  tags?: string[]
  /** The handles typed in its prose that resolved; omitted stores none. */
  mentions?: PostMention[]
}

export interface ChallengePostInput {
  visibility: FeedVisibility
  challenge: ChallengeShare
  /** The author's personal note (markdown); omitted/undefined stores NULL. */
  message?: string | null
  /** Attach the rendered standings race chart (`standings.png`); omitted stores false. */
  include_chart?: boolean
  tags?: string[]
  /** The hosted challenge's object id, when the post enters its thread. */
  challenge_uri?: string | null
}

export interface ExercisePostInput {
  visibility: FeedVisibility
  exercise: ExerciseShare
  /** The author's personal note (markdown); omitted/undefined stores NULL. */
  message?: string | null
  /** Attach the rendered trend image (`trend.png`); omitted stores false. */
  include_chart?: boolean
  tags?: string[]
}

export interface DashboardPostInput {
  visibility: FeedVisibility
  dashboard: DashboardShare
  /** The author's personal note (markdown); omitted/undefined stores NULL. */
  message?: string | null
  tags?: string[]
}

export interface TextPostInput {
  visibility: FeedVisibility
  /** The post's whole text (plain text), non-blank. */
  message: string
  tags?: string[]
  /** The handles typed in the text that resolved; omitted stores none. */
  mentions?: PostMention[]
}

/**
 * Input for a `reply` post: the reply text plus what it answers. Every target
 * field is resolved server-side from the timeline entry being replied to, so a
 * stored reply can never claim a target the reader never received.
 */
export interface ReplyPostInput {
  /** `participants` only for a comment in a challenge thread (with `challenge_uri`). */
  visibility: FeedPostVisibility
  /** The reply text (markdown). Non-blank — validated at the request boundary. */
  message: string
  /** The replied-to object's canonical AS2 id. */
  in_reply_to_uri: string
  /** The replied-to post author's actor URI (the `Mention` href). */
  in_reply_to_actor_uri: string
  /** The replied-to author's `@user@host` at reply time (the `Mention` name), if known. */
  in_reply_to_handle?: string | null
  tags?: string[]
  /** The challenge thread this reply is a comment in. */
  challenge_uri?: string | null
}

/** The connected app behind a post, and the key it sent to have a repeated request answered with the same post. */
export interface AppPostOrigin {
  app_client_id: string
  idempotency_key?: string
}

export type AppPostInput = AppPostOrigin &
  (({ kind: 'reply' } & ReplyPostInput) | ({ kind: 'text' } & TextPostInput))

export interface FeedPostPatch {
  included_metrics?: string[]
  series_metrics?: string[]
  visibility?: FeedVisibility
  include_map?: boolean
  include_chart?: boolean
  include_exercises?: boolean
  include_exercise_trends?: boolean
  /** Replacement article payload (whole `article` JSONB), for editing an article post. */
  article?: ArticleContent
  /** Replacement personal message; `null` clears it, `undefined` leaves it unchanged. */
  message?: string | null
  tags?: string[]
  mentions?: PostMention[]
}

const FEED_POST_COLUMNS =
  'id, kind, activity_id, included_metrics, series_metrics, visibility, include_map, include_chart, include_exercises, include_exercise_trends, article, challenge, exercise, dashboard, message, in_reply_to_uri, in_reply_to_actor_uri, in_reply_to_handle, autoshare_rule_id, challenge_uri, tags, mentions, app_client_id, image_token, created_at, updated_at'

interface FeedPostRow {
  id: string
  kind: FeedPostKind
  activity_id: string | null
  included_metrics: string[]
  series_metrics: string[]
  visibility: FeedPostVisibility
  include_map: boolean
  include_chart: boolean
  include_exercises: boolean
  include_exercise_trends: boolean
  // pg parses a jsonb column to its JS value on read (null for `activity` posts).
  article: ArticleContent | null
  challenge: ChallengeShare | null
  exercise: ExerciseShare | null
  dashboard: DashboardShare | null
  message: string | null
  in_reply_to_uri: string | null
  in_reply_to_actor_uri: string | null
  in_reply_to_handle: string | null
  autoshare_rule_id: string | null
  challenge_uri: string | null
  tags: string[]
  mentions: PostMention[]
  app_client_id: string | null
  image_token: string
  created_at: Date
  updated_at: Date
}

const mapFeedPost = (row: FeedPostRow): FeedPostRecord => ({ ...row })

const ACTIVITY_POST_COLUMNS =
  'activity_id, included_metrics, series_metrics, visibility, include_map, include_chart, include_exercises, message, autoshare_rule_id, tags, include_exercise_trends'

const activityPostParams = (input: FeedPostInput): unknown[] => [
  input.activity_id,
  input.included_metrics,
  input.series_metrics,
  input.visibility,
  input.include_map,
  input.include_chart,
  input.include_exercises ?? false,
  input.message ?? null,
  input.autoshare_rule_id ?? null,
  input.tags ?? [],
  input.include_exercise_trends ?? false,
]

export const createFeedPost = async (user: string, input: FeedPostInput): Promise<FeedPostRecord> => {
  const result = await query<FeedPostRow>(
    user,
    `INSERT INTO feed_posts (${ACTIVITY_POST_COLUMNS}, mentions)
     VALUES ($1, $2, $3, $4, $5, $6, $7, $8, $9, $10, $11, $12)
     RETURNING ${FEED_POST_COLUMNS}`,
    [...activityPostParams(input), JSON.stringify(input.mentions ?? [])],
  )
  return mapFeedPost(result.rows[0])
}

/**
 * `createFeedPost` unless any of `suppressedIds` is in `autoshare_suppressions`, checked in the
 * insert itself so that a "Don't share" stored before the statement runs always wins. Null when
 * one was.
 */
export const createFeedPostUnlessSuppressed = async (
  user: string,
  input: FeedPostInput,
  suppressedIds: string[],
): Promise<FeedPostRecord | null> => {
  const result = await query<FeedPostRow>(
    user,
    `INSERT INTO feed_posts (${ACTIVITY_POST_COLUMNS})
     SELECT $1::uuid, $2::text[], $3::text[], $4::varchar, $5::boolean, $6::boolean, $7::boolean, $8::text,
            $9::uuid, $10::text[], $11::boolean
     WHERE NOT EXISTS (SELECT 1 FROM autoshare_suppressions WHERE activity_id = ANY($12::uuid[]))
     RETURNING ${FEED_POST_COLUMNS}`,
    [...activityPostParams(input), suppressedIds],
  )
  return result.rows[0] ? mapFeedPost(result.rows[0]) : null
}

/**
 * Create an `article` post: no activity anchor and no shared metrics, just the
 * article payload (title + default window + blocks) in the `article` JSONB. The
 * `kind`/`activity_id`/metric columns fall to their table defaults where not set.
 */
export const createArticlePost = async (
  db: Queryable | string,
  input: ArticlePostInput,
): Promise<FeedPostRecord> => {
  const result = await query<FeedPostRow>(
    db,
    `INSERT INTO feed_posts (kind, visibility, article, tags, mentions)
     VALUES ('article', $1, $2, $3, $4)
     RETURNING ${FEED_POST_COLUMNS}`,
    [input.visibility, JSON.stringify(input.article), input.tags ?? [], JSON.stringify(input.mentions ?? [])],
  )
  return mapFeedPost(result.rows[0])
}

/**
 * Create a `challenge` post (#994): the resolved challenge link payload in the
 * `challenge` JSONB plus the author's personal note. No activity anchor and no
 * shared metrics — the post is an invitation, not a data share.
 */
export const createChallengePost = async (
  user: string,
  input: ChallengePostInput,
): Promise<FeedPostRecord> => {
  const result = await query<FeedPostRow>(
    user,
    `INSERT INTO feed_posts (kind, visibility, challenge, message, include_chart, tags, challenge_uri)
     VALUES ('challenge', $1, $2, $3, $4, $5, $6)
     RETURNING ${FEED_POST_COLUMNS}`,
    [
      input.visibility,
      JSON.stringify(input.challenge),
      input.message ?? null,
      input.include_chart ?? false,
      input.tags ?? [],
      input.challenge_uri ?? null,
    ],
  )
  return mapFeedPost(result.rows[0])
}

/**
 * Create an `exercise` post (#1398): a pointer to one exercise (type, item path, value) and the
 * owner's opt-ins in the `exercise` JSONB. The exercise's data is resolved at read time.
 */
export const createExercisePost = async (user: string, input: ExercisePostInput): Promise<FeedPostRecord> => {
  const result = await query<FeedPostRow>(
    user,
    `INSERT INTO feed_posts (kind, visibility, exercise, message, include_chart, tags)
     VALUES ('exercise', $1, $2, $3, $4, $5)
     RETURNING ${FEED_POST_COLUMNS}`,
    [
      input.visibility,
      JSON.stringify(input.exercise),
      input.message ?? null,
      input.include_chart ?? false,
      input.tags ?? [],
    ],
  )
  return mapFeedPost(result.rows[0])
}

/**
 * Create a `dashboard` post (#1505): one finished period of a period dashboard and the dashboard's
 * config snapshot in the `dashboard` JSONB. The figures are resolved from the snapshot at read time.
 */
export const createDashboardPost = async (
  user: string,
  input: DashboardPostInput,
): Promise<FeedPostRecord> => {
  const result = await query<FeedPostRow>(
    user,
    `INSERT INTO feed_posts (kind, visibility, dashboard, message, include_chart, tags)
     VALUES ('dashboard', $1, $2, $3, false, $4)
     RETURNING ${FEED_POST_COLUMNS}`,
    [input.visibility, JSON.stringify(input.dashboard), input.message ?? null, input.tags ?? []],
  )
  return mapFeedPost(result.rows[0])
}

/**
 * Create a `reply` post: the reply text plus the resolved target (object id,
 * author actor URI, author handle snapshot). No activity anchor and no shared
 * metrics — a reply is a comment, not a data share.
 */
export const createReplyPost = async (user: string, input: ReplyPostInput): Promise<FeedPostRecord> => {
  const result = await query<FeedPostRow>(
    user,
    `INSERT INTO feed_posts (kind, visibility, message, in_reply_to_uri, in_reply_to_actor_uri, in_reply_to_handle, tags, challenge_uri)
     VALUES ('reply', $1, $2, $3, $4, $5, $6, $7)
     RETURNING ${FEED_POST_COLUMNS}`,
    [
      input.visibility,
      input.message,
      input.in_reply_to_uri,
      input.in_reply_to_actor_uri,
      input.in_reply_to_handle ?? null,
      input.tags ?? [],
      input.challenge_uri ?? null,
    ],
  )
  return mapFeedPost(result.rows[0])
}

export const createTextPost = async (user: string, input: TextPostInput): Promise<FeedPostRecord> => {
  const result = await query<FeedPostRow>(
    user,
    `INSERT INTO feed_posts (kind, visibility, message, tags, mentions)
     VALUES ('text', $1, $2, $3, $4)
     RETURNING ${FEED_POST_COLUMNS}`,
    [input.visibility, input.message, input.tags ?? [], JSON.stringify(input.mentions ?? [])],
  )
  return mapFeedPost(result.rows[0])
}

export const getAppPostByIdempotencyKey = async (
  user: string,
  appClientId: string,
  idempotencyKey: string,
): Promise<FeedPostRecord | null> => {
  const result = await query<FeedPostRow>(
    user,
    `SELECT ${FEED_POST_COLUMNS} FROM feed_posts WHERE app_client_id = $1 AND idempotency_key = $2`,
    [appClientId, idempotencyKey],
  )
  return result.rows.length ? mapFeedPost(result.rows[0]) : null
}

/**
 * Create a post a connected app made. The app's `idempotency_key` names one post: a second insert
 * with it, also one running at the same time, stores nothing and answers the first post with
 * `created: false`.
 */
export const createAppPost = async (
  user: string,
  input: AppPostInput,
): Promise<{ record: FeedPostRecord; created: boolean }> => {
  const target = input.kind === 'reply' ? input : null
  const result = await query<FeedPostRow>(
    user,
    `INSERT INTO feed_posts (kind, visibility, message, tags, mentions, in_reply_to_uri, in_reply_to_actor_uri,
                             in_reply_to_handle, app_client_id, idempotency_key)
     VALUES ($1, $2, $3, $4, $5, $6, $7, $8, $9, $10)
     ON CONFLICT (app_client_id, idempotency_key) WHERE idempotency_key IS NOT NULL DO NOTHING
     RETURNING ${FEED_POST_COLUMNS}`,
    [
      input.kind,
      input.visibility,
      input.message,
      input.tags ?? [],
      JSON.stringify(input.kind === 'text' ? (input.mentions ?? []) : []),
      target?.in_reply_to_uri ?? null,
      target?.in_reply_to_actor_uri ?? null,
      target?.in_reply_to_handle ?? null,
      input.app_client_id,
      input.idempotency_key ?? null,
    ],
  )
  if (result.rows[0]) return { created: true, record: mapFeedPost(result.rows[0]) }
  const existing =
    input.idempotency_key === undefined
      ? null
      : await getAppPostByIdempotencyKey(user, input.app_client_id, input.idempotency_key)
  if (existing == null) throw new Error('The post of this idempotency key was deleted meanwhile')
  return { created: false, record: existing }
}

/**
 * The user's OWN replies to one object, oldest first — merged into the live
 * thread snapshot of a timeline card so a reply shows immediately, whether or
 * not the origin's `replies` collection lists it yet.
 */
export const listReplyPostsTo = async (user: string, objectUri: string): Promise<FeedPostRecord[]> => {
  const result = await query<FeedPostRow>(
    user,
    `SELECT ${FEED_POST_COLUMNS} FROM feed_posts
      WHERE kind = 'reply' AND in_reply_to_uri = $1
      ORDER BY created_at ASC, id ASC`,
    [objectUri],
  )
  return result.rows.map(mapFeedPost)
}

/** The user's own `public` and `unlisted` replies to any of the objects, oldest first; the latest `limit` when there are more. */
export const listPublicReplyPostsUnder = async (
  user: string,
  objectUris: string[],
  limit: number,
): Promise<FeedPostRecord[]> => {
  if (objectUris.length === 0) return []
  const result = await query<FeedPostRow>(
    user,
    `SELECT * FROM (
       SELECT ${FEED_POST_COLUMNS} FROM feed_posts
        WHERE kind = 'reply' AND in_reply_to_uri = ANY($1::text[]) AND visibility IN ('public', 'unlisted')
        ORDER BY created_at DESC, id DESC
        LIMIT $2
     ) latest
     ORDER BY created_at ASC, id ASC`,
    [objectUris, limit],
  )
  return result.rows.map(mapFeedPost)
}

/** Keyset position in the owner's feed: the previous page's last `(created_at, id)`. */
export interface FeedPostCursor {
  /** `created_at` as Postgres text (µs precision) — see `cursor_ts`. */
  created_at: string
  id: string
}

/**
 * A listing row plus the exact keyset position it sits at: `created_at` rendered
 * by Postgres itself, at the microsecond precision the page predicate compares
 * at. `pg` parses `timestamptz` into a ms-only JS `Date`, so the record's own
 * `created_at` cannot address a row inside its millisecond (#1025). Cursor use
 * only — never serialised onto a DTO.
 */
export interface FeedPostPageRow extends FeedPostRecord {
  cursor_ts: string
}

const mapFeedPostPageRow = (row: FeedPostRow & { cursor_ts: string }): FeedPostPageRow => ({ ...row })

/**
 * A keyset page of the owner's feed posts, newest-first (#1012). The `id`
 * tiebreaker keeps ordering deterministic when two posts share a `created_at`
 * (microsecond collision on rapid inserts); pass the previous page's last
 * `(cursor_ts, id)` as `before` for the next page.
 */
export const listFeedPosts = async (
  user: string,
  limit: number,
  before?: FeedPostCursor,
): Promise<FeedPostPageRow[]> => {
  const result = await query<FeedPostRow & { cursor_ts: string }>(
    user,
    `SELECT ${FEED_POST_COLUMNS}, created_at::text AS cursor_ts FROM feed_posts
     WHERE ($1::timestamptz IS NULL OR (created_at, id) < ($1::timestamptz, $2::uuid))
     ORDER BY created_at DESC, id DESC
     LIMIT $3`,
    [before?.created_at ?? null, before?.id ?? null, limit],
  )
  return result.rows.map(mapFeedPostPageRow)
}

/**
 * Posts that appear on the public outbox / actor profile: `public` and
 * `unlisted` (both addressed to the AS2 Public collection). `followers`-only
 * posts are never listed here. Same deterministic newest-first ordering as
 * `listFeedPosts`.
 */
export const listPublicFeedPosts = async (user: string): Promise<FeedPostRecord[]> => {
  const result = await query<FeedPostRow>(
    user,
    `SELECT ${FEED_POST_COLUMNS} FROM feed_posts
      WHERE visibility IN ('public', 'unlisted')
      ORDER BY created_at DESC, id DESC`,
  )
  return result.rows.map(mapFeedPost)
}

export interface PublicPostStamp {
  id: string
  kind: FeedPostKind
  created_at: Date
  updated_at: Date
}

/** Every `public` post, leaving `unlisted` and `followers` out, newest first. */
export const listPublicPostStamps = async (user: string): Promise<PublicPostStamp[]> => {
  const result = await query<PublicPostStamp>(
    user,
    `SELECT id, kind, created_at, updated_at FROM feed_posts
      WHERE visibility = 'public'
      ORDER BY created_at DESC, id DESC`,
  )
  return result.rows
}

export interface PublicFeedPageOpts {
  /**
   * Whether `reply` posts are listed. The ActivityPub outbox lists everything
   * the actor published (default), while the public profile's post tab hides
   * replies — Mastodon's own default profile tab does the same, and a bare
   * comment out of its thread reads as noise.
   */
  includeReplies?: boolean
  /** Only posts of this kind — `article` for a profile's blog view. */
  kind?: FeedPostKind
  /** Only posts carrying this (normalised) hashtag. */
  tag?: string
  /** Only posts carrying at least one of these (normalised) hashtags; empty or absent filters nothing. */
  anyTags?: readonly string[]
  /**
   * Only `public` posts, leaving `unlisted` out: a syndication feed lists what it
   * carries, which an unlisted post must not be.
   */
  publicOnly?: boolean
}

/**
 * One page of public outbox posts, newest-first, for the cursor-paginated
 * ActivityPub outbox. `limit`/`offset` are clamped by the caller.
 */
export const listPublicFeedPostsPage = async (
  user: string,
  limit: number,
  offset: number,
  opts: PublicFeedPageOpts = {},
): Promise<FeedPostRecord[]> => {
  const result = await query<FeedPostRow>(
    user,
    `SELECT ${FEED_POST_COLUMNS} FROM feed_posts
      WHERE visibility IN ('public', 'unlisted')
        AND ($3::boolean OR kind <> 'reply')
      ORDER BY created_at DESC, id DESC
      LIMIT $1 OFFSET $2`,
    [limit, offset, opts.includeReplies ?? true],
  )
  return result.rows.map(mapFeedPost)
}

/**
 * A keyset page of the posts a profile lists publicly, newest-first (#1055) —
 * the same `(created_at, id)` pagination the owner's `/feed` uses, so posts past
 * the first page stay reachable from `/u/:username`. `opts.includeReplies`
 * behaves as in {@link listPublicFeedPostsPage}.
 */
export const listPublicFeedPostsKeyset = async (
  user: string,
  limit: number,
  before?: FeedPostCursor,
  opts: PublicFeedPageOpts = {},
): Promise<FeedPostPageRow[]> => {
  const result = await query<FeedPostRow & { cursor_ts: string }>(
    user,
    `SELECT ${FEED_POST_COLUMNS}, created_at::text AS cursor_ts FROM feed_posts
      WHERE visibility IN ('public', 'unlisted')
        AND ($4::boolean OR kind <> 'reply')
        AND ($5::text IS NULL OR kind = $5)
        AND (NOT $6::boolean OR visibility = 'public')
        AND ($7::text IS NULL OR tags @> ARRAY[$7::text])
        AND ($8::text[] IS NULL OR tags && $8::text[])
        AND ($1::timestamptz IS NULL OR (created_at, id) < ($1::timestamptz, $2::uuid))
      ORDER BY created_at DESC, id DESC
      LIMIT $3`,
    [
      before?.created_at ?? null,
      before?.id ?? null,
      limit,
      opts.includeReplies ?? true,
      opts.kind ?? null,
      opts.publicOnly ?? false,
      opts.tag ?? null,
      opts.anyTags?.length ? opts.anyTags : null,
    ],
  )
  return result.rows.map(mapFeedPostPageRow)
}

export const countPublicFeedPosts = async (user: string, kind?: FeedPostKind): Promise<number> => {
  const result = await query<{ count: number }>(
    user,
    `SELECT count(*)::int AS count FROM feed_posts
      WHERE visibility IN ('public', 'unlisted') AND ($1::text IS NULL OR kind = $1)`,
    [kind ?? null],
  )
  return Number(result.rows[0]?.count ?? 0)
}

export const getFeedPostById = async (user: string, id: string): Promise<FeedPostRecord | null> => {
  if (!UUID_RE.test(id)) return null
  const result = await query<FeedPostRow>(user, `SELECT ${FEED_POST_COLUMNS} FROM feed_posts WHERE id = $1`, [
    id,
  ])
  return result.rows.length ? mapFeedPost(result.rows[0]) : null
}

export const updateFeedPost = async (
  user: string,
  id: string,
  patch: FeedPostPatch,
): Promise<FeedPostRecord | null> => {
  if (!UUID_RE.test(id)) return null
  const sets: string[] = []
  const params: unknown[] = []
  let idx = 1
  const set = (col: string, value: unknown) => {
    sets.push(`${col} = $${idx++}`)
    params.push(value)
  }

  if (patch.included_metrics !== undefined) set('included_metrics', patch.included_metrics)
  if (patch.series_metrics !== undefined) set('series_metrics', patch.series_metrics)
  if (patch.visibility !== undefined) set('visibility', patch.visibility)
  if (patch.include_map !== undefined) set('include_map', patch.include_map)
  if (patch.include_chart !== undefined) set('include_chart', patch.include_chart)
  if (patch.include_exercises !== undefined) set('include_exercises', patch.include_exercises)
  if (patch.include_exercise_trends !== undefined) {
    set('include_exercise_trends', patch.include_exercise_trends)
  }
  if (patch.article !== undefined) set('article', JSON.stringify(patch.article))
  if (patch.message !== undefined) set('message', patch.message)
  if (patch.tags !== undefined) set('tags', patch.tags)
  if (patch.mentions !== undefined) set('mentions', JSON.stringify(patch.mentions))

  if (sets.length === 0) return getFeedPostById(user, id)

  sets.push('updated_at = NOW()')
  params.push(id)
  const result = await query<FeedPostRow>(
    user,
    `UPDATE feed_posts SET ${sets.join(', ')} WHERE id = $${idx} RETURNING ${FEED_POST_COLUMNS}`,
    params,
  )
  return result.rows.length ? mapFeedPost(result.rows[0]) : null
}

/** Bump a post's `updated_at` (its federated version) without changing its content. */
export const touchFeedPost = async (user: string, id: string): Promise<FeedPostRecord | null> => {
  const result = await query<FeedPostRow>(
    user,
    `UPDATE feed_posts SET updated_at = NOW() WHERE id = $1 RETURNING ${FEED_POST_COLUMNS}`,
    [id],
  )
  return result.rows.length ? mapFeedPost(result.rows[0]) : null
}

/**
 * Delete a feed post and, if it was `public`/`unlisted` (so its object id was
 * publicly dereferenceable), record a tombstone in the same statement so a later
 * GET of that id can return `410 Gone` instead of `404`. Atomic: the delete and
 * the tombstone insert commit together. `followers`-only posts leave no tombstone
 * — their id never resolved publicly, so a 410 would leak that a post existed.
 * Idempotent via `ON CONFLICT` (re-deleting a since-recreated id is a no-op).
 *
 * The post's inbound like/boost records and quote approvals go with it:
 * `feed_post_reaction.post_id` and `feed_quote_authorization.post_id` are soft
 * references (like `activity_id`), so nothing cascades on its own. The removed
 * approvals are returned (null when there was no such post), so their stamps'
 * revocation is sent from exactly the rows this statement dropped.
 */
export const deleteFeedPostWithQuotes = async (
  user: string,
  id: string,
): Promise<FeedQuoteAuthorizationRecord[] | null> => {
  if (!UUID_RE.test(id)) return null
  const result = await query<{
    deleted_post: string
    id: string | null
    post_id: string | null
    quote_uri: string | null
    actor_uri: string | null
    request_uri: string | null
    created_at: Date | null
  }>(
    user,
    `WITH deleted AS (
       DELETE FROM feed_posts WHERE id = $1
       RETURNING id, visibility, activity_id
     ), reactions AS (
       DELETE FROM feed_post_reaction WHERE post_id IN (SELECT id FROM deleted)
     ), quotes AS (
       DELETE FROM feed_quote_authorization WHERE post_id IN (SELECT id FROM deleted)
       RETURNING id, post_id, quote_uri, actor_uri, request_uri, created_at
     ), tomb AS (
       INSERT INTO feed_tombstone (post_id)
       SELECT id FROM deleted WHERE visibility IN ('public', 'unlisted')
       ON CONFLICT (post_id) DO NOTHING
     ), suppress AS (
       -- The user deliberately removed this share: auto-share rules must never
       -- republish the activity (#903). Survives the hard delete above.
       INSERT INTO autoshare_suppressions (activity_id)
       SELECT activity_id FROM deleted WHERE activity_id IS NOT NULL
       ON CONFLICT (activity_id) DO NOTHING
     )
     SELECT d.id AS deleted_post, q.id, q.post_id, q.quote_uri, q.actor_uri, q.request_uri, q.created_at
       FROM deleted d LEFT JOIN quotes q ON true`,
    [id],
  )
  if (result.rows.length === 0) return null
  return result.rows.flatMap((row) =>
    row.id == null ||
    row.post_id == null ||
    row.quote_uri == null ||
    row.actor_uri == null ||
    row.created_at == null
      ? []
      : [
          {
            actor_uri: row.actor_uri,
            created_at: row.created_at,
            id: row.id,
            post_id: row.post_id,
            quote_uri: row.quote_uri,
            request_uri: row.request_uri,
          },
        ],
  )
}

/**
 * The tombstone for a deleted public/unlisted post, or null if the id was never
 * publicly shared (or is still live). Backs the `410 Gone` object dereference.
 */
export const getFeedTombstone = async (
  user: string,
  postId: string,
): Promise<{ deleted_at: Date } | null> => {
  const result = await query<{ deleted_at: Date }>(
    user,
    `SELECT deleted_at FROM feed_tombstone WHERE post_id = $1`,
    [postId],
  )
  return result.rows.length ? result.rows[0] : null
}

/**
 * The window of a shared activity that authorizes a public series request, or
 * null if none does. Resolves only when some non-`followers` feed post shared
 * `metric` as a series for a non-deleted, bounded activity whose window covers
 * `[start, end]`. This is the whole privacy boundary for the unauthenticated
 * `/series` endpoint, so the conditions are strict:
 *
 * - the metric must be in `series_metrics` (scalar sharing alone never exposes a series),
 * - the post must be `public` or `unlisted` (`followers` posts have no public series),
 * - the activity must not be soft-deleted and must have an `end_time`,
 * - the activity window must fully cover the requested range.
 */
export const findCoveringSharedSeriesWindow = async (
  user: string,
  metric: string,
  start: Date,
  end: Date,
): Promise<{ start_time: Date; end_time: Date } | null> => {
  const result = await query<{ start_time: Date; end_time: Date }>(
    user,
    `SELECT a.start_time, a.end_time
       FROM feed_posts f
       JOIN activities a ON a.id = f.activity_id
      WHERE $1 = ANY(f.series_metrics)
        AND f.visibility IN ('public', 'unlisted')
        AND a.deleted_at IS NULL
        AND a.end_time IS NOT NULL
        AND a.start_time <= $2
        AND a.end_time >= $3
      ORDER BY a.start_time
      LIMIT 1`,
    [metric, start, end],
  )
  return result.rows.length ? result.rows[0] : null
}

/**
 * Ids of the feed posts referencing ANY of the given activities (#903's hard
 * dedupe): an activity/merge-group with an existing post — manual or
 * auto-created — is never auto-shared again. `kind` narrows it to posts of
 * that kind.
 */
export const listFeedPostIdsByActivityIds = async (
  user: string,
  activityIds: string[],
  kind?: FeedPostKind,
): Promise<string[]> => {
  if (activityIds.length === 0) return []
  const result = await query<{ id: string }>(
    user,
    `SELECT id FROM feed_posts WHERE activity_id = ANY($1) AND ($2::text IS NULL OR kind = $2)`,
    [activityIds, kind ?? null],
  )
  return result.rows.map((row) => row.id)
}

/**
 * The activities an activity post references that overlap the window, in the
 * auto-share candidate shape: what a changed-share refresh looks at, bounded by
 * the posts rather than the window's whole history. Superseded rows are kept —
 * a post may reference the synced row an override replaced.
 */
export const listSharedActivities = async (
  user: string,
  start: Date,
  end: Date,
): Promise<AutoshareCandidate[]> => {
  const result = await query<AutoshareCandidate>(
    user,
    `SELECT a.id, a.activity_type, a.source, a.start_time, a.end_time, a.title, a.created_at, a.data,
       a.superseded_by,
       (a.data->>'garmin_activity_id') IS NOT NULL
         AND (a.data->>'detail_synced') IS DISTINCT FROM 'true' AS detail_pending
     FROM activities a
     WHERE a.deleted_at IS NULL AND a.end_time IS NOT NULL
       AND a.start_time <= $2 AND a.end_time >= $1
       AND EXISTS (SELECT 1 FROM feed_posts p WHERE p.activity_id = a.id AND p.kind = 'activity')
     ORDER BY a.start_time ASC`,
    [start, end],
  )
  return result.rows
}

/** The activity posts referencing any of the activities, with their version (`updated_at`). */
export const listActivityPostVersions = async (
  user: string,
  activityIds: string[],
): Promise<{ id: string; updated_at: Date }[]> => {
  if (activityIds.length === 0) return []
  const result = await query<{ id: string; updated_at: Date }>(
    user,
    `SELECT id, updated_at FROM feed_posts WHERE activity_id = ANY($1) AND kind = 'activity'`,
    [activityIds],
  )
  return result.rows
}
