/** Mirrors the REST `/feed` and `/feed/following` capabilities. */
import type { CallToolResult } from '@modelcontextprotocol/sdk/types.js'

import {
  createArticleBodySchema,
  createTextPostBodySchema,
  createArticleDraftBodySchema,
  feedPostsQuerySchema,
  shareChallengeBodySchema,
  shareDashboardPeriodBodySchema,
  shareExerciseBodySchema,
  followActorBodySchema,
  followTagBodySchema,
  type FollowerStatus,
  type FollowKind,
  iso8601DateTimeSchema,
  listFollowsToolSchema,
  listPostsToolSchema,
  type PostFeed,
  postTagsInputSchema,
  previewArticleBodySchema,
  publishArticleDraftBodySchema,
  replyToPostBodySchema,
  resolveFediverseBodySchema,
  shareActivityBodySchema,
  type TimelineEntry,
  timelineQuerySchema,
  updateArticleBodySchema,
  updateArticleDraftBodySchema,
  updateFeedPostBodySchema,
  updateFollowingBodySchema,
} from '@aurboda/api-spec'
import { z } from 'zod'

import type { FeedDeliver } from '../routes/feed-router.ts'
import type { ArticleMentionDeps } from '../services/article-mentions.ts'
import type { ArticlePreviewer } from '../services/article-preview.ts'
import type { ReactionActions, ReactionResult, ReplyResult } from '../services/feed-reactions.ts'
import type { ResolveFediverse } from '../services/feed-resolve.ts'
import type { FollowerActions } from '../services/followers.ts'
import type { FollowActions } from '../services/following.ts'
import type { PeopleResult } from '../services/people.ts'
import type { PublicTagActions } from '../services/public-tags.ts'
import type { RetroEnrichTrigger } from '../services/timeline-retro-enrich.ts'

import {
  createArticleDraft,
  createArticlePost,
  createDashboardPost,
  createExercisePost,
  createFeedPost,
  deleteArticleDraft,
  getActivityById,
  getArticleDraft,
  getFeedPostById,
  getTimelineEntryById,
  listArticleDrafts,
  listFeedFollowedTags,
  listFeedFollowers,
  listFeedFollowing,
  updateArticleDraft,
  updateFeedFollowingNotify,
  updateFeedPost,
} from '../db/index.ts'
import { isPubliclyVisible } from '../services/activitypub/object.ts'
import { REPLIES_TIMEOUT_MS } from '../services/activitypub/remote-replies.ts'
import {
  articleDraftPatch,
  emptyArticleDraftContent,
  normalizeArticleDraftContent,
  publishArticleDraft,
  publishDraftDeps,
  serializeArticleDraft,
} from '../services/article-drafts.ts'
import { buildArticleMarkdown, renderableArticleBlocks } from '../services/article-export.ts'
import { resolveArticleMentions } from '../services/article-mentions.ts'
import {
  articleSelectorNames,
  articleWarningsField,
  mergeArticleContent,
  validateArticleContent,
} from '../services/article.ts'
import { autoshareSharedByHand } from '../services/autoshare-pending.ts'
import { publishChallengeShare } from '../services/challenge-share.ts'
import { createThreadDeps, type ThreadFederation } from '../services/challenge-thread-remote.ts'
import {
  dashboardShareTags,
  previewDashboardShare,
  resolveDashboardShare,
} from '../services/feed-dashboard-share.ts'
import { deliverFeedPostEdit } from '../services/feed-deliver-guard.ts'
import {
  exerciseShareTags,
  previewExerciseShare,
  resolveExerciseShare,
} from '../services/feed-exercise-share.ts'
import { editFeedPost, removeFeedPost } from '../services/feed-post-edit.ts'
import { listPostReactions } from '../services/feed-reactions.ts'
import {
  getFeedPage,
  getOwnFeedPost,
  normalizeFeedMessage,
  previewActivityShare,
  serializeFeedPost,
} from '../services/feed.ts'
import { serializeFollower } from '../services/followers.ts'
import { serializeFollowedTag, serializeFollowing, setFollowedTagNotify } from '../services/following.ts'
import { resolvePostMentions } from '../services/post-mentions.ts'
import { activityKindTag, articleTexts, resolvePostTags, retagPost } from '../services/post-tags.ts'
import { getSettings } from '../services/settings.ts'
import { DEFAULT_TAG_ACTOR_HOST } from '../services/tag-actor-host.ts'
import { createTextPostFor } from '../services/text-posts.ts'
import { getThreadSnapshot, listOwnPostReplies, MAX_POST_REPLIES } from '../services/timeline-replies.ts'
import { getTimelinePage, reactionTarget } from '../services/timeline.ts'
import { withTimeout } from '../services/with-timeout.ts'
import { errorResponse, jsonResponse, type McpServer, parameterError, untakenParameters } from './helpers.ts'

/** Map the `status` filter to the follower-list DB options. */
const followerStatusFilter = (status: 'accepted' | 'all' | 'pending'): { accepted?: boolean } => {
  if (status === 'pending') return { accepted: false }
  if (status === 'accepted') return { accepted: true }
  return {}
}

type PostsQuery = Omit<z.output<typeof listPostsToolSchema>, 'feed'>

const postFeedParameters: Record<PostFeed, { needs?: string[]; takes?: string[] }> = {
  mine: { takes: ['cursor', 'limit'] },
  person: { needs: ['person_id'], takes: ['limit'] },
  public_tag: { needs: ['tag'], takes: ['cursor'] },
  timeline: { takes: ['cursor', 'limit', 'tag'] },
}

