/**
 * A single feed post rendered as it actually federates — a Mastodon-style card
 * (author, handle, timestamp, visibility, the AS2 `content` HTML, and any
 * chart/route image attachments) rather than a management chip list (#884 §1).
 *
 * Reusable for the future home timeline: the author identity is passed in, so
 * the same card renders both the viewer's own posts and (later) remote actors'.
 * `footer` carries per-post controls (Edit / Unshare) for the viewer's own posts.
 */
import type { FeedPost, FeedPostKind, FeedPostVisibility } from '@aurboda/api-spec'
import type { ComponentChildren, FunctionComponent } from 'preact'

import { formatDistanceToNow } from 'date-fns'

import { profileTagPath } from '../../components/hashtags'
import { LinkCard } from '../../components/LinkCard'
import { RemoteHtml } from '../../components/RemoteHtml'
import { API_URL } from '../../config'
import { auth } from '../../state/auth'
import { httpLink } from '../../utils/http-link'
import { formatEntryWindow } from './activity-stats'
import { ActivityStatGrid } from './ActivityStatGrid'
import { articleRenderSource } from './article-render-source'
import { ArticleContent } from './ArticleContent'
import { ChallengeShareContent } from './ChallengeShareContent'
import { DashboardShareContent, DashboardShareFallback } from './DashboardShareContent'
import { ExerciseShareContent, ExerciseShareFallback } from './ExerciseShareContent'
import { postHeadline } from './post-headline'
import { postPermalinkPath } from './post-permalink'
import { postTagLine, replyHtml } from './post-tag-line'
import {
  structuredHasNativeExerciseChart,
  structuredHasNativeHrChart,
  structuredHasNativeMap,
} from './timeline-structured'
import { TimelineArticle } from './TimelineArticle'
import { TimelineStructured } from './TimelineStructured'
import './FeedPostCard.css'

export interface PostAuthor {
  displayName: string
  /** `@user@host`. */
  handle: string
  /** Local username, used to build the post's image URLs. */
  username: string
  avatarUrl: string
  profileUrl?: string
}

const VISIBILITY: Record<FeedPostVisibility, { icon: string; label: string }> = {
  followers: { icon: '🔒', label: 'Followers only' },
  participants: { icon: '🔒', label: 'People in the challenge' },
  public: { icon: '🌐', label: 'Public' },
  unlisted: { icon: '🔓', label: 'Unlisted' },
}

/**
 * A public/unlisted post's rendered image URL, or `null`. `followers`-only images
 * are token-gated and the browser has no token (#893), so they're omitted here.
 */
const imageUrl = (
  username: string,
  post: FeedPost,
  kind: 'chart' | 'route' | 'standings' | 'trend',
): string | null =>
  post.visibility === 'followers'
    ? null
    : `${API_URL}/public/${encodeURIComponent(username)}/feed/${post.id}/${kind}.png`

/**
 * The post's static image URLs. Each image is replaced only when its native
 * counterpart ACTUALLY renders — `structured` is attached to every activity
 * post, so keying on its mere presence would drop an image whose native render
 * is empty/undrawable. chart.png draws heart rate only, so only a drawable
 * heart-rate series makes it redundant; route.png only a drawable route. A
 * challenge post's standings.png stands in for the race only where the card
 * has no `structured` payload to draw it natively; an exercise post's trend.png
 * only where the card cannot draw its chart.
 */
const mediaUrls = (
  post: FeedPost,
  username: string,
): { chart: string | null; route: string | null; standings: string | null; trend: string | null } => ({
  chart:
    post.kind !== 'challenge' &&
    post.kind !== 'exercise' &&
    post.kind !== 'dashboard' &&
    post.include_chart &&
    !structuredHasNativeHrChart(post.structured)
      ? imageUrl(username, post, 'chart')
      : null,
  route:
    post.include_map && !structuredHasNativeMap(post.structured) ? imageUrl(username, post, 'route') : null,
  standings:
    post.kind === 'challenge' && post.include_chart && post.structured == null
      ? imageUrl(username, post, 'standings')
      : null,
  trend:
    post.kind === 'exercise' && post.include_chart && !structuredHasNativeExerciseChart(post.structured)
      ? imageUrl(username, post, 'trend')
      : null,
})

