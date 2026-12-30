/**
 * Shared feed business logic used by both the REST `/feed` router and the MCP
 * feed tools (parity), and by the ActivityPub delivery/object/image paths.
 *
 * The one thing every feed surface needs from a stored post is its activity
 * resolved to the **merged span** — the same window the activity detail view and
 * the share dialog present. A feed post stores only `activity_id` (the plain
 * anchor uuid), so resolving the merged window here (via `resolveActivityWindow`,
 * the exact logic the `merged:` detail view uses) keeps three things consistent:
 *
 * - what the user *saw and chose to share* (the merged duration/metrics),
 * - what we *deliver / serve / list* over ActivityPub (the Note's scalars, the
 *   chart/route images), and
 * - what the web feed view shows and offers when editing.
 *
 * Resolving at query time (rather than persisting a denormalised span on the
 * post) means a later edit to the underlying activities stays reflected, per the
 * repo's "reference by id, resolve at query time" principle.
 */
import { activityHeadline, type FeedPost, type LinkCard, type PostMention } from '@aurboda/api-spec'

import type {
  Activity,
  FeedPostCursor,
  FeedPostPageRow,
  FeedPostReactionCount,
  FeedPostRecord,
  TimelineReplyCount,
} from '../db/index.ts'

import {
  countFeedPostReactions,
  countTimelineRepliesTo,
  getActivityById,
  getFeedPostById,
  listFeedPosts,
} from '../db/index.ts'
import { renderDashboardShareHtml } from './activitypub/dashboard-object.ts'
import { renderExerciseShareHtml } from './activitypub/exercise-object.ts'
import { resolveActivityScalars } from './activitypub/feed-activity.ts'
import { type HashtagLinks, hashtagLinks, linkifyHashtags } from './activitypub/hashtag-html.ts'
import { feedPostContent, formatActivityWindow } from './activitypub/object.ts'
import { renderReplyContent } from './activitypub/reply-object.ts'
import { renderTextPostHtml } from './activitypub/text-object.ts'
import { resolveInChallenge } from './challenge-thread.ts'
import {
  formatExerciseLines,
  resolvePostExercises,
  resolveSharedExercises,
  toStructuredExercise,
} from './feed-exercises.ts'
import {
  assembleStructuredActivity,
  resolveStructuredRoute,
  resolveStructuredSeries,
} from './feed-structured-activity.ts'
import { resolveStructuredDashboard } from './feed-structured-dashboard.ts'
import { resolveStructuredExercise } from './feed-structured-exercise.ts'
import { decodeKeysetCursor, encodeKeysetCursor } from './keyset-cursor.ts'
import { getLinkCards, type LinkCards } from './link-cards/index.ts'
import { ownPostCards, ownPostCardSource } from './link-cards/own-post.ts'
import { activityKindTag, autoPostTags, computePostTags } from './post-tags.ts'
import { resolveActivityWindow } from './queries/index.ts'
import { getSettings, getUserTimezone } from './settings.ts'
import { DEFAULT_TAG_ACTOR_HOST } from './tag-actor-host.ts'
import { withReplyCounts } from './timeline-replies.ts'

export interface SerializeFeedPostOpts {
  /**
   * Attach the FULL structured payload (typed metrics + inline series + route),
   * assembled by the same helper the public structured endpoint uses, so the
   * author's own card renders exactly what a subscribing peer renders.
   * Off by default: MCP listing tools skip the weight, and the public profile
   * listing attaches structured through its shared per-post LRU instead of
   * this opt-in.
   */
  includeStructured?: boolean
  /**
   * The author's already-resolved settings (only `device_timezone` is read).
   * Listing callers resolve settings ONCE per request and pass them here instead
   * of paying one settings query per post; `null` means "known unavailable".
   * Left `undefined`, the post resolves them itself.
   */
  settings?: { device_timezone?: string } | null
  /**
   * Web origin. Given, `content` links the post's hashtags exactly as its
   * federated Note does; absent, `content` shows them as plain text.
   */
  webHost?: string
  /** Injected link preview reader (defaults to the configured one) for offline tests. */
  linkCards?: Pick<LinkCards, 'attach' | 'cardFor'>
  /**
   * The cards of the page this post is listed on, by post id, from `ownPostCards`. A listing
   * passes it so that a page is one lookup; left out, the post looks its own card up.
   */
  cards?: ReadonlyMap<string, LinkCard>
}