export interface FeedToolsOptions {
  deliver?: FeedDeliver
  followActions?: FollowActions
  followerActions?: FollowerActions
  /** Outbound like ⭐ / boost 🔄 / reply 🗨 actions; absent → those tools report unavailable. */
  reactionActions?: ReactionActions
  /** Looks up a remote post or account by URL; absent, `resolve_fediverse_url` reports unavailable. */
  resolveFediverse?: ResolveFediverse
  apiBaseUrl?: string
  retroEnrichTimeline?: RetroEnrichTrigger
  /** Canonical web origin, to build a shared challenge's public URL (#994). */
  webHost?: string
  /** The posts of a person in the user's own timeline (`list_posts`); absent, the tool reports them unavailable. */
  listPersonPosts?: (user: string, personId: string, limit?: number) => Promise<PeopleResult<TimelineEntry[]>>
  /** The public tag pages (`list_posts`); absent, the tool reports none. */
  publicTagActions?: Pick<PublicTagActions, 'page'>
  /** The article preview (`preview_article`), with the chart data it draws from; absent, the tool reports unavailable. */
  previewArticle?: ArticlePreviewer
  /** The tag actor host: boosts by its accounts are hashtag feeds, left out of the counts of `list_posts` and `list_feed_post_reactions`. */
  tagActorHost?: () => Promise<string>
  /** How challenge comments are pushed and threads on other servers pulled. */
  threadFederation?: ThreadFederation
  /** How handles typed in an article's prose resolve to mentions; absent, none are looked up. */
  articleMentions?: ArticleMentionDeps
}

