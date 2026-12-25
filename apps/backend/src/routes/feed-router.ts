/**
 * The acting user comes from `req.user` (not the path), like the other
 * owner-facing routers; the public read surface lives in `feed-public-router.ts`.
 */
import {
  type ArticleDraftResponse,
  type ArticleDraftsResponse,
  type ArticleExportResponse,
  type BaseResponse,
  type CreateArticleBody,
  type CreateTextPostBody,
  createArticleBodySchema,
  createTextPostBodySchema,
  type CreateArticleDraftBody,
  type PostMention,
  createArticleDraftBodySchema,
  type DashboardSharePreviewResponse,
  type FeedPostReactionsResponse,
  type FeedPostRepliesResponse,
  type FeedPostResponse,
  type FeedPostsQuery,
  feedPostsQuerySchema,
  type FeedPostsResponse,
  type ReplyToPostBody,
  replyToPostBodySchema,
  type ShareActivityBody,
  shareActivityBodySchema,
  type SharePreviewResponse,
  type ShareChallengeBody,
  shareChallengeBodySchema,
  type ShareDashboardPeriodBody,
  shareDashboardPeriodBodySchema,
  type ShareExerciseBody,
  shareExerciseBodySchema,
  type ExerciseSharePreviewResponse,
  type PublishArticleDraftBody,
  publishArticleDraftBodySchema,
  type ArticlePreviewResponse,
  type PreviewArticleBody,
  previewArticleBodySchema,
  type TimelineEntryResponse,
  type TimelineQuery,
  timelineQuerySchema,
  type TimelineRepliesResponse,
  type TimelineResponse,
  type UnknownPeopleError,
  type UpdateArticleBody,
  updateArticleBodySchema,
  type UpdateArticleDraftBody,
  updateArticleDraftBodySchema,
  type UpdateFeedPostBody,
  updateFeedPostBodySchema,
} from '@aurboda/api-spec'

import type { Activity, FeedPostRecord, FeedQuoteAuthorizationRecord } from '../db/index.ts'
import type { ResolvedInbox } from '../services/activitypub/deliver.ts'
import type { ArticleMentionDeps } from '../services/article-mentions.ts'
import type { ArticlePreviewer } from '../services/article-preview.ts'
import type { ReactionActions, ReactionResult } from '../services/feed-reactions.ts'
import type { RetroEnrichTrigger } from '../services/timeline-retro-enrich.ts'

import {
  createArticleDraft,
  createArticlePost,
  createDashboardPost,
  createExercisePost,
  createFeedPost,
  deleteArticleDraft,
  deleteFeedPostWithQuotes,
  getActivityById,
  getArticleDraft,
  getFeedPostById,
  getTimelineEntryById,
  listArticleDrafts,
  updateArticleDraft,
  updateFeedPost,
} from '../db/index.ts'
import { refusalBody } from '../services/activity-people.ts'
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
  followPostDeleteInThread,
  followPostEditInThread,
  THREAD_VISIBILITY_LOCKED_MESSAGE,
  threadVisibilityLocked,
} from '../services/challenge-thread.ts'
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
import { listPostReactions } from '../services/feed-reactions.ts'
import {
  getFeedPage,
  getOwnFeedPost,
  normalizeFeedMessage,
  previewActivityShare,
  serializeFeedPost,
} from '../services/feed.ts'
import { resolveEditedPostMentions, resolvePostMentions } from '../services/post-mentions.ts'
import {
  activityKindTag,
  articleTexts,
  loadEditedPostTags,
  resolvePostTags,
  retagPost,
} from '../services/post-tags.ts'
import { getSettings } from '../services/settings.ts'
import { DEFAULT_TAG_ACTOR_HOST } from '../services/tag-actor-host.ts'
import { createTextPostFor, textPostEdit } from '../services/text-posts.ts'
import { getThreadSnapshot, listOwnPostReplies, MAX_POST_REPLIES } from '../services/timeline-replies.ts'
import { getTimelinePage, reactionTarget } from '../services/timeline.ts'
import { withTimeout } from '../services/with-timeout.ts'
import { type AnyMiddleware, type TypedRouter, typedRouter } from '../typed-router.ts'
import { UUID_RE } from '../utils.ts'
import { validateBody, validateQuery } from '../validation.ts'