/**
 * A feed post's shared activity, resolved for presentation/delivery: the title
 * and type from the anchor row, and the **merged-span** window. Structurally a
 * superset-compatible shape for the ActivityPub `DeliverableActivity`.
 */
export interface ResolvedFeedActivity {
  activity_type: string
  start_time: Date
  end_time?: Date
  title?: string
  /** The anchor's source summary fields — the distance/calories scalar fallback. */
  data?: Record<string, unknown>
}

/**
 * Normalize a request's `message` for storage: `undefined` stays `undefined`
 * (a PATCH leaves the stored value unchanged), a whitespace-only string becomes
 * `null` (clears it), anything else is stored trimmed. Shared by the REST
 * router and the MCP tools so both surfaces behave identically.
 */
export const normalizeFeedMessage = (message?: string): string | null | undefined => {
  if (message === undefined) return undefined
  const trimmed = message.trim()
  return trimmed === '' ? null : trimmed
}

/** A post anchored on a row that was since replaced (e.g. a synced row an override supersedes) shows the replacement's title. */
const headlineTitle = async (user: string, activity: Activity): Promise<string | undefined> => {
  if (!activity.superseded_by) return activity.title
  const winner = await getActivityById(user, activity.superseded_by)
  return winner?.title ?? activity.title
}

/**
 * Expand an already-fetched activity to its merged span (no refetch). Used on the
 * share path, where the handler already loaded the anchor for its 404 check.
 * A plain (non-overlapping) activity passes through with its own window.
 */

export const expandFeedActivityWindow = async (
  user: string,
  activity: Activity,
): Promise<ResolvedFeedActivity> => {
  const window = await resolveActivityWindow(user, activity, true)
  return {
    activity_type: activity.activity_type,
    data: activity.data,
    end_time: window.end_time,
    start_time: window.start_time,
    title: await headlineTitle(user, activity),
  }
}

/**
 * Resolve a post's stored `activity_id` to its merged-span activity, or null if
 * the activity is missing/deleted. The single source of the shared window for
 * delivery, the object dispatcher, the outbox, and the rendered images.
 */
export const resolveFeedActivity = async (
  user: string,
  activityId: string,
): Promise<ResolvedFeedActivity | null> => {
  const activity = await getActivityById(user, activityId)
  if (activity == null) return null
  return expandFeedActivityWindow(user, activity)
}

/**
 * The headline a post's shared activity federates under (its current title, else its type), or
 * null if the activity is gone. One or two primary-key reads, without the window expansion.
 */
export const feedActivityHeadline = async (user: string, activityId: string): Promise<string | null> => {
  const activity = await getActivityById(user, activityId)
  if (activity == null) return null
  return activityHeadline(await headlineTitle(user, activity), activity.activity_type)
}

const postHashtags = (
  user: string,
  record: FeedPostRecord,
  opts: SerializeFeedPostOpts,
): HashtagLinks | undefined => (opts.webHost ? hashtagLinks(opts.webHost, user, record.tags) : undefined)

/**
 * The presentation pieces derived from a post's resolved activity: the
 * federated `content` HTML, the typed scalar `metrics`, and (per
 * `SerializeFeedPostOpts`) the full structured payload.
 */
