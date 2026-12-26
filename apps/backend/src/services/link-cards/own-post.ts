import type { LinkCard } from '@aurboda/api-spec'

import type { FeedPostRecord } from '../../db/index.ts'

import { renderReplyContent } from '../activitypub/reply-object.ts'
import { renderTextPostHtml } from '../activitypub/text-object.ts'
import { buildPostUrl } from '../share-urls.ts'
import { getLinkCards, type LinkCards, type LinkCardSource, requestLinkCard } from './index.ts'

type OwnPost = Pick<
  FeedPostRecord,
  'app_client_id' | 'id' | 'in_reply_to_actor_uri' | 'in_reply_to_handle' | 'kind' | 'mentions' | 'message'
>

/**
 * One of this server's own posts as its preview card reads it: the HTML that federates for a `text`
 * or `reply` post, null for every other kind. `webHost` tells links to the post itself and to its
 * author apart; without it they count as any other link.
 */
export const ownPostCardSource = (user: string, post: OwnPost, webHost?: string): LinkCardSource | null => {
  if (post.kind !== 'text' && post.kind !== 'reply') return null
  const actor_uri = webHost && `${webHost.replace(/\/+$/, '')}/users/${encodeURIComponent(user)}`
  return {
    content:
      post.kind === 'text'
        ? renderTextPostHtml(post.message ?? '', post.mentions ?? [])
        : renderReplyContent(post),
    ...(webHost
      ? { actor_uri, object_uri: `${actor_uri}/feed/${post.id}`, url: buildPostUrl(webHost, user, post.id) }
      : {}),
  }
}

export const requestOwnPostCard = (user: string, post: OwnPost, webHost?: string): void => {
  const source = ownPostCardSource(user, post, webHost)
  if (source) requestLinkCard(source)
}

/** The cards of a page of own posts, by post id, from one lookup. */
export const ownPostCards = async (
  posts: readonly { user: string; post: OwnPost }[],
  { linkCards = getLinkCards(), webHost }: { linkCards?: Pick<LinkCards, 'attach'>; webHost?: string } = {},
): Promise<ReadonlyMap<string, LinkCard>> => {
  const sources = posts.flatMap(({ post, user }) => {
    const source = ownPostCardSource(user, post, webHost)
    return source ? [{ ...source, id: post.id }] : []
  })
  if (sources.length === 0) return new Map()
  const withCards = await linkCards.attach(sources)
  return new Map(withCards.flatMap(({ card, id }) => (card ? [[id, card]] : [])))
}
