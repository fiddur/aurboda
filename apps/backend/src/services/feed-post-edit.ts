/**
 * Editing and deleting one of the user's own feed posts, whatever asked for it: the REST routes,
 * the MCP tools and a connected app all go through here, so what is stored, what followers are sent
 * and what a challenge thread shows stay one implementation.
 */
import type { UpdateFeedPostBody } from '@aurboda/api-spec'

import type { FeedDeliver } from '../routes/feed-router.ts'
import type { Refusal } from './activity-people.ts'
import type { ArticleMentionDeps } from './article-mentions.ts'

import { deleteFeedPostWithQuotes, type FeedPostRecord, updateFeedPost } from '../db/index.ts'
import {
  type ChallengeThreadDeps,
  followPostDeleteInThread,
  followPostEditInThread,
  THREAD_VISIBILITY_LOCKED_MESSAGE,
  threadVisibilityLocked,
} from './challenge-thread.ts'
import { deliverFeedPostEdit } from './feed-deliver-guard.ts'
import { normalizeFeedMessage } from './feed.ts'
import { requestOwnPostCard } from './link-cards/own-post.ts'
import { resolveEditedPostMentions } from './post-mentions.ts'
import { loadEditedPostTags } from './post-tags.ts'
import { textPostEdit, textPostFields } from './text-posts.ts'

export interface FeedPostEditDeps {
  articleMentions?: ArticleMentionDeps
  deliver?: FeedDeliver
  thread?: ChallengeThreadDeps
}

export type EditFeedPostResult =
  | { ok: true; record: FeedPostRecord }
  | { ok: false; status: 400 | 404; refusal: Refusal & { error: string } }

const NOT_FOUND: EditFeedPostResult = {
  ok: false,
  refusal: { error: 'Feed post not found' },
  status: 404,
}

const refused = (refusal: Refusal & { error: string }): EditFeedPostResult => ({
  ok: false,
  refusal,
  status: 400,
})

/** Applies the edit to `existing`, sends followers the `Update` and has its challenge thread follow. */
export const editFeedPost = async (
  { articleMentions, deliver, thread }: FeedPostEditDeps,
  user: string,
  existing: FeedPostRecord,
  sent: UpdateFeedPostBody,
): Promise<EditFeedPostResult> => {
  const body = existing.kind === 'text' ? textPostFields(sent) : sent
  const message = normalizeFeedMessage(body.message)
  if (threadVisibilityLocked(existing, body.visibility)) {
    return refused({ error: THREAD_VISIBILITY_LOCKED_MESSAGE })
  }
  const mentioned =
    body.mention_people === undefined
      ? undefined
      : await resolveEditedPostMentions(user, existing.activity_id, body.mention_people)
  if (mentioned && !mentioned.ok) return refused(mentioned)
  const textEdit =
    existing.kind === 'text' ? await textPostEdit(articleMentions, user, existing, message) : undefined
  if (textEdit && !textEdit.ok) return refused(textEdit)
  const retag = await loadEditedPostTags(user, existing.id, { message, tags: body.tags })
  if (!retag.found) return NOT_FOUND
  const record = await updateFeedPost(user, existing.id, {
    include_chart: body.include_chart,
    include_exercise_trends: body.include_exercise_trends,
    include_exercises: body.include_exercises,
    include_map: body.include_map,
    included_metrics: body.included_metrics,
    mentions: textEdit ? textEdit.mentions : mentioned?.mentions,
    message,
    series_metrics: body.series_metrics,
    tags: retag.tags,
    visibility: body.visibility,
  })
  if (!record) return NOT_FOUND
  requestOwnPostCard(user, record)
  deliverFeedPostEdit(deliver, user, record, existing)
  await followPostEditInThread(thread, user, record)
  return { ok: true, record }
}

/**
 * Deletes the post, retracts it from followers with a `Delete{Tombstone}` (addressed by the
 * visibility `existing` had) and has its challenge thread follow. False when it was already gone.
 */
export const removeFeedPost = async (
  { deliver, thread }: Pick<FeedPostEditDeps, 'deliver' | 'thread'>,
  user: string,
  existing: FeedPostRecord,
): Promise<boolean> => {
  const stamps = await deleteFeedPostWithQuotes(user, existing.id)
  if (stamps == null) return false
  deliver?.deleted(user, existing, stamps)
  await followPostDeleteInThread(thread, user, existing)
  return true
}