const resolveActivityPresentation = async (
  user: string,
  record: FeedPostRecord,
  activity: ResolvedFeedActivity,
  opts: SerializeFeedPostOpts,
): Promise<Pick<FeedPost, 'content' | 'metrics' | 'structured'>> => {
  const scalars = await resolveActivityScalars(user, activity, record.included_metrics)
  const exercises = await resolvePostExercises(user, record, activity.activity_type)
  const settings = opts.settings !== undefined ? opts.settings : await getSettings(user).catch(() => null)
  const content = linkifyHashtags(
    feedPostContent(activity.title, activity.activity_type, scalars, {
      exerciseLines: formatExerciseLines(exercises, { trend: record.include_exercise_trends }),
      mentions: record.mentions,
      message: record.message ?? undefined,
      windowLabel: formatActivityWindow(activity.start_time, activity.end_time, settings?.device_timezone),
    }).content,
    postHashtags(user, record, opts),
  )
  let structured: FeedPost['structured']
  if ((opts.includeStructured ?? false) && record.kind === 'activity') {
    const series = activity.end_time
      ? await resolveStructuredSeries(user, record.series_metrics, activity.start_time, activity.end_time)
      : []
    // Route rides along under the same opt-in (and from the same GPS track) as
    // the rendered route.png — mirrors `resolveStructuredContent`.
    const route =
      record.include_map && activity.end_time
        ? await resolveStructuredRoute(user, activity.start_time, activity.end_time)
        : []
    structured = assembleStructuredActivity(
      activity,
      scalars,
      series,
      record.message,
      route,
      exercises.map(toStructuredExercise),
    )
  }
  return {
    content,
    // The typed scalar values (same shape as the structured-enrichment payload),
    // so the web renders a native stat grid instead of parsing the content HTML.
    metrics: scalars.map(({ key, unit, value }) => ({
      key,
      value,
      ...(unit === undefined ? {} : { unit }),
    })),
    structured,
  }
}

/**
 * An exercise post's Note `content` and (per `SerializeFeedPostOpts`) its structured payload, both
 * from one resolve of the exercise's data.
 */
const resolveExercisePresentation = async (
  user: string,
  record: FeedPostRecord,
  opts: SerializeFeedPostOpts,
): Promise<Pick<FeedPost, 'content' | 'structured'>> => {
  if (record.exercise == null) return {}
  const [structured, timeZone] = await Promise.all([
    resolveStructuredExercise(user, record).catch((error) => {
      console.warn(`⚠️ Exercise post ${record.id} could not be resolved:`, error)
      return null
    }),
    opts.settings === undefined
      ? getUserTimezone(user).catch(() => 'UTC')
      : (opts.settings?.device_timezone ?? 'UTC'),
  ])
  const snapshot = structured && { activity_type_name: structured.activity_type_name, data: structured.data }
  return {
    content: linkifyHashtags(
      renderExerciseShareHtml(record.exercise, snapshot, record.message, timeZone),
      postHashtags(user, record, opts),
    ),
    ...((opts.includeStructured ?? false) && structured != null ? { structured } : {}),
  }
}

/**
 * A dashboard post's Note `content` and (per `SerializeFeedPostOpts`) its structured payload, both
 * from one resolve of the shared period.
 */
const resolveDashboardPresentation = async (
  user: string,
  record: FeedPostRecord,
  opts: SerializeFeedPostOpts,
): Promise<Pick<FeedPost, 'content' | 'structured'>> => {
  if (record.dashboard == null) return {}
  const structured = await resolveStructuredDashboard(user, record).catch((error) => {
    console.warn(`⚠️ Dashboard post ${record.id} could not be resolved:`, error)
    return null
  })
  return {
    content: linkifyHashtags(
      renderDashboardShareHtml(record.dashboard, structured, record.message),
      postHashtags(user, record, opts),
    ),
    ...((opts.includeStructured ?? false) && structured != null ? { structured } : {}),
  }
}

const textPresentation = (
  user: string,
  record: FeedPostRecord,
  opts: SerializeFeedPostOpts,
): Pick<FeedPost, 'content'> => ({
  content: linkifyHashtags(
    renderTextPostHtml(record.message ?? '', record.mentions),
    postHashtags(user, record, opts),
  ),
})

/** Only an app's reply has a `content`: any other is shown from its markdown `message`. */
const replyPresentation = (
  user: string,
  record: FeedPostRecord,
  opts: SerializeFeedPostOpts,
): Pick<FeedPost, 'content'> =>
  record.app_client_id == null
    ? {}
    : { content: linkifyHashtags(renderReplyContent(record), postHashtags(user, record, opts)) }