/**
 * Fire-and-forget federation delivery hooks for the feed-post lifecycle,
 * injected so the router + MCP tools stay decoupled from the ActivityPub layer
 * (and testable without it). Each impl signs + fans the corresponding activity
 * out to the user's followers: `created` → `Create`, `updated` → `Update`,
 * `deleted` → `Delete{Tombstone}`.
 *
 * `created` receives the activity because the share handler already resolved it
 * (for the 404 check), so there's no double fetch. `updated`/`deleted` take only
 * the post: their implementation resolves whatever it needs *inside* the
 * fire-and-forget boundary, so a post-mutation lookup can never turn a
 * successful edit/delete into a 500.
 */
export interface FeedDeliver {
  created: (user: string, post: FeedPostRecord, activity: Activity) => void
  /** `droppedMentions` are the accounts the edit stopped mentioning, sent the `Update` as well. */
  updated: (user: string, post: FeedPostRecord, droppedMentions?: PostMention[]) => void
  /** `stamps` are the post's FEP-044f quote approvals, read before the delete dropped them. */
  deleted: (user: string, post: FeedPostRecord, stamps: FeedQuoteAuthorizationRecord[]) => void
  createdArticle: (user: string, post: FeedPostRecord) => void
  /** `droppedMentions` are the accounts the edit stopped mentioning, sent the `Update` as well. */
  updatedArticle: (user: string, post: FeedPostRecord, droppedMentions?: PostMention[]) => void
  createdText: (user: string, post: FeedPostRecord) => void
  /** `droppedMentions` are the accounts the edit stopped mentioning, sent the `Update` as well. */
  updatedText: (user: string, post: FeedPostRecord, droppedMentions?: PostMention[]) => void
  createdChallenge: (user: string, post: FeedPostRecord) => void
  updatedChallenge: (user: string, post: FeedPostRecord) => void
  createdExercise: (user: string, post: FeedPostRecord) => void
  updatedExercise: (user: string, post: FeedPostRecord) => void
  createdDashboard: (user: string, post: FeedPostRecord) => void
  updatedDashboard: (user: string, post: FeedPostRecord) => void
  /**
   * Fan a fresh reply out to followers AND the inbox of the author it answers —
   * `authorInbox` being the one the reply handler already resolved (#1108).
   */
  createdReply: (user: string, post: FeedPostRecord, authorInbox?: ResolvedInbox) => void
  /** Federate a reply edit as an `Update`, to the same recipients. */
  updatedReply: (user: string, post: FeedPostRecord) => void
}

/**
 * Map a reaction toggle's outcome to its HTTP status + body. Pure, so the four
 * toggle routes below stay one-liners that differ only in which action they call.
 */
const reactionResponse = (result: ReactionResult): { status: number; body: TimelineEntryResponse } =>
  result.ok
    ? { body: { entry: result.entry, success: true }, status: 200 }
    : { body: { error: result.error, success: false }, status: result.status }