/**
 * Native body for an activity post with resolved typed metrics (#997): title,
 * personal message, the activity's own date (#998), and a stat grid — instead
 * of the flattened `content` HTML Mastodon sees.
 */
const ActivityPostBody = ({ post }: { post: FeedPost }) => (
  <div class="feed-post-content">
    <p class="feed-post-title">
      <strong>{postHeadline(post)}</strong>
    </p>
    {post.message && <p class="feed-post-message">{post.message}</p>}
    {post.activity_start_time && (
      <p class="feed-post-window">{formatEntryWindow(post.activity_start_time, post.activity_end_time)}</p>
    )}
    {post.metrics && <ActivityStatGrid metrics={post.metrics} />}
  </div>
)

/**
 * Native body for a reply post: who it answers (linked to their actor page) and
 * the author's own markdown — the same two pieces the federated Note carries,
 * where the mention is a leading paragraph before the prose.
 */
const ReplyPostBody = ({ post }: { post: FeedPost }) => {
  const who = post.in_reply_to_handle ?? post.in_reply_to_actor_uri
  const actorHref = httpLink(post.in_reply_to_actor_uri)
  const html = replyHtml(post)
  return (
    <div class="feed-post-content">
      <p class="feed-post-reply-marker">
        {post.in_challenge ? (
          <>
            ↩ in <a href={post.in_challenge.url}>{post.in_challenge.name}</a>
          </>
        ) : (
          <>
            ↩ replying to{' '}
            {actorHref ? (
              <a href={actorHref} target="_blank" rel="noopener noreferrer nofollow">
                {who}
              </a>
            ) : (
              (who ?? 'a post')
            )}
          </>
        )}
      </p>
      {html && <div dangerouslySetInnerHTML={{ __html: html }} />}
    </div>
  )
}

/**
 * An exercise post renders the same card a peer's timeline does; without a structured payload (the
 * exercise has no sessions any more) only its title and note.
 */
const ExercisePostBody = ({ post }: { post: FeedPost }) =>
  post.structured?.kind === 'exercise' ? (
    <ExerciseShareContent structured={post.structured} />
  ) : post.exercise ? (
    <ExerciseShareFallback exercise={post.exercise} message={post.message} />
  ) : post.content ? (
    <RemoteHtml class="feed-post-content" html={post.content} profile="article" />
  ) : null

/**
 * A dashboard-period post renders the same card a peer's timeline does; without a structured payload
 * (the period could not be resolved) only its name, period, note and link.
 */
const DashboardPostBody = ({ post }: { post: FeedPost }) =>
  post.structured?.kind === 'dashboard' ? (
    <DashboardShareContent structured={post.structured} />
  ) : post.dashboard ? (
    <DashboardShareFallback dashboard={post.dashboard} message={post.message} />
  ) : post.content ? (
    <RemoteHtml class="feed-post-content" html={post.content} profile="article" />
  ) : null

/** The kinds whose card body is their own component. */
const kindBodies: Partial<Record<FeedPostKind, FunctionComponent<{ post: FeedPost }>>> = {
  dashboard: DashboardPostBody,
  exercise: ExercisePostBody,
  reply: ReplyPostBody,
}

/**
 * The card body. An article renders its own title + prose/chart blocks (prose sanitised
 * via the shared sanitiser) — live for the owner, server-resolved for a
 * visitor. An activity post with the full structured
 * payload renders the SAME `TimelineStructured` component a subscribing
 * Aurboda peer's home timeline uses (#1008) — interactive hover charts
 * included — so the owner and public-profile visitors see exactly what
 * a follower sees. Without it (a post whose structured resolve returned
 * nothing), the stat-grid `ActivityPostBody`; older payloads fall back
 * to the server-built, HTML-escaped `content`.
 */
