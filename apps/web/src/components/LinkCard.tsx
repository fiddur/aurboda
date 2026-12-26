import type { LinkCard as LinkCardData } from '@aurboda/api-spec'

import { useState } from 'preact/hooks'

import { linkCardPicture, linkCardSite } from './link-card'
import './linkCard.scss'

/** The preview of the page a post links to. The picture comes straight from the linked site. */
export function LinkCard({ card }: { card: LinkCardData }) {
  const [brokenPicture, setBrokenPicture] = useState<string | null>(null)
  const picture = linkCardPicture(card)
  return (
    <a class="link-card" href={card.url} target="_blank" rel="noopener noreferrer nofollow">
      {picture && picture.src !== brokenPicture && (
        <img
          class="link-card-picture"
          src={picture.src}
          alt=""
          width={picture.width}
          height={picture.height}
          loading="lazy"
          referrerpolicy="no-referrer"
          onError={() => setBrokenPicture(picture.src)}
        />
      )}
      <span class="link-card-text">
        <span class="link-card-site">{linkCardSite(card)}</span>
        <strong class="link-card-title">{card.title}</strong>
        {card.description && <span class="link-card-description">{card.description}</span>}
      </span>
    </a>
  )
}