/** The `content` and `structured` of a post kind that shares no activity; none for the rest. */
const resolveSharePresentation = (
  user: string,
  record: FeedPostRecord,
  opts: SerializeFeedPostOpts,
): Promise<Pick<FeedPost, 'content' | 'structured'>> =>
  record.kind === 'exercise'
    ? resolveExercisePresentation(user, record, opts)
    : record.kind === 'dashboard'
      ? resolveDashboardPresentation(user, record, opts)
      : Promise.resolve(
          record.kind === 'text'
            ? textPresentation(user, record, opts)
            : record.kind === 'reply'
              ? replyPresentation(user, record, opts)
              : {},
        )

/**
 * What a `reply` post answers — the target object, its author, and the handle
 * snapshot naming the federated `Mention`. Every other kind exposes none of it.
 */
const replyTargetFields = (
  record: FeedPostRecord,
): Pick<FeedPost, 'in_reply_to_actor_uri' | 'in_reply_to_handle' | 'in_reply_to_uri'> =>
  record.kind === 'reply'
    ? {
        in_reply_to_actor_uri: record.in_reply_to_actor_uri ?? undefined,
        in_reply_to_handle: record.in_reply_to_handle ?? undefined,
        in_reply_to_uri: record.in_reply_to_uri ?? undefined,
      }
    : {}

const mentionFields = (record: FeedPostRecord): Pick<FeedPost, 'mentions'> =>
  record.mentions?.length ? { mentions: record.mentions } : {}

const inChallengeOf = async (
  user: string,
  record: FeedPostRecord,
  opts: SerializeFeedPostOpts,
): Promise<FeedPost['in_challenge']> =>
  record.challenge_uri != null && opts.webHost != null
    ? resolveInChallenge(opts.webHost, record.challenge_uri, user)
    : undefined

const linkCardOf = async (
  user: string,
  record: FeedPostRecord,
  opts: SerializeFeedPostOpts,
): Promise<FeedPost['card']> => {
  if (opts.cards) return opts.cards.get(record.id)
  const source = ownPostCardSource(user, record, opts.webHost)
  return source ? (opts.linkCards ?? getLinkCards()).cardFor(source) : undefined
}

/**
 * Serialise a stored feed post for the owner-facing REST/MCP surface, enriching
 * it with the shared activity's title/type, the **merged-span** window, and the
 * exact `content` HTML the post federates with — all resolved at query time. A
 * client can therefore render the post WYSIWYG (as it appears on Mastodon) and
 * re-open the share dialog without a second per-post activity fetch.
 *
 * The `content` is the same server-built, HTML-escaped string the delivered Note
 * carries (via `feedPostContent`), so the web renders it directly. (When the feed
 * later renders *remote* actors' posts, that untrusted content will need
 * sanitising — this owner-facing content does not.)
 */
export const serializeFeedPost = async (
  user: string,
  record: FeedPostRecord,
  opts: SerializeFeedPostOpts = {},
): Promise<FeedPost> => {
  const activity = record.activity_id ? await resolveFeedActivity(user, record.activity_id) : null
  const { content, metrics, structured } = activity
    ? await resolveActivityPresentation(user, record, activity, opts)
    : { ...(await resolveSharePresentation(user, record, opts)), metrics: undefined }
  const [inChallenge, card] = await Promise.all([
    inChallengeOf(user, record, opts),
    linkCardOf(user, record, opts),
  ])
  return {
    activity_end_time: activity?.end_time?.toISOString(),
    activity_id: record.activity_id,
    activity_start_time: activity?.start_time.toISOString(),
    activity_title: activity?.title,
    activity_type: activity?.activity_type,
    // The stored article payload (title + default window + blocks); present only
    // for `article` posts, which carry no activity and so no resolved `content`.
    article: record.article ?? undefined,
    autoshare_rule_id: record.autoshare_rule_id ?? undefined,
    card,
    // The stored challenge link payload; present only for `challenge` posts.
    challenge: record.challenge ?? undefined,
    content,
    exercise: record.exercise ?? undefined,
    dashboard: record.dashboard ?? undefined,
    created_at: record.created_at.toISOString(),
    id: record.id,
    include_chart: record.include_chart,
    include_exercise_trends: record.include_exercise_trends,
    include_exercises: record.include_exercises,
    include_map: record.include_map,
    included_metrics: record.included_metrics,
    ...replyTargetFields(record),
    in_challenge: inChallenge,
    kind: record.kind,
    ...mentionFields(record),
    message: record.message ?? undefined,
    metrics,
    series_metrics: record.series_metrics,
    structured,
    tags: record.tags,
    updated_at: record.updated_at.toISOString(),
    visibility: record.visibility,
  }
}