export const registerFeedTools = (server: McpServer, user: string, options: FeedToolsOptions = {}) => {
  const {
    apiBaseUrl,
    articleMentions,
    deliver,
    followActions,
    followerActions,
    listPersonPosts,
    previewArticle,
    publicTagActions,
    reactionActions,
    resolveFediverse,
    retroEnrichTimeline,
    tagActorHost = async () => DEFAULT_TAG_ACTOR_HOST,
    threadFederation,
    webHost,
  } = options
  const thread = webHost ? createThreadDeps({ deliver, webHost, ...threadFederation }) : undefined

  /** Answer a reaction toggle with the updated entry, or the failure as a tool error. */
  const reactionResult = (result: ReactionResult) =>
    result.ok ? jsonResponse(result.entry) : errorResponse(result.error)
  /** Answer a reply with the created post, or the failure as a tool error. */
  const replyResult = (result: ReplyResult) =>
    result.ok ? jsonResponse(result.post) : errorResponse(result.error)
  const postsOf: Record<PostFeed, (given: PostsQuery) => Promise<CallToolResult>> = {
    mine: async (given) => {
      const { cursor, limit } = feedPostsQuerySchema.parse(given)
      const settings = await getSettings(user).catch(() => null)
      return jsonResponse(
        await getFeedPage(user, limit, cursor, {
          origin: webHost,
          settings,
          tagActorHost: await tagActorHost(),
        }),
      )
    },
    person: async ({ limit, person_id = '' }) => {
      if (!listPersonPosts) return errorResponse('Posts of a person are not available')
      const result = await listPersonPosts(user, person_id, limit)
      return result.ok ? jsonResponse({ entries: result.value, success: true }) : errorResponse(result.error)
    },
    public_tag: async ({ cursor, tag = '' }) => {
      const result = publicTagActions ? await publicTagActions.page(tag, cursor) : { ok: false as const }
      return result.ok ? jsonResponse(result.page) : errorResponse(`No public page for #${tag}`)
    },
    timeline: async (given) => {
      const { cursor, limit, tag } = timelineQuerySchema.parse(given)
      const page = await getTimelinePage(user, limit, cursor, { origin: webHost, tag })
      retroEnrichTimeline?.(user)
      return jsonResponse(page)
    },
  }

  server.tool(
    'list_posts',
    `List posts, newest first: those you published, your home timeline, a public tag page, or the posts of one of your people. Page with \`cursor\` from the previous call's \`next_cursor\`.
- mine: the posts you have published to your feed, with their shared metric selection, series opt-in and visibility.
- timeline: posts received from the actors and hashtags you follow. \`tag\` lists only those carrying that hashtag. Each entry has its \`tags\`; a card boosted by a followed tag actor has \`boosted_by.tag\`, and one linking to a web page may have its preview in \`card\`.
- public_tag: the public page of \`tag\` (\`/tags/<tag>\`), which only tags the admin configured have: the public posts carrying it that this server's instance actor receives from the tag's actor on the tag actor host, and this server's own.
- person: the recent posts of the person \`person_id\` that are in your own timeline (only what you already received from their fediverse account), as \`entries\`, without paging. Fails for a person without a handle.`,
    { ...listPostsToolSchema.shape },
    async ({ feed, ...given }) => {
      const problem = parameterError(`feed "${feed}"`, given, postFeedParameters[feed])
      return problem ? errorResponse(problem) : postsOf[feed](given)
    },
  )

  server.tool(
    'get_feed_post',
    'Get one of the posts you published to your feed, by its id, at any visibility (also a followers-only one, which has no public page): the same shape as an entry of `list_posts` (feed mine).',
    { id: z.string().uuid().describe('Feed post ID') },
    async ({ id }) => {
      const post = await getOwnFeedPost(user, id, {
        origin: webHost,
        settings: await getSettings(user).catch(() => null),
        tagActorHost: await tagActorHost(),
      })
      return post == null ? errorResponse('Feed post not found') : jsonResponse(post)
    },
  )

  server.tool(
    'share_activity',
    'Publish an activity to your feed. `included_metrics` are the scalar summaries shared; `series_metrics` is a SEPARATE, explicit opt-in that also exposes those metrics on the public read-only series endpoint. Both default to empty (privacy-conservative) — a high-resolution series is far more revealing than an average, so only opt in deliberately. The post gets hashtags (federated, clickable on Mastodon): your default tags plus the activity type (e.g. `#aurboda #running`) unless `tags` replaces them; `#tags` typed in the message are always added. `mention_people` (person ids, off unless given) mentions people the activity was with who have a fediverse handle: the post tags and addresses their accounts and reads "with @handle"; nothing else about any person is published.',
    { activity_id: z.string().uuid().describe('The activity to share'), ...shareActivityBodySchema.shape },
    async ({ activity_id, ...body }) => {
      const activity = await getActivityById(user, activity_id)
      if (!activity) return errorResponse('Activity not found')
      const mentioned = await resolvePostMentions(user, activity, body.mention_people ?? [])
      if (!mentioned.ok) return errorResponse(mentioned.error)
      const message = normalizeFeedMessage(body.message) ?? null
      const record = await createFeedPost(user, {
        activity_id: activity.id ?? activity_id,
        include_chart: body.include_chart,
        include_exercise_trends: body.include_exercise_trends,
        include_exercises: body.include_exercises,
        include_map: body.include_map,
        included_metrics: body.included_metrics,
        mentions: mentioned.mentions,
        message,
        series_metrics: body.series_metrics,
        tags: await resolvePostTags(user, {
          explicit: body.tags,
          kindTag: activityKindTag(activity.activity_type),
          texts: [message],
        }),
        visibility: body.visibility,
      })
      // Fan out to followers (best-effort), same as the REST share route.
      deliver?.created(user, record, activity)
      await autoshareSharedByHand(user, record, activity.activity_type)
      return jsonResponse(await serializeFeedPost(user, record, { webHost }))
    },
  )

  server.tool(
    'preview_activity_share',
    'Preview what sharing an activity WOULD federate — the exact post text (HTML), its hashtags and resolved metric values for a given selection — without creating a post. Use before share_activity to show the user what leaves the instance.',
    { activity_id: z.string().uuid().describe('The activity to preview'), ...shareActivityBodySchema.shape },
    async ({ activity_id, ...body }) => {
      const activity = await getActivityById(user, activity_id)
      if (!activity) return errorResponse('Activity not found')
      const mentioned = await resolvePostMentions(user, activity, body.mention_people ?? [])
      if (!mentioned.ok) return errorResponse(mentioned.error)
      return jsonResponse(
        await previewActivityShare(
          user,
          activity,
          {
            include_exercise_trends: body.include_exercise_trends,
            include_exercises: body.include_exercises,
            included_metrics: body.included_metrics,
            mentions: mentioned.mentions,
            ...(body.message === undefined ? {} : { message: body.message }),
            ...(body.tags === undefined ? {} : { tags: body.tags }),
          },
          webHost,
        ),
      )
    },
  )

  server.tool(
    'update_feed_post',
    'Update a feed post (scalar metric selection, series opt-in, visibility, attachments, message, hashtags, mentioned people of an activity share). Only provided fields change. For a text post only `message` and `visibility` apply: `message` is its whole text, it cannot be cleared, and the handles and hashtags typed in the new text replace its mentions and tags.',
    { id: z.string().uuid().describe('Feed post ID'), ...updateFeedPostBodySchema.shape },
    async ({ id, ...sent }) => {
      const existing = await getFeedPostById(user, id)
      if (!existing) return errorResponse('Feed post not found')
      const edited = await editFeedPost({ articleMentions, deliver, thread }, user, existing, sent)
      if (!edited.ok) return errorResponse(edited.refusal.error)
      return jsonResponse(await serializeFeedPost(user, edited.record, { webHost }))
    },
  )

  server.tool(
    'share_challenge',
    "Publish a challenge INVITATION to your feed: your personal note (markdown) plus the challenge's canonical join-by-URL link. Pass exactly one of `challenge_id` (one of your own challenges) or `participation_id` (a challenge you joined, possibly hosted elsewhere) — the server resolves the linked name/URL itself.",
    { ...shareChallengeBodySchema.shape },
    async (body) => {
      const published = await publishChallengeShare(user, body, { deliver, thread, webHost })
      if (!published.ok) return errorResponse(published.error)
      return jsonResponse(await serializeFeedPost(user, published.record, { webHost }))
    },
  )

  server.tool(
    'share_exercise',
    "Publish one exercise's progress to your feed (one item value of one activity type, e.g. `sets.exercise` = `Bench Press` of `strength_training`): records and session count, the trend (with a trend image), optionally the last 5 sessions' sets, and a link to the exercise's public page only when it is published as a shared exercise. The data is resolved whenever the post is read. Use preview_exercise_share first to show what leaves the instance.",
    { ...shareExerciseBodySchema.shape },
    async (body) => {
      const resolved = await resolveExerciseShare(user, body, webHost)
      if (!resolved.ok) return errorResponse(resolved.error)
      const record = await createExercisePost(user, {
        exercise: resolved.exercise,
        include_chart: body.include_chart,
        message: normalizeFeedMessage(body.message) ?? null,
        tags: await exerciseShareTags(user, resolved.exercise, body),
        visibility: body.visibility,
      })
      deliver?.createdExercise(user, record)
      return jsonResponse(await serializeFeedPost(user, record, { webHost }))
    },
  )

  server.tool(
    'preview_exercise_share',
    'Preview what sharing an exercise WOULD federate — the exact post text (HTML) and the structured payload for the given opt-ins — without creating a post.',
    { ...shareExerciseBodySchema.shape },
    async (body) => {
      const preview = await previewExerciseShare(user, body, webHost)
      if (!preview.ok) return errorResponse(preview.error)
      return jsonResponse({ content: preview.content, structured: preview.structured, tags: preview.tags })
    },
  )

  server.tool(
    'share_dashboard_period',
    "Publish one FINISHED period of a period dashboard to your feed: the dashboard's widgets resolved for that period, with the change against the period before. Pass `dashboard_id` (one of your dashboards, from `list_shared_dashboards`) or omit it for the home dashboard; the dashboard must be a period dashboard, and `period` a finished period of its granularity: `2026-10` (month), `2026-W44` (ISO week) or `2026` (year). The post stores a snapshot of the dashboard's config at share time, so a later edit of the dashboard never changes it. A link to the dashboard's public page is included only when the dashboard is published (unlisted or public) and `include_link` is true; the home dashboard is never linked. Use preview_dashboard_period_share first to show what leaves the instance.",
    { ...shareDashboardPeriodBodySchema.shape },
    async (body) => {
      const resolved = await resolveDashboardShare(user, body, webHost)
      if (!resolved.ok) return errorResponse(resolved.error)
      const record = await createDashboardPost(user, {
        dashboard: resolved.dashboard,
        message: normalizeFeedMessage(body.message) ?? null,
        tags: await dashboardShareTags(user, resolved.dashboard, body),
        visibility: body.visibility,
      })
      deliver?.createdDashboard(user, record)
      return jsonResponse(await serializeFeedPost(user, record, { webHost }))
    },
  )

  server.tool(
    'preview_dashboard_period_share',
    "Preview what sharing a finished period of a period dashboard WOULD federate — the exact post text (HTML), the structured payload (the config snapshot and each widget's data for the period) and the hashtags — without creating a post. `dashboard_id` from `list_shared_dashboards`, or omitted for the home dashboard; `period` like `2026-10`, `2026-W44` or `2026`. The link is included only when the dashboard is published.",
    { ...shareDashboardPeriodBodySchema.shape },
    async (body) => {
      const preview = await previewDashboardShare(user, body, webHost)
      if (!preview.ok) return errorResponse(preview.error)
      return jsonResponse({ content: preview.content, structured: preview.structured, tags: preview.tags })
    },
  )

  server.tool(
    'create_text_post',
    'Publish a short TEXT POST to your feed: nothing but plain text, up to 2000 characters. It is public by default and federates immediately to your followers on Mastodon and other fediverse servers. The text is not markdown: line breaks are kept, web addresses become links, a typed `@user@host` that resolves to an account mentions (and notifies) it, and typed `#tags` become the hashtags of the post; no hashtags are added automatically. Edit it with `update_feed_post` and delete it with `delete_feed_post`. For a titled piece with formatting or charts use `create_article`; to share one activity use `share_activity`.',
    { ...createTextPostBodySchema.shape },
    async (body) => {
      const record = await createTextPostFor(articleMentions, user, body)
      deliver?.createdText(user, record)
      return jsonResponse(await serializeFeedPost(user, record, { webHost }))
    },
  )

  server.tool(
    'create_article',
    'Publish a long-form ARTICLE to your feed: a title, markdown prose, and inline chart blocks over locked time windows. `blocks` is an ordered list of `{type:"prose", markdown}` or `{type:"chart", metric, start?, end?, bucket?, caption?}`. A chart block over `[start, end]` re-resolves live against that window; omit its start/end to inherit `default_start`/`default_end`. A `{type:"challenge", challenge_url, caption?}` block embeds a challenge\'s live standings and a join link; take `challenge_url` from `list_challenges` (`share_url`) or from a joined challenge\'s URL. A `{type:"impact", activity, activity_type, window_minutes?, start?, end?, caption?}` block shows HRV, heart rate and stress before, during and after each session of one activity over its window (like `get_activity_impact` with `match: "exact"`); name `activity` exactly as `get_hrv_activities_correlation` lists it. Use this (not `share_activity`) for a written analysis spanning multiple charts. It publishes (and federates) immediately; to let the user review first, use `create_article_draft` instead. A fediverse handle typed in prose (`@user@host`) becomes a mention (linked, tagged and notified) when it resolves to an account; any other stays plain text. The answer carries `warnings` when the article shows readers something sensitive (a meal sensitivity or a person, by name); they never block anything.',
    { ...createArticleBodySchema.shape },
    async (body) => {
      const built = await validateArticleContent({
        blocks: body.blocks,
        default_end: body.default_end,
        default_start: body.default_start,
        title: body.title,
      })
      if (!built.ok) return errorResponse(built.error)
      const record = await createArticlePost(user, {
        article: built.article,
        mentions: await resolveArticleMentions(articleMentions, user, built.article),
        tags: await resolvePostTags(user, { explicit: body.tags, texts: articleTexts(built.article) }),
        visibility: body.visibility,
      })
      deliver?.createdArticle(user, record)
      return jsonResponse({
        ...(await serializeFeedPost(user, record, { webHost })),
        ...(await articleWarningsField(user, built.article.blocks)),
      })
    },
  )

  server.tool(
    'update_article',
    'Update an ARTICLE post (title, blocks, default window, visibility). Provided fields replace the stored ones; omitted fields are unchanged. The `blocks` array, when given, replaces the whole ordered block list. A fediverse handle typed in prose (`@user@host`) becomes a mention (linked, tagged and notified) when it resolves to an account; any other stays plain text, and a mention whose handle the edit removes is dropped. The answer carries `warnings` when the article shows readers something sensitive (a meal sensitivity or a person, by name); they never block anything.',
    { id: z.string().uuid().describe('Feed post ID'), ...updateArticleBodySchema.shape },
    async ({ id, ...body }) => {
      const existing = await getFeedPostById(user, id)
      if (!existing || existing.kind !== 'article' || existing.article == null) {
        return errorResponse('Article not found')
      }
      const built = await validateArticleContent(mergeArticleContent(existing.article, body), {
        stored: existing.article,
      })
      if (!built.ok) return errorResponse(built.error)
      const record = await updateFeedPost(user, id, {
        article: built.article,
        mentions: await resolveArticleMentions(articleMentions, user, built.article, existing.mentions),
        tags: retagPost({
          after: articleTexts(built.article),
          before: articleTexts(existing.article),
          explicit: body.tags,
          stored: existing.tags,
        }),
        visibility: body.visibility,
      })
      if (!record) return errorResponse('Article not found')
      deliverFeedPostEdit(deliver, user, record, existing)
      return jsonResponse({
        ...(await serializeFeedPost(user, record, { webHost })),
        ...(await articleWarningsField(user, built.article.blocks)),
      })
    },
  )

  server.tool(
    'create_article_draft',
    'Save an ARTICLE DRAFT: a private, unpublished article the user can keep working on in the web editor (or via `update_article_draft`) and publish when ready. A draft is never federated or shown on any feed. It may be incomplete — an empty title, a chart block without `metric`, a correlation block without `trigger`/`outcome`, an impact block without `activity`. `article` takes the same shape as `create_article` (`title`, `blocks`, `default_start`, `default_end`); `visibility` is the audience it gets once published. The answer carries `warnings` when the article shows readers something sensitive (a meal sensitivity or a person, by name); they never block anything.',
    { ...createArticleDraftBodySchema.shape },
    async ({ article, visibility }) => {
      const record = await createArticleDraft(user, {
        article: article ? normalizeArticleDraftContent(article) : emptyArticleDraftContent(),
        visibility,
      })
      return jsonResponse({
        ...serializeArticleDraft(record),
        ...(await articleWarningsField(user, record.article.blocks)),
      })
    },
  )

  server.tool(
    'update_article_draft',
    'Update an ARTICLE DRAFT (title, blocks, default window, visibility). Provided fields replace the stored ones; omitted fields are unchanged. The `blocks` array, when given, replaces the whole ordered block list. The draft stays private until `publish_article_draft`. The answer carries `warnings` when the article shows readers something sensitive (a meal sensitivity or a person, by name); they never block anything.',
    // The window bounds are re-declared without `.nullable()`: a nullable field makes
    // clients that validate the tool list (e.g. Claude) drop the whole tool.
    {
      id: z.string().uuid().describe('Draft ID'),
      ...updateArticleDraftBodySchema.shape,
      default_end: iso8601DateTimeSchema.optional().describe('Default window end (ISO 8601)'),
      default_start: iso8601DateTimeSchema.optional().describe('Default window start (ISO 8601)'),
      tags: postTagsInputSchema
        .optional()
        .describe(
          "Hashtags the article gets when published, replacing your default tags; omitted keeps the draft's. A draft given tags here cannot be set back to the default tags over MCP (the REST PATCH can, with `tags: null`)",
        ),
    },
    async ({ id, ...body }) => {
      const existing = await getArticleDraft(user, id)
      if (!existing) return errorResponse('Draft not found')
      const record = await updateArticleDraft(user, id, articleDraftPatch(existing.article, body))
      if (!record) return errorResponse('Draft not found')
      return jsonResponse({
        ...serializeArticleDraft(record),
        ...(await articleWarningsField(user, record.article.blocks)),
      })
    },
  )

  server.tool(
    'list_article_drafts',
    'List your private ARTICLE DRAFTS with their full content, most recently saved first, or get one by `id`. Drafts are never federated or shown on any feed. One draft carries `warnings` when the article shows readers something sensitive (a meal sensitivity or a person, by name); they never block anything.',
    { id: z.string().uuid().optional().describe('Only this draft, with its warnings') },
    async ({ id }) => {
      if (id === undefined) {
        return jsonResponse({ drafts: (await listArticleDrafts(user)).map(serializeArticleDraft) })
      }
      const record = await getArticleDraft(user, id)
      if (!record) return errorResponse('Draft not found')
      return jsonResponse({
        ...serializeArticleDraft(record),
        ...(await articleWarningsField(user, record.article.blocks)),
      })
    },
  )

  server.tool(
    'delete_article_draft',
    'Delete a private ARTICLE DRAFT by ID. Nothing was ever published from it, so nothing is retracted.',
    { id: z.string().uuid().describe('Draft ID') },
    async ({ id }) =>
      (await deleteArticleDraft(user, id))
        ? jsonResponse({ deleted: true, id })
        : errorResponse('Draft not found'),
  )

  server.tool(
    'publish_article_draft',
    "Publish an ARTICLE DRAFT to your feed (and federate it): validates it exactly like `create_article` — a title, a metric on every chart, trigger and outcome on every correlation, and a time window for each — and on success creates the article post and deletes the draft. Handles typed in its prose are resolved to mentions as in `create_article`. An incomplete draft is refused with the reason and kept. `visibility` overrides the draft's own. The answer carries `warnings` when the article shows readers something sensitive (a meal sensitivity or a person, by name); they never block anything.",
    { id: z.string().uuid().describe('Draft ID'), ...publishArticleDraftBodySchema.shape },
    async ({ id, ...body }) => {
      const result = await publishArticleDraft(user, id, body, publishDraftDeps(articleMentions))
      if (!result.ok) return errorResponse(result.error)
      deliver?.createdArticle(user, result.post)
      return jsonResponse({
        ...(await serializeFeedPost(user, result.post, { webHost })),
        ...(await articleWarningsField(user, result.post.article?.blocks ?? [])),
      })
    },
  )

  server.tool(
    'preview_article',
    "Preview what an ARTICLE (or an unfinished draft) WOULD federate, creating nothing: the Note `content` HTML, its title `name`, tags and numbered figure `attachments` (alt text, and whether Mastodon shows each: it keeps the first 4), `publish_error` (what still keeps it from publishing, or null), and `mastodon`: an emulation of Mastodon's web UI — the content after Mastodon's sanitiser without the trailing hashtag paragraph, and the hashtag bar — plus `notes` on what Mastodon changes for this post. Only complete blocks are previewed. Handles typed in prose are not resolved here and show as plain text. `include_images` also returns each shown figure as SVG markup (`image_svg`, null when the block has no data to draw); it is meant for UIs. The answer carries `warnings` when the article shows readers something sensitive (a meal sensitivity or a person, by name); they never block anything.",
    { ...previewArticleBodySchema.shape },
    async (body) => {
      if (!previewArticle) return errorResponse('Article preview is not available')
      return jsonResponse(await previewArticle(user, body))
    },
  )

  server.tool(
    'export_article_markdown',
    'Export a published ARTICLE as paste-ready markdown for a text-only destination (e.g. r/QuantifiedSelf): the title, the prose blocks verbatim, and one image link per chart, correlation, challenge or impact block pointing at its rendered PNG. Paste the result and add your own write-up around the linked charts.',
    { id: z.string().uuid().describe('Feed post ID (must be an article)') },
    async ({ id }) => {
      const post = await getFeedPostById(user, id)
      if (!post || post.kind !== 'article' || post.article == null) return errorResponse('Article not found')
      // Export targets a public paste; a followers-only article's images need its
      // private token, so refuse rather than leak it (parity with the REST route).
      if (!isPubliclyVisible(post.visibility)) {
        return errorResponse(
          'A followers-only article can’t be exported — its charts need a private link. Make it public or unlisted first.',
        )
      }
      if (!apiBaseUrl) return errorResponse('Export is not available')
      const markdown = buildArticleMarkdown(
        apiBaseUrl,
        user,
        post.id,
        post.visibility,
        post.image_token,
        post.updated_at,
        post.article,
        // Blocks whose image would 404 (no data) get a note, not a dead link (#974).
        await renderableArticleBlocks(user, post.id, post.article),
        await articleSelectorNames(user, post.article.blocks),
      )
      return jsonResponse({ markdown })
    },
  )

  server.tool(
    'delete_feed_post',
    'Delete a feed post of any kind (activity share, article, or challenge) by ID. Unpublishes it and stops its public series from resolving.',
    { id: z.string().uuid().describe('Feed post ID') },
    async ({ id }) => {
      const existing = await getFeedPostById(user, id)
      if (!existing || !(await removeFeedPost({ deliver, thread }, user, existing))) {
        return errorResponse('Feed post not found')
      }
      return jsonResponse({ deleted: true, id })
    },
  )

  const followsOf: Record<FollowKind, (status?: FollowerStatus) => Promise<unknown[]>> = {
    followers: async (status = 'all') =>
      (await listFeedFollowers(user, followerStatusFilter(status))).map(serializeFollower),
    following: async () => (await listFeedFollowing(user)).map(serializeFollowing),
    tags: async () =>
      (await listFeedFollowedTags(user)).flatMap((record) => serializeFollowedTag(record) ?? []),
  }

  server.tool(
    'list_follows',
    `List the accounts you follow, the accounts that follow you, or the hashtags you follow.
- following: accepted and pending, each with its handle, display name and acceptance state.
- followers: each with its handle, display name and acceptance state. \`status\` narrows it to \`pending\` follow requests or \`accepted\` followers. Requests are pending only when you have enabled manual follower approval.
- tags: accepted and pending. Each is the follow of its tag actor (e.g. \`running@tags.pub\`) and has a \`notify_on_post\` bell (on by default) for new posts arriving through it, which \`set_followed_tag_notify\` changes.`,
    { ...listFollowsToolSchema.shape },
    async ({ kind, status }) => {
      const untaken = untakenParameters(`kind "${kind}"`, { status }, kind === 'followers' ? ['status'] : [])
      return untaken ? errorResponse(untaken) : jsonResponse(await followsOf[kind](status))
    },
  )

  server.tool(
    'get_post_replies',
    `The replies to one post, by its \`id\`: one of your own feed posts, or an entry of your home timeline.
- Your own post: a list of the latest 100 comments this instance holds under it, oldest first. These are the replies remote actors delivered to you, without a network fetch. Each is a full timeline entry, so it carries your like and boost state and can itself be replied to with \`reply_to_timeline_post\`.
- A timeline entry: an object with \`replies\`, a bounded snapshot from the origin server of the post, with YOUR OWN replies to the same post merged in (\`mine: true\`). \`partial: true\` means the fetch budget ran out before the thread did; \`fetched: false\` means the thread could not be read at all, and an empty list then means unknown, not empty.`,
    { id: z.string().uuid().describe('Feed post ID, or home-timeline entry ID') },
    async ({ id }) => {
      if (!webHost) return errorResponse('Replies are not available')
      if ((await getFeedPostById(user, id)) != null) {
        return jsonResponse(await listOwnPostReplies(user, webHost, id, MAX_POST_REPLIES))
      }
      const entry = await getTimelineEntryById(user, id)
      if (entry == null) return errorResponse('No feed post of yours and no timeline entry has this ID')
      // A boost card stands for the ORIGINAL Note — the same target a like or a
      // reply resolves.
      const result = await withTimeout(
        getThreadSnapshot(user, webHost, reactionTarget(entry)),
        REPLIES_TIMEOUT_MS,
      ).catch(() => ({ fetched: false, partial: true, replies: [] }))
      return jsonResponse(result)
    },
  )

  server.tool(
    'reply_to_timeline_post',
    "Reply 🗨 to a post in your home timeline, by the entry's local `id` from `list_posts` (feed timeline). Publishes a reply post (an AS2 `Create{Note}` with `inReplyTo` and a `Mention` of the author) delivered to your followers AND the author's inbox. `visibility` defaults to `unlisted`, the Mastodon convention for replies. Returns the created feed post.",
    {
      id: z.string().uuid().describe('Home-timeline entry id (the `id` from list_posts, feed timeline)'),
      ...replyToPostBodySchema.shape,
    },
    async ({ id, ...body }) => {
      if (!reactionActions) return errorResponse('Replies are not available')
      return replyResult(await reactionActions.reply(user, id, body))
    },
  )

  server.tool(
    'like_timeline_post',
    "Favourite (AS2 `Like`) a post in your home timeline, by the entry's local `id` from `list_posts` (feed timeline). Delivers the Like to the post author. Idempotent — liking twice changes nothing. Returns the updated entry (`liked: true`).",
    { id: z.string().uuid().describe('Home-timeline entry id (the `id` from list_posts, feed timeline)') },
    async ({ id }) => {
      if (!reactionActions) return errorResponse('Reactions are not available')
      return reactionResult(await reactionActions.like(user, id))
    },
  )

  server.tool(
    'unlike_timeline_post',
    "Remove your favourite from a home-timeline post (delivers an `Undo{Like}`), by the entry's local `id`. Idempotent — unliking something you never liked changes nothing.",
    { id: z.string().uuid().describe('Home-timeline entry id (the `id` from list_posts, feed timeline)') },
    async ({ id }) => {
      if (!reactionActions) return errorResponse('Reactions are not available')
      return reactionResult(await reactionActions.unlike(user, id))
    },
  )

  server.tool(
    'boost_timeline_post',
    'Boost (AS2 `Announce`, Mastodon "reblog") a post in your home timeline, by the entry\'s local `id` from `list_posts` (feed timeline). The boost is public and is delivered to your followers AND the post author. Idempotent. Returns the updated entry (`boosted: true`).',
    { id: z.string().uuid().describe('Home-timeline entry id (the `id` from list_posts, feed timeline)') },
    async ({ id }) => {
      if (!reactionActions) return errorResponse('Reactions are not available')
      return reactionResult(await reactionActions.boost(user, id))
    },
  )

  server.tool(
    'unboost_timeline_post',
    "Retract your boost of a home-timeline post (delivers an `Undo{Announce}`), by the entry's local `id`. Idempotent.",
    { id: z.string().uuid().describe('Home-timeline entry id (the `id` from list_posts, feed timeline)') },
    async ({ id }) => {
      if (!reactionActions) return errorResponse('Reactions are not available')
      return reactionResult(await reactionActions.unboost(user, id))
    },
  )

  server.tool(
    'list_feed_post_reactions',
    'List who favourited, boosted or quoted one of YOUR feed posts (by feed post id), newest first. Likes and boosts are the `Like`/`Announce` remote servers push; a quote (kind `quote`, with the quoting post in `url`) is one whose FEP-044f quote request we approved. A reaction with no resolvable actor still counts. Boosts by hashtag accounts on the tag actor host (a tag feed listing the post) are left out.',
    { id: z.string().uuid().describe('Feed post ID') },
    async ({ id }) => {
      if ((await getFeedPostById(user, id)) == null) return errorResponse('Feed post not found')
      return jsonResponse(await listPostReactions(user, id, await tagActorHost()))
    },
  )

  server.tool(
    'resolve_fediverse_url',
    "Open a post or account on another server by its URL, or an account by its handle. Only looks it up, and stores a post (outside your home timeline) so it can be acted on: nothing is followed, liked or sent. `kind` is `account` (then `follow_actor` with the account's `actor_uri` follows it) or `post` (then `like_timeline_post`, `boost_timeline_post` and `reply_to_timeline_post` take the entry's `id`).",
    { ...resolveFediverseBodySchema.shape },
    async ({ uri }) => {
      if (!resolveFediverse) return errorResponse('Looking up remote posts is not available')
      const result = await resolveFediverse(user, uri)
      if (!result.ok) return errorResponse(result.error)
      return jsonResponse(
        result.kind === 'account'
          ? { account: result.account, kind: result.kind }
          : { entry: result.entry, kind: result.kind },
      )
    },
  )

  server.tool(
    'follow_actor',
    'Follow a fediverse actor so their posts arrive in your feed. `handle` is `@user@host`, `user@host`, or an actor URL. Sends a Follow; the follow is `pending` until the remote server accepts it.',
    { ...followActorBodySchema.shape },
    async ({ handle }) => {
      if (!followActions) return errorResponse('Following is not available')
      const result = await followActions.follow(user, handle)
      if (!result.ok) return errorResponse(result.error)
      return jsonResponse(serializeFollowing(result.record))
    },
  )

  server.tool(
    'unfollow_actor',
    'Unfollow an actor by the local follow id (from `list_follows`, kind following). Sends an Undo{Follow} and removes them from your following list.',
    { id: z.string().uuid().describe('Local follow id (the `id` from list_follows, kind following)') },
    async ({ id }) => {
      if (!followActions) return errorResponse('Following is not available')
      const removed = await followActions.unfollow(user, id)
      if (!removed) return errorResponse('Not following that actor')
      return jsonResponse({ id, unfollowed: true })
    },
  )

  server.tool(
    'follow_tag',
    'Follow a hashtag, e.g. `#running`: follows the tag actor `<tag>@<tag actor host>` (default `running@tags.pub`), which boosts every public post it sees carrying that hashtag into your home timeline. Pending until the tag actor accepts; new posts arriving through it notify you until you turn that off with `set_followed_tag_notify`. Filter the timeline to it with the `tag` of `list_posts`.',
    { ...followTagBodySchema.shape },
    async ({ tag }) => {
      if (!followActions) return errorResponse('Following is not available')
      const result = await followActions.followTag(user, tag)
      if (!result.ok) return errorResponse(result.error)
      return jsonResponse(serializeFollowedTag(result.record))
    },
  )

  server.tool(
    'unfollow_tag',
    'Unfollow a hashtag (by the tag, with or without `#`). Sends an Undo{Follow} to its tag actor and removes the posts it boosted from your timeline.',
    { ...followTagBodySchema.shape },
    async ({ tag }) => {
      if (!followActions) return errorResponse('Following is not available')
      const removed = await followActions.unfollowTag(user, tag)
      if (!removed) return errorResponse('Not following that tag')
      return jsonResponse({ tag, unfollowed: true })
    },
  )

  server.tool(
    'set_followed_tag_notify',
    'Enable or disable notifications for new posts arriving through a followed hashtag (by the tag, with or without `#`). On by default; turn it off for a busy tag you still want in your timeline.',
    {
      tag: followTagBodySchema.shape.tag.describe('The followed hashtag, with or without `#`'),
      ...updateFollowingBodySchema.shape,
    },
    async ({ notify_on_post, tag }) => {
      const record = await setFollowedTagNotify(user, tag, notify_on_post)
      const followedTag = record == null ? null : serializeFollowedTag(record)
      if (followedTag == null) return errorResponse('Not following that tag')
      return jsonResponse(followedTag)
    },
  )

  server.tool(
    'set_following_notify',
    'Enable or disable notifications for new posts from a followed actor (by the local follow id from `list_follows`, kind following).',
    {
      id: z.string().uuid().describe('Local follow id (the `id` from list_follows, kind following)'),
      ...updateFollowingBodySchema.shape,
    },
    async ({ id, notify_on_post }) => {
      const record = await updateFeedFollowingNotify(user, id, notify_on_post)
      if (!record) return errorResponse('Not following that actor')
      return jsonResponse(serializeFollowing(record))
    },
  )

  server.tool(
    'approve_follower',
    'Approve a pending follow request by the local follower id (from `list_follows`, kind followers). Marks them an accepted follower and sends the Accept.',
    { id: z.string().uuid().describe('Local follower id (the `id` from list_follows, kind followers)') },
    async ({ id }) => {
      if (!followerActions) return errorResponse('Follower management is not available')
      const follower = await followerActions.approve(user, id)
      if (!follower) return errorResponse('No such follower')
      return jsonResponse(follower)
    },
  )

  server.tool(
    'reject_follower',
    'Reject a pending follow request, or remove an existing follower, by the local follower id (from `list_follows`, kind followers). Sends a Reject and drops them.',
    { id: z.string().uuid().describe('Local follower id (the `id` from list_follows, kind followers)') },
    async ({ id }) => {
      if (!followerActions) return errorResponse('Follower management is not available')
      const removed = await followerActions.reject(user, id)
      if (!removed) return errorResponse('No such follower')
      return jsonResponse({ id, rejected: true })
    },
  )
}
