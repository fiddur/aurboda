/** Aurboda's posts, people and held replies in the shapes Mastodon's client API answers. */
import type { MastodonAccount, MastodonStatus } from '@aurboda/api-spec'

import type { FeedPostRecord, TimelineEntryRecord } from '../../db/index.ts'

import { hashtagLinks, linkifyHashtags } from '../activitypub/hashtag-html.ts'
import { actorUriToHandle, renderReplyContent } from '../activitypub/reply-object.ts'
import { renderTextPostHtml } from '../activitypub/text-object.ts'
import { buildPostUrl, buildProfileUrl } from '../share-urls.ts'
import { ownObjectPrefix } from '../timeline.ts'
import { heldReplyId, localPostOfUri, statusId } from './status-id.ts'

export interface LocalPresentation {
  display_name: string | null
  avatar_url: string | null
}

export const localAccount = (
  origin: string,
  user: string,
  { avatar_url, display_name }: LocalPresentation,
): MastodonAccount => ({
  acct: user,
  avatar: avatar_url ?? '',
  avatar_static: avatar_url ?? '',
  display_name: display_name ?? '',
  id: user,
  url: buildProfileUrl(origin, user),
  username: user,
})

const remoteAccount = (entry: TimelineEntryRecord): MastodonAccount => {
  const handle = entry.handle ?? actorUriToHandle(entry.actor_uri)
  const acct = handle?.replace(/^@/, '') ?? new URL(entry.actor_uri).host
  return {
    acct,
    avatar: entry.avatar_url ?? '',
    avatar_static: entry.avatar_url ?? '',
    display_name: entry.display_name ?? '',
    id: entry.actor_uri,
    url: entry.actor_uri,
    username: acct.split('@')[0],
  }
}

const postContent = (origin: string, user: string, post: FeedPostRecord): string =>
  linkifyHashtags(
    post.kind === 'reply' ? renderReplyContent(post) : renderTextPostHtml(post.message ?? '', post.mentions),
    hashtagLinks(origin, user, post.tags),
  )

const answeredPostId = (origin: string, uri: string | null): string | null => {
  const parent = uri == null ? null : localPostOfUri(origin, uri)
  return parent && statusId(parent.user, parent.post_id)
}

type OpenPost = FeedPostRecord & { visibility: 'public' | 'unlisted' }

/** Whether anyone may read the post. */
export const isOpenPost = (post: FeedPostRecord): post is OpenPost =>
  post.visibility === 'public' || post.visibility === 'unlisted'

/** One of `user`'s own `text` or `reply` posts. */
export const postStatus = (
  origin: string,
  user: string,
  post: FeedPostRecord,
  account: MastodonAccount,
  in_reply_to_id: string | null = answeredPostId(origin, post.in_reply_to_uri),
): MastodonStatus => ({
  account,
  content: postContent(origin, user, post),
  created_at: post.created_at.toISOString(),
  edited_at: post.updated_at > post.created_at ? post.updated_at.toISOString() : null,
  id: statusId(user, post.id),
  in_reply_to_id,
  spoiler_text: '',
  uri: `${ownObjectPrefix(origin, user)}${post.id}`,
  url: buildPostUrl(origin, user, post.id),
  visibility: isOpenPost(post) ? post.visibility : 'private',
})

/**
 * A reply held in `owner`'s timeline. One by another user of this server gets that user's own status
 * id and account, presented as the timeline stored them.
 */
export const heldReplyStatus = (
  origin: string,
  owner: string,
  entry: TimelineEntryRecord,
  in_reply_to_id: string | null,
): MastodonStatus => {
  const local = localPostOfUri(origin, entry.object_uri)
  return {
    account: local ? localAccount(origin, local.user, entry) : remoteAccount(entry),
    content: entry.content,
    created_at: entry.published_at.toISOString(),
    edited_at: entry.edited_at?.toISOString() ?? null,
    id: local ? statusId(local.user, local.post_id) : heldReplyId(owner, entry.id),
    in_reply_to_id,
    spoiler_text: '',
    uri: entry.object_uri,
    url: local ? buildPostUrl(origin, local.user, local.post_id) : (entry.url ?? entry.object_uri),
    visibility: entry.visibility ?? 'private',
  }
}