/** Fetch a keyset page of raw feed-post rows — the one DB dependency of `getFeedPage`. */
export type FeedPostsFetcher = (
  user: string,
  limit: number,
  before?: FeedPostCursor,
) => Promise<FeedPostPageRow[]>

/** Batched like/boost tallies for a page of posts — the second DB dependency of `getFeedPage`. */
export type FeedReactionCountsFetcher = (
  user: string,
  postIds: string[],
  hideBoostsFromHost: string,
) => Promise<FeedPostReactionCount[]>

/** Batched reply tallies for a page of posts, keyed by each post's object URI. */
export type FeedReplyCountsFetcher = (user: string, objectUris: string[]) => Promise<TimelineReplyCount[]>

export interface FeedPageOpts extends SerializeFeedPostOpts {
  /**
   * Web origin. Present, each post's `reply_count` is looked up by its object
   * URI (one grouped query per page); absent, the page carries no reply counts.
   */
  origin?: string
  /** Boosts by accounts on this host are left out of `boost_count`; absent, the default tag actor host. */
  tagActorHost?: string
}

/**
 * Attach `like_count` / `boost_count` / `quote_count` to a page of serialised posts from ONE
 * grouped count query. Best-effort: the counts are decoration, so a failed
 * lookup leaves the page uncounted rather than failing the listing.
 */
const withReactionCounts = async (
  user: string,
  posts: FeedPost[],
  fetchCounts: FeedReactionCountsFetcher,
  tagActorHost: string,
): Promise<FeedPost[]> => {
  if (posts.length === 0) return posts
  const rows = await fetchCounts(
    user,
    posts.map((post) => post.id),
    tagActorHost,
  ).catch(() => [])
  const tally = new Map<string, number>()
  for (const row of rows) tally.set(`${row.kind}:${row.post_id}`, row.count)
  return posts.map((post) => ({
    ...post,
    boost_count: tally.get(`announce:${post.id}`) ?? 0,
    like_count: tally.get(`like:${post.id}`) ?? 0,
    quote_count: tally.get(`quote:${post.id}`) ?? 0,
  }))
}

/**
 * One keyset page of the owner's feed (newest first) plus the cursor for the
 * next page — null when there are no more. Shared by the REST `GET
 * /feed` route and the MCP `list_posts` tool (parity), like `getTimelinePage`
 * for the home timeline: fetch `limit + 1` rows to detect a next page without a
 * second query, serialise the page, and encode the last row's `(created_at,
 * id)` as the opaque cursor. The row fetcher is injected (defaulting to the
 * real DB query) so the pagination logic is unit-testable without a database.
 */
export const getFeedPage = async (
  user: string,
  limit: number,
  cursor: string | undefined,
  opts: FeedPageOpts = {},
  fetchPosts: FeedPostsFetcher = listFeedPosts,
  fetchReactionCounts: FeedReactionCountsFetcher = countFeedPostReactions,
  fetchReplyCounts: FeedReplyCountsFetcher = countTimelineRepliesTo,
): Promise<{ posts: FeedPost[]; next_cursor: string | null }> => {
  const decoded = decodeKeysetCursor(cursor)
  const rows = await fetchPosts(user, limit + 1, decoded && { created_at: decoded.ts, id: decoded.id })
  const hasMore = rows.length > limit
  const page = hasMore ? rows.slice(0, limit) : rows
  const last = page[page.length - 1]
  return {
    next_cursor: hasMore && last ? encodeKeysetCursor(last.cursor_ts, last.id) : null,
    posts: await serializeCountedFeedPosts(user, page, opts, fetchReactionCounts, fetchReplyCounts),
  }
}

