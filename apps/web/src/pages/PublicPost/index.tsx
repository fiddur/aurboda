/**
 * PublicPost - one public/unlisted feed post at /u/:username/posts/:postId, the
 * page a federated Note's id URL redirects a browser to. Rendered without app
 * chrome. A visitor reads it unauthenticated; the signed-in author reads any of
 * their own posts here, a followers-only one too, with who reacted and the replies.
 */
import { useQuery } from '@tanstack/react-query'
import { useRoute } from 'preact-iso'

import { PublicMissing } from '../../components/PublicMissing'
import { avatarUrl, fetchOwnFeedPost, fetchPublicPost } from '../../state/api'
import { auth } from '../../state/auth'
import { isNotFound, retryUnlessNotFound } from '../../utils/is-not-found'
import { FeedPostCard } from '../Feed/FeedPostCard'
import { PostReactionSummary } from '../Feed/PostReactions'
import { PostReplySummary } from '../Feed/PostReplies'
import { publicAuthor } from '../PublicProfile/public-author'
import '../PublicProfile/style.css'
import { ownsPostPage } from './post-page'
import './style.css'

export function PublicPost() {
  const { params } = useRoute()
  const { postId, username } = params
  const profileUrl = `/u/${encodeURIComponent(username)}`
  const own = ownsPostPage(auth.value, username)

  const query = useQuery({
    queryFn: () => (own ? fetchOwnFeedPost(postId) : fetchPublicPost(username, postId)),
    queryKey: ['publicPost', username, postId, own],
    retry: retryUnlessNotFound,
    staleTime: 60 * 1000,
  })

  if (query.isLoading) {
    return (
      <div class="public-profile">
        <div class="public-loading">Loading…</div>
      </div>
    )
  }

  const post = query.data?.success ? query.data.post : undefined
  if (!post || isNotFound(query.error)) {
    return (
      <div class="public-profile">
        <PublicMissing error={query.error} what="Post" reason="This post doesn't exist or isn't public.">
          <p>
            <a href={profileUrl}>@{username}</a>
          </p>
        </PublicMissing>
      </div>
    )
  }

  return (
    <div class="public-profile">
      <a class="public-profile-header public-post-author" href={profileUrl}>
        <img
          class="public-avatar"
          src={avatarUrl(username)}
          alt={`${username}'s avatar`}
          width={80}
          height={80}
        />
        <h1>@{username}</h1>
      </a>

      {own && post.visibility === 'followers' && (
        <p class="public-muted">
          Only you and your followers can open this post. Anyone else sees “Post not found”.
        </p>
      )}
      <FeedPostCard
        post={post}
        author={publicAuthor(username)}
        visitor={!own}
        footer={
          own && (
            <>
              <PostReactionSummary post={post} initiallyExpanded />
              <PostReplySummary post={post} initiallyExpanded />
            </>
          )
        }
      />
    </div>
  )
}