const FeedPostBody = ({ post, visitor }: { post: FeedPost; visitor: boolean }) => {
  const articleSource = articleRenderSource(post, visitor)
  const KindBody = kindBodies[post.kind]
  return articleSource?.kind === 'resolved' ? (
    <TimelineArticle article={articleSource.article} />
  ) : articleSource?.kind === 'live' ? (
    <ArticleContent article={articleSource.article} mentions={post.mentions} />
  ) : post.structured?.kind === 'challenge' ? (
    <TimelineStructured structured={post.structured} />
  ) : post.kind === 'challenge' && post.challenge ? (
    <ChallengeShareContent challenge={post.challenge} message={post.message} />
  ) : KindBody ? (
    <KindBody post={post} />
  ) : post.structured ? (
    <TimelineStructured structured={post.structured} />
  ) : post.metrics ? (
    <ActivityPostBody post={post} />
  ) : post.content ? (
    <RemoteHtml class="feed-post-content" html={post.content} profile="article" />
  ) : (
    <div class="feed-post-content">{postHeadline(post)}</div>
  )
}

const PostLinkCard = ({ post }: { post: FeedPost }) => (post.card ? <LinkCard card={post.card} /> : null)

/** The card's permalink: the signed-in author's own feed links every visibility, a visitor's view only what is public. */
const cardPermalink = (author: PostAuthor, post: FeedPost, visitor: boolean): string | null =>
  postPermalinkPath(author.username, post, !visitor && auth.value.user === author.username)

export const FeedPostCard = ({
  post,
  author,
  footer,
  visitor = false,
  permalink: linked = true,
}: {
  post: FeedPost
  author: PostAuthor
  footer?: ComponentChildren
  /** Rendered for an unauthenticated visitor (the public profile), who can't fetch the owner's live data. */
  visitor?: boolean
  /** False for a post that does not exist yet (a preview): the timestamp links nowhere. */
  permalink?: boolean
}) => {
  const vis = VISIBILITY[post.visibility]
  const when = formatDistanceToNow(new Date(post.created_at), { addSuffix: true })
  const { chart, route, standings, trend } = mediaUrls(post, author.username)
  const tags = postTagLine(post, visitor)
  const permalink = linked ? cardPermalink(author, post, visitor) : null
  const time = <time title={new Date(post.created_at).toLocaleString()}>{when}</time>

  return (
    <article class="feed-post">
      <header class="feed-post-head">
        <img class="feed-post-avatar" src={author.avatarUrl} alt="" width={44} height={44} />
        <div class="feed-post-ident">
          <span class="feed-post-name">{author.displayName}</span>
          <span class="feed-post-handle">
            {author.handle} · {permalink ? <a href={permalink}>{time}</a> : time} ·{' '}
            <span title={vis.label} aria-label={vis.label}>
              {vis.icon}
            </span>
          </span>
        </div>
      </header>

      <FeedPostBody post={post} visitor={visitor} />
      <PostLinkCard post={post} />

      {tags.length > 0 && (
        <p class="feed-post-tags">
          {tags.map((tag) => (
            <a key={tag} href={profileTagPath(author.username, tag)}>
              #{tag}
            </a>
          ))}
        </p>
      )}

      {(chart || route || standings || trend) && (
        <div class="feed-post-media">
          {chart && <img class="feed-post-image" src={chart} alt="Heart rate chart" loading="lazy" />}
          {route && <img class="feed-post-image" src={route} alt="Route map" loading="lazy" />}
          {standings && <img class="feed-post-image" src={standings} alt="Standings chart" loading="lazy" />}
          {trend && <img class="feed-post-image" src={trend} alt="Trend chart" loading="lazy" />}
        </div>
      )}

      {footer && <footer class="feed-post-footer">{footer}</footer>}
    </article>
  )
}
