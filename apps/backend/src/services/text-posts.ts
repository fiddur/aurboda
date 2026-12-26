import type { FeedVisibility, PostMention, UpdateFeedPostBody } from '@aurboda/api-spec'

import { createTextPost, type FeedPostRecord, type TextPostInput } from '../db/index.ts'
import { type ArticleMentionDeps, resolveTextMentions } from './article-mentions.ts'
import { requestOwnPostCard } from './link-cards/own-post.ts'
import { computePostTags } from './post-tags.ts'

export const TEXT_POST_NEEDS_TEXT = 'A text post needs its text'

/** The fields of an edit that a text post has: its text and its audience. */
export const textPostFields = (body: UpdateFeedPostBody): UpdateFeedPostBody => ({
  message: body.message,
  visibility: body.visibility,
})

/** What a text post stores: only the hashtags typed in it, and the typed handles that resolve as mentions. */
export const textPostInput = async (
  mentionDeps: ArticleMentionDeps | undefined,
  user: string,
  body: { message: string; visibility: FeedVisibility },
): Promise<TextPostInput> => {
  const message = body.message.trim()
  return {
    mentions: await resolveTextMentions(mentionDeps, user, [message]),
    message,
    tags: computePostTags({ auto: [], texts: [message] }),
    visibility: body.visibility,
  }
}

export const createTextPostFor = async (
  mentionDeps: ArticleMentionDeps | undefined,
  user: string,
  body: { message: string; visibility: FeedVisibility },
  create: typeof createTextPost = createTextPost,
): Promise<FeedPostRecord> => {
  const record = await create(user, await textPostInput(mentionDeps, user, body))
  requestOwnPostCard(user, record)
  return record
}

/**
 * What an edit of a text post's normalised `message` does to its mentions: undefined leaves them,
 * new text re-resolves them (the ones it still types keep their account), clearing it is refused.
 */
export const textPostEdit = async (
  mentionDeps: ArticleMentionDeps | undefined,
  user: string,
  existing: Pick<FeedPostRecord, 'mentions'>,
  message: string | null | undefined,
): Promise<{ ok: true; mentions?: PostMention[] } | { ok: false; error: string }> => {
  if (message === undefined) return { ok: true }
  if (message === null) return { error: TEXT_POST_NEEDS_TEXT, ok: false }
  return { mentions: await resolveTextMentions(mentionDeps, user, [message], existing.mentions), ok: true }
}