export const createFeedRouter = (
  authMiddleware: AnyMiddleware,
  deliver?: FeedDeliver,
  apiBaseUrl?: string,
  retroEnrichTimeline?: RetroEnrichTrigger,
  /** Canonical web origin, to build a shared challenge's public URL (#994). */
  webHost?: string,
  /** Outbound like ⭐ / boost 🔄 / reply 🗨 actions; absent → those routes answer 503. */
  reactions?: ReactionActions,
  /** The article preview, with the chart data it draws from; absent → that route answers 503. */
  previewArticle?: ArticlePreviewer,
  /** Boosts by accounts on this host are hashtag feeds: left out of `boost_count` and the reactions list. */
  tagActorHost: () => Promise<string> = async () => DEFAULT_TAG_ACTOR_HOST,
  /** How challenge comments are pushed and threads on other servers pulled. */
  threadFederation: ThreadFederation = {},
  /** How handles typed in an article's prose resolve to mentions; absent, none are looked up. */
  articleMentions?: ArticleMentionDeps,
): TypedRouter => {
  const router = typedRouter()
  const thread = webHost ? createThreadDeps({ deliver, webHost, ...threadFederation }) : undefined

  router.get<Record<string, never>, FeedPostsResponse, unknown, FeedPostsQuery>(
    '/',
    authMiddleware,
    validateQuery(feedPostsQuerySchema),
    async (req, res) => {
      const user = req.user!
      const settings = await getSettings(user).catch(() => null)
      const { next_cursor, posts } = await getFeedPage(user, req.query.limit, req.query.cursor, {
        includeStructured: true,
        origin: webHost,
        settings,
        tagActorHost: await tagActorHost(),
      })
      res.json({ next_cursor, posts, success: true })
    },
  )

  router.get<Record<string, never>, TimelineResponse, unknown, TimelineQuery>(
    '/timeline',
    authMiddleware,
    validateQuery(timelineQuerySchema),
    async (req, res) => {
      const user = req.user!
      const { entries, next_cursor } = await getTimelinePage(user, req.query.limit, req.query.cursor, {
        origin: webHost,
        tag: req.query.tag,
      })
      retroEnrichTimeline?.(user)
      res.json({ entries, next_cursor, success: true })
    },
  )

  // Live snapshot of a timeline post's reply thread (#1060), with the reader's
  // OWN replies to the same object merged in. Nothing is stored; `no-store`
  // because the origin's thread changes under us. Bounded fetch budget inside,
  // plus a hard timeout so a slow origin can't pin the request. `fetched: false`
  // says the origin's thread couldn't be read at all — an empty list then means
  // "unknown", not "no replies" (#1065).
  router.get<{ id: string }, TimelineRepliesResponse>(
    '/timeline/:id/replies',
    authMiddleware,
    async (req, res) => {
      const user = req.user!
      const notFound = { error: 'Not found', fetched: false, partial: false, replies: [], success: false }
      if (!UUID_RE.test(req.params.id)) return res.status(404).json(notFound)
      const entry = await getTimelineEntryById(user, req.params.id)
      if (entry == null) return res.status(404).json(notFound)
      if (!webHost) {
        return res.status(503).json({ ...notFound, error: 'Replies are not available' })
      }
      // A boost card stands for the ORIGINAL Note, so its thread is the
      // original's — the same target a like or a reply resolves.
      const snapshot = await withTimeout(
        getThreadSnapshot(user, webHost, reactionTarget(entry)),
        REPLIES_TIMEOUT_MS,
      ).catch(() => ({ fetched: false, partial: true, replies: [] }))
      res.setHeader('Cache-Control', 'no-store')
      res.json({ ...snapshot, success: true })
    },
  )

  // Reply 🗨 to one home-timeline post, addressed by the entry's LOCAL id (what
  // the card has). Publishes a `reply` feed post and delivers its
  // `Create{Note inReplyTo}` to followers AND the answered author's inbox.
  // Registered before the generic `/:postId` routes.
  router.post<{ id: string }, FeedPostResponse, ReplyToPostBody>(
    '/timeline/:id/reply',
    authMiddleware,
    validateBody(replyToPostBodySchema),
    async (req, res) => {
      if (!reactions) return res.status(503).json({ error: 'Replies are not available', success: false })
      if (!UUID_RE.test(req.params.id)) return res.status(404).json({ error: 'Not found', success: false })
      const result = await reactions.reply(req.user!, req.params.id, req.body)
      if (!result.ok) return res.status(result.status).json({ error: result.error, success: false })
      res.json({ post: result.post, success: true })
    },
  )

  // Like ⭐ / boost 🔄 one home-timeline post, addressed by the entry's LOCAL id
  // (what the card has). All four are idempotent: a repeat POST returns the entry
  // unchanged and delivers nothing, a DELETE of a reaction that isn't there is a
  // no-op. Registered before the generic `/:postId` routes.
  router.post<{ id: string }, TimelineEntryResponse>(
    '/timeline/:id/like',
    authMiddleware,
    async (req, res) => {
      if (!reactions) return res.status(503).json({ error: 'Reactions are not available', success: false })
      if (!UUID_RE.test(req.params.id)) return res.status(404).json({ error: 'Not found', success: false })
      const { body, status } = reactionResponse(await reactions.like(req.user!, req.params.id))
      res.status(status).json(body)
    },
  )

  router.delete<{ id: string }, TimelineEntryResponse>(
    '/timeline/:id/like',
    authMiddleware,
    async (req, res) => {
      if (!reactions) return res.status(503).json({ error: 'Reactions are not available', success: false })
      if (!UUID_RE.test(req.params.id)) return res.status(404).json({ error: 'Not found', success: false })
      const { body, status } = reactionResponse(await reactions.unlike(req.user!, req.params.id))
      res.status(status).json(body)
    },
  )

  router.post<{ id: string }, TimelineEntryResponse>(
    '/timeline/:id/boost',
    authMiddleware,
    async (req, res) => {
      if (!reactions) return res.status(503).json({ error: 'Reactions are not available', success: false })
      if (!UUID_RE.test(req.params.id)) return res.status(404).json({ error: 'Not found', success: false })
      const { body, status } = reactionResponse(await reactions.boost(req.user!, req.params.id))
      res.status(status).json(body)
    },
  )

  router.delete<{ id: string }, TimelineEntryResponse>(
    '/timeline/:id/boost',
    authMiddleware,
    async (req, res) => {
      if (!reactions) return res.status(503).json({ error: 'Reactions are not available', success: false })
      if (!UUID_RE.test(req.params.id)) return res.status(404).json({ error: 'Not found', success: false })
      const { body, status } = reactionResponse(await reactions.unboost(req.user!, req.params.id))
      res.status(status).json(body)
    },
  )

  // Article drafts: private, never federated (a separate table, so no feed or
  // public listing can see one). Registered before the generic `/:postId` routes.
  router.get<Record<string, never>, ArticleDraftsResponse>(
    '/article-drafts',
    authMiddleware,
    async (req, res) => {
      const drafts = await listArticleDrafts(req.user!)
      res.json({ drafts: drafts.map(serializeArticleDraft), success: true })
    },
  )

  router.post<Record<string, never>, ArticleDraftResponse, CreateArticleDraftBody>(
    '/article-drafts',
    authMiddleware,
    validateBody(createArticleDraftBodySchema),
    async (req, res) => {
      const record = await createArticleDraft(req.user!, {
        article: req.body.article
          ? normalizeArticleDraftContent(req.body.article)
          : emptyArticleDraftContent(),
        visibility: req.body.visibility,
      })
      res.json({
        draft: serializeArticleDraft(record),
        ...(await articleWarningsField(req.user!, record.article.blocks)),
        success: true,
      })
    },
  )

  router.get<{ id: string }, ArticleDraftResponse>(
    '/article-drafts/:id',
    authMiddleware,
    async (req, res) => {
      const record = UUID_RE.test(req.params.id) ? await getArticleDraft(req.user!, req.params.id) : null
      if (!record) return res.status(404).json({ error: 'Draft not found', success: false })
      res.json({
        draft: serializeArticleDraft(record),
        ...(await articleWarningsField(req.user!, record.article.blocks)),
        success: true,
      })
    },
  )

  router.patch<{ id: string }, ArticleDraftResponse, UpdateArticleDraftBody>(
    '/article-drafts/:id',
    authMiddleware,
    validateBody(updateArticleDraftBodySchema),
    async (req, res) => {
      const user = req.user!
      const existing = UUID_RE.test(req.params.id) ? await getArticleDraft(user, req.params.id) : null
      if (!existing) return res.status(404).json({ error: 'Draft not found', success: false })
      const record = await updateArticleDraft(
        user,
        existing.id,
        articleDraftPatch(existing.article, req.body),
      )
      if (!record) return res.status(404).json({ error: 'Draft not found', success: false })
      res.json({
        draft: serializeArticleDraft(record),
        ...(await articleWarningsField(user, record.article.blocks)),
        success: true,
      })
    },
  )

  router.delete<{ id: string }, BaseResponse>('/article-drafts/:id', authMiddleware, async (req, res) => {
    const deleted = UUID_RE.test(req.params.id) && (await deleteArticleDraft(req.user!, req.params.id))
    if (!deleted) return res.status(404).json({ error: 'Draft not found', success: false })
    res.json({ success: true })
  })

  router.post<{ id: string }, FeedPostResponse, PublishArticleDraftBody>(
    '/article-drafts/:id/publish',
    authMiddleware,
    validateBody(publishArticleDraftBodySchema),
    async (req, res) => {
      const user = req.user!
      if (!UUID_RE.test(req.params.id)) {
        return res.status(404).json({ error: 'Draft not found', success: false })
      }
      const result = await publishArticleDraft(
        user,
        req.params.id,
        req.body,
        publishDraftDeps(articleMentions),
      )
      if (!result.ok) return res.status(result.status).json({ error: result.error, success: false })
      deliver?.createdArticle(user, result.post)
      res.json({
        post: await serializeFeedPost(user, result.post, { webHost }),
        ...(await articleWarningsField(user, result.post.article?.blocks ?? [])),
        success: true,
      })
    },
  )

  // Who liked, boosted or quoted one of the owner's OWN posts (newest first). Registered
  // before the generic `/:postId` routes so `reactions` is never read as a verb
  // on a post id.
  router.get<{ postId: string }, FeedPostReactionsResponse>(
    '/:postId/reactions',
    authMiddleware,
    async (req, res) => {
      const user = req.user!
      if (!UUID_RE.test(req.params.postId)) {
        return res.status(404).json({ error: 'Feed post not found', reactions: [], success: false })
      }
      if ((await getFeedPostById(user, req.params.postId)) == null) {
        return res.status(404).json({ error: 'Feed post not found', reactions: [], success: false })
      }
      res.json({
        reactions: await listPostReactions(user, req.params.postId, await tagActorHost()),
        success: true,
      })
    },
  )

  // The comments under one of the owner's OWN posts: the replies this instance
  // already holds as timeline entries (any actor's Note answering an existing
  // own post is admitted on ingest — #1060), the latest 100 oldest first. No network.
  router.get<{ postId: string }, FeedPostRepliesResponse>(
    '/:postId/replies',
    authMiddleware,
    async (req, res) => {
      const user = req.user!
      if (!UUID_RE.test(req.params.postId)) {
        return res.status(404).json({ error: 'Feed post not found', replies: [], success: false })
      }
      if (!webHost) {
        return res.status(503).json({ error: 'Replies are not available', replies: [], success: false })
      }
      if ((await getFeedPostById(user, req.params.postId)) == null) {
        return res.status(404).json({ error: 'Feed post not found', replies: [], success: false })
      }
      const replies = await listOwnPostReplies(user, webHost, req.params.postId, MAX_POST_REPLIES)
      res.json({ replies, success: true })
    },
  )

  router.post<{ id: string }, FeedPostResponse | UnknownPeopleError, ShareActivityBody>(
    '/activities/:id/share',
    authMiddleware,
    validateBody(shareActivityBodySchema),
    async (req, res) => {
      const user = req.user!
      const activity = await getActivityById(user, req.params.id)
      if (!activity) {
        return res.status(404).json({ error: 'Activity not found', success: false })
      }
      const mentioned = await resolvePostMentions(user, activity, req.body.mention_people ?? [])
      if (!mentioned.ok) return res.status(400).json(refusalBody(mentioned))
      const message = normalizeFeedMessage(req.body.message) ?? null
      const record = await createFeedPost(user, {
        activity_id: activity.id ?? req.params.id,
        include_chart: req.body.include_chart,
        include_exercise_trends: req.body.include_exercise_trends,
        include_exercises: req.body.include_exercises,
        include_map: req.body.include_map,
        included_metrics: req.body.included_metrics,
        mentions: mentioned.mentions,
        message,
        series_metrics: req.body.series_metrics,
        tags: await resolvePostTags(user, {
          explicit: req.body.tags,
          kindTag: activityKindTag(activity.activity_type),
          texts: [message],
        }),
        visibility: req.body.visibility,
      })
      // Fan the post out to followers (best-effort; never blocks the response).
      deliver?.created(user, record, activity)
      await autoshareSharedByHand(user, record, activity.activity_type)
      res.json({
        post: await serializeFeedPost(user, record, { includeStructured: true, webHost }),
        success: true,
      })
    },
  )

  // Live share preview (#902): what would this selection federate? Resolves the
  // exact content/scalars the share would produce, creates nothing.
  router.post<{ id: string }, SharePreviewResponse | UnknownPeopleError, ShareActivityBody>(
    '/activities/:id/preview',
    authMiddleware,
    validateBody(shareActivityBodySchema),
    async (req, res) => {
      const user = req.user!
      const activity = await getActivityById(user, req.params.id)
      if (!activity) {
        return res.status(404).json({ error: 'Activity not found', success: false })
      }
      const mentioned = await resolvePostMentions(user, activity, req.body.mention_people ?? [])
      if (!mentioned.ok) return res.status(400).json(refusalBody(mentioned))
      const preview = await previewActivityShare(
        user,
        activity,
        {
          include_exercise_trends: req.body.include_exercise_trends,
          include_exercises: req.body.include_exercises,
          included_metrics: req.body.included_metrics,
          mentions: mentioned.mentions,
          ...(req.body.message === undefined ? {} : { message: req.body.message }),
          ...(req.body.tags === undefined ? {} : { tags: req.body.tags }),
        },
        webHost,
      )
      res.json({ ...preview, success: true })
    },
  )

  // Challenge shares (#994): publish an invitation to one of the user's own
  // challenges (`challenge_id`) or a challenge they joined (`participation_id`)
  // — exactly one. The linked name/URL are resolved server-side so a post can
  // never carry a spoofed link. Registered before the generic `/:postId` routes.
  router.post<Record<string, never>, FeedPostResponse, ShareChallengeBody>(
    '/challenges',
    authMiddleware,
    validateBody(shareChallengeBodySchema),
    async (req, res) => {
      const user = req.user!
      const published = await publishChallengeShare(user, req.body, { deliver, thread, webHost })
      if (!published.ok) {
        return res.status(published.status).json({ error: published.error, success: false })
      }
      res.json({ post: await serializeFeedPost(user, published.record, { webHost }), success: true })
    },
  )

  // Exercise shares (#1398): one exercise's progress, resolved from a stored pointer whenever the
  // post is rendered. Registered before the generic `/:postId` routes.
  router.post<Record<string, never>, FeedPostResponse, ShareExerciseBody>(
    '/exercises',
    authMiddleware,
    validateBody(shareExerciseBodySchema),
    async (req, res) => {
      const user = req.user!
      const resolved = await resolveExerciseShare(user, req.body, webHost)
      if (!resolved.ok) return res.status(resolved.status).json({ error: resolved.error, success: false })
      const record = await createExercisePost(user, {
        exercise: resolved.exercise,
        include_chart: req.body.include_chart,
        message: normalizeFeedMessage(req.body.message) ?? null,
        tags: await exerciseShareTags(user, resolved.exercise, req.body),
        visibility: req.body.visibility,
      })
      deliver?.createdExercise(user, record)
      res.json({
        post: await serializeFeedPost(user, record, { includeStructured: true, webHost }),
        success: true,
      })
    },
  )

  router.post<Record<string, never>, ExerciseSharePreviewResponse, ShareExerciseBody>(
    '/exercises/preview',
    authMiddleware,
    validateBody(shareExerciseBodySchema),
    async (req, res) => {
      const preview = await previewExerciseShare(req.user!, req.body, webHost)
      if (!preview.ok) return res.status(preview.status).json({ error: preview.error, success: false })
      res.json({
        content: preview.content,
        structured: preview.structured,
        success: true,
        tags: preview.tags,
      })
    },
  )

  // Registered before the generic `/:postId` routes.
  router.post<Record<string, never>, FeedPostResponse, ShareDashboardPeriodBody>(
    '/dashboards',
    authMiddleware,
    validateBody(shareDashboardPeriodBodySchema),
    async (req, res) => {
      const user = req.user!
      const resolved = await resolveDashboardShare(user, req.body, webHost)
      if (!resolved.ok) return res.status(resolved.status).json({ error: resolved.error, success: false })
      const record = await createDashboardPost(user, {
        dashboard: resolved.dashboard,
        message: normalizeFeedMessage(req.body.message) ?? null,
        tags: await dashboardShareTags(user, resolved.dashboard, req.body),
        visibility: req.body.visibility,
      })
      deliver?.createdDashboard(user, record)
      res.json({
        post: await serializeFeedPost(user, record, { includeStructured: true, webHost }),
        success: true,
      })
    },
  )

  router.post<Record<string, never>, DashboardSharePreviewResponse, ShareDashboardPeriodBody>(
    '/dashboards/preview',
    authMiddleware,
    validateBody(shareDashboardPeriodBodySchema),
    async (req, res) => {
      const preview = await previewDashboardShare(req.user!, req.body, webHost)
      if (!preview.ok) return res.status(preview.status).json({ error: preview.error, success: false })
      res.json({
        content: preview.content,
        structured: preview.structured,
        success: true,
        tags: preview.tags,
      })
    },
  )

  // Registered before the generic `/:postId` routes.
  router.post<Record<string, never>, FeedPostResponse, CreateTextPostBody>(
    '/texts',
    authMiddleware,
    validateBody(createTextPostBodySchema),
    async (req, res) => {
      const user = req.user!
      const record = await createTextPostFor(articleMentions, user, req.body)
      deliver?.createdText(user, record)
      res.json({ post: await serializeFeedPost(user, record, { webHost }), success: true })
    },
  )

  // Article posts (long-form: title + prose + inline chart/correlation blocks).
  // Create/edit have their own body shape; delete reuses `DELETE /:postId`.
  // Registered before the generic `/:postId` routes. Federated as a `Note`
  // (fan-out is best-effort and never blocks the response).
  router.post<Record<string, never>, ArticlePreviewResponse, PreviewArticleBody>(
    '/articles/preview',
    authMiddleware,
    validateBody(previewArticleBodySchema),
    async (req, res) => {
      if (!previewArticle) {
        return res.status(503).json({ error: 'Article preview is not available', success: false })
      }
      res.json({ ...(await previewArticle(req.user!, req.body)), success: true })
    },
  )

  router.post<Record<string, never>, FeedPostResponse, CreateArticleBody>(
    '/articles',
    authMiddleware,
    validateBody(createArticleBodySchema),
    async (req, res) => {
      const user = req.user!
      const built = await validateArticleContent({
        blocks: req.body.blocks,
        default_end: req.body.default_end,
        default_start: req.body.default_start,
        title: req.body.title,
      })
      if (!built.ok) return res.status(400).json({ error: built.error, success: false })
      const record = await createArticlePost(user, {
        article: built.article,
        mentions: await resolveArticleMentions(articleMentions, user, built.article),
        tags: await resolvePostTags(user, { explicit: req.body.tags, texts: articleTexts(built.article) }),
        visibility: req.body.visibility,
      })
      deliver?.createdArticle(user, record)
      res.json({
        post: await serializeFeedPost(user, record, { webHost }),
        ...(await articleWarningsField(user, built.article.blocks)),
        success: true,
      })
    },
  )

  router.patch<{ postId: string }, FeedPostResponse, UpdateArticleBody>(
    '/articles/:postId',
    authMiddleware,
    validateBody(updateArticleBodySchema),
    async (req, res) => {
      const user = req.user!
      const existing = await getFeedPostById(user, req.params.postId)
      if (!existing || existing.kind !== 'article' || existing.article == null) {
        return res.status(404).json({ error: 'Article not found', success: false })
      }
      const built = await validateArticleContent(mergeArticleContent(existing.article, req.body), {
        stored: existing.article,
      })
      if (!built.ok) return res.status(400).json({ error: built.error, success: false })
      const record = await updateFeedPost(user, req.params.postId, {
        article: built.article,
        mentions: await resolveArticleMentions(articleMentions, user, built.article, existing.mentions),
        tags: retagPost({
          after: articleTexts(built.article),
          before: articleTexts(existing.article),
          explicit: req.body.tags,
          stored: existing.tags,
        }),
        visibility: req.body.visibility,
      })
      if (!record) return res.status(404).json({ error: 'Article not found', success: false })
      deliverFeedPostEdit(deliver, user, record, existing)
      res.json({
        post: await serializeFeedPost(user, record, { webHost }),
        ...(await articleWarningsField(user, built.article.blocks)),
        success: true,
      })
    },
  )

  // Reddit/markdown export (C4): a paste-ready rendering of the article's title
  // + prose + one image link per chart/correlation block (the C1 endpoint).
  // Registered before the generic `/:postId` routes, like the other `/articles`
  // sub-routes.
  router.get<{ postId: string }, ArticleExportResponse>(
    '/articles/:postId/export',
    authMiddleware,
    async (req, res) => {
      const user = req.user!
      const post = await getFeedPostById(user, req.params.postId)
      if (!post || post.kind !== 'article' || post.article == null) {
        return res.status(404).json({ error: 'Article not found', success: false })
      }
      // The export is for pasting to a PUBLIC destination; a followers-only
      // article's chart images require its private capability token, so refuse
      // rather than emit that token into publicly-pasted text.
      if (!isPubliclyVisible(post.visibility)) {
        return res.status(400).json({
          error:
            'A followers-only article can’t be exported — its charts need a private link. Make it public or unlisted first.',
          success: false,
        })
      }
      if (!apiBaseUrl) {
        return res.status(503).json({ error: 'Export is not available', success: false })
      }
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
      res.json({ markdown, success: true })
    },
  )

  // Registered after every other one-segment GET so it shadows none of them.
  router.get<{ postId: string }, FeedPostResponse>('/:postId', authMiddleware, async (req, res) => {
    const user = req.user!
    const notFound = { error: 'Feed post not found', success: false }
    if (!UUID_RE.test(req.params.postId)) return res.status(404).json(notFound)
    const post = await getOwnFeedPost(user, req.params.postId, {
      includeStructured: true,
      origin: webHost,
      settings: await getSettings(user).catch(() => null),
      tagActorHost: await tagActorHost(),
    })
    if (post == null) return res.status(404).json(notFound)
    res.json({ post, success: true })
  })

  router.patch<{ postId: string }, FeedPostResponse | UnknownPeopleError, UpdateFeedPostBody>(
    '/:postId',
    authMiddleware,
    validateBody(updateFeedPostBodySchema),
    async (req, res) => {
      const user = req.user!
      const message = normalizeFeedMessage(req.body.message)
      const existing = await getFeedPostById(user, req.params.postId)
      if (!existing) return res.status(404).json({ error: 'Feed post not found', success: false })
      if (threadVisibilityLocked(existing, req.body.visibility)) {
        return res.status(400).json({ error: THREAD_VISIBILITY_LOCKED_MESSAGE, success: false })
      }
      const mentioned =
        req.body.mention_people === undefined
          ? undefined
          : await resolveEditedPostMentions(user, existing.activity_id, req.body.mention_people)
      if (mentioned && !mentioned.ok) return res.status(400).json(refusalBody(mentioned))
      const textEdit =
        existing.kind === 'text' ? await textPostEdit(articleMentions, user, existing, message) : undefined
      if (textEdit && !textEdit.ok) return res.status(400).json({ error: textEdit.error, success: false })
      const retag = await loadEditedPostTags(user, req.params.postId, { message, tags: req.body.tags })
      if (!retag.found) return res.status(404).json({ error: 'Feed post not found', success: false })
      const record = await updateFeedPost(user, req.params.postId, {
        include_chart: req.body.include_chart,
        include_exercise_trends: req.body.include_exercise_trends,
        include_exercises: req.body.include_exercises,
        include_map: req.body.include_map,
        included_metrics: req.body.included_metrics,
        mentions: textEdit ? textEdit.mentions : mentioned?.mentions,
        message,
        series_metrics: req.body.series_metrics,
        tags: retag.tags,
        visibility: req.body.visibility,
      })
      if (!record) {
        return res.status(404).json({ error: 'Feed post not found', success: false })
      }
      // Federate the edit as an Update so followers replace the stored object.
      // Fire-and-forget: the impl resolves what it needs, so it can't 500 here.
      deliverFeedPostEdit(deliver, user, record, existing)
      await followPostEditInThread(thread, user, record)
      res.json({
        post: await serializeFeedPost(user, record, { includeStructured: true, webHost }),
        success: true,
      })
    },
  )

  router.delete<{ postId: string }, FeedPostResponse>('/:postId', authMiddleware, async (req, res) => {
    const user = req.user!
    // Capture the post before deleting so its Delete can be addressed by the
    // same visibility and reference the right object id.
    const existing = await getFeedPostById(user, req.params.postId)
    const stamps = await deleteFeedPostWithQuotes(user, req.params.postId)
    if (stamps == null || !existing) {
      return res.status(404).json({ error: 'Feed post not found', success: false })
    }
    deliver?.deleted(user, existing, stamps)
    await followPostDeleteInThread(thread, user, existing)
    res.json({ success: true })
  })

  return router
}