const serializeCountedFeedPosts = async (
  user: string,
  records: FeedPostRecord[],
  opts: FeedPageOpts,
  fetchReactionCounts: FeedReactionCountsFetcher,
  fetchReplyCounts: FeedReplyCountsFetcher,
): Promise<FeedPost[]> => {
  const webHost = opts.webHost ?? opts.origin
  const cards = await ownPostCards(
    records.map((post) => ({ post, user })),
    { linkCards: opts.linkCards, webHost },
  )
  const posts = await Promise.all(
    records.map((record) => serializeFeedPost(user, record, { ...opts, cards, webHost })),
  )
  const counted = await withReactionCounts(
    user,
    posts,
    fetchReactionCounts,
    opts.tagActorHost ?? DEFAULT_TAG_ACTOR_HOST,
  )
  return opts.origin == null ? counted : withReplyCounts(user, opts.origin, counted, fetchReplyCounts)
}

/** One of the user's own posts, at any visibility, as `getFeedPage` lists it; null when there is none. */
export const getOwnFeedPost = async (
  user: string,
  postId: string,
  opts: FeedPageOpts = {},
  fetchPost: (user: string, postId: string) => Promise<FeedPostRecord | null> = getFeedPostById,
  fetchReactionCounts: FeedReactionCountsFetcher = countFeedPostReactions,
  fetchReplyCounts: FeedReplyCountsFetcher = countTimelineRepliesTo,
): Promise<FeedPost | null> => {
  const record = await fetchPost(user, postId)
  if (record == null) return null
  const [post] = await serializeCountedFeedPosts(user, [record], opts, fetchReactionCounts, fetchReplyCounts)
  return post ?? null
}

/**
 * Resolve what a share of `activity` with `selection` WOULD federate:
 * the exact `content` HTML (via the same `feedPostContent` used for delivery
 * and the owner card) and the typed scalars — without creating a post. Backs
 * the Share dialog's live preview, so what the user sees before clicking
 * Share is byte-for-byte what leaves the instance. `has_exercises` says whether
 * the session has exercises `include_exercises` would share, whatever the
 * selection, so the dialog offers that opt-in only where it means something.
 */
export const previewActivityShare = async (
  user: string,
  activity: Activity,
  selection: {
    included_metrics: string[]
    message?: string
    include_exercises?: boolean
    include_exercise_trends?: boolean
    tags?: string[]
    mentions?: PostMention[]
  },
  webHost?: string,
): Promise<{ content: string; metrics: FeedPost['metrics']; has_exercises: boolean; tags: string[] }> => {
  const window = await expandFeedActivityWindow(user, activity)
  const scalars = await resolveActivityScalars(user, window, selection.included_metrics)
  const exercises = activity.id ? await resolveSharedExercises(user, activity.id, activity.activity_type) : []
  const settings = await getSettings(user).catch(() => null)
  const message = normalizeFeedMessage(selection.message) ?? undefined
  const tags = computePostTags({
    auto: autoPostTags(settings, activityKindTag(activity.activity_type)),
    explicit: selection.tags,
    texts: [message],
  })
  const content = feedPostContent(window.title, window.activity_type, scalars, {
    exerciseLines: selection.include_exercises
      ? formatExerciseLines(exercises, { trend: selection.include_exercise_trends ?? false })
      : [],
    mentions: selection.mentions,
    message,
    windowLabel: formatActivityWindow(window.start_time, window.end_time, settings?.device_timezone),
  }).content
  return {
    content: linkifyHashtags(content, webHost ? hashtagLinks(webHost, user, tags) : undefined),
    has_exercises: exercises.length > 0,
    metrics: scalars.map(({ key, unit, value }) => ({ key, value, ...(unit === undefined ? {} : { unit }) })),
    tags,
  }
}
