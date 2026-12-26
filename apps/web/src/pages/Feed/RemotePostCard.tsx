import type { PublicTagPost } from '@aurboda/api-spec'

import { LinkCard } from '../../components/LinkCard'
import { tagLinks } from '../../components/public-tag-pages'
import { RemoteHtml } from '../../components/RemoteHtml'
import './FeedPostCard.css'
import { PublicTagModerationMenu } from './PublicTagModerationMenu'
import { TimelineEntryHead } from './TimelineEntryHead'

/**
 * A public post from another server (or this one) as a public tag page or the
 * official feed shows it: the author, the received content, link preview and images, and its
 * tags, each linking to its public tag page when it has one. With `moderate`
 * (an admin viewing), the post carries the tag page moderation buttons.
 */
export function RemotePostCard({
  entry,
  pages,
  moderate = false,
}: {
  entry: PublicTagPost
  pages: readonly string[]
  moderate?: boolean
}) {
  return (
    <article class="feed-post">
      <TimelineEntryHead entry={entry} />
      <RemoteHtml class="feed-post-content" html={entry.content} />
      {entry.card && <LinkCard card={entry.card} />}
      {entry.images?.map((img) => (
        <img
          key={img.url}
          class="feed-post-image"
          src={img.url}
          alt={img.name ?? ''}
          width={img.width}
          height={img.height}
          loading="lazy"
        />
      ))}
      {entry.tags.length > 0 && (
        <p class="feed-post-tags">
          {tagLinks(entry.tags, pages).map(({ href, tag }) =>
            href ? (
              <a key={tag} href={href}>
                #{tag}
              </a>
            ) : (
              <span key={tag}>#{tag}</span>
            ),
          )}
        </p>
      )}
      {moderate && <PublicTagModerationMenu entry={entry} />}
    </article>
  )
}
