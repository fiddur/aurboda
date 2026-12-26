import type { LinkCard } from '@aurboda/api-spec'

import { canParseUrl } from '../utils/canParseUrl'

/** The site's name, else the host the page is on, without a leading `www.`. */
export const linkCardSite = ({ site_name, url }: Pick<LinkCard, 'site_name' | 'url'>): string =>
  site_name || (canParseUrl(url) ? new URL(url).host.replace(/^www\./, '') : url)

export interface LinkCardPicture {
  src: string
  width?: number
  height?: number
}

export const linkCardPicture = ({
  image_height,
  image_url,
  image_width,
}: Pick<LinkCard, 'image_height' | 'image_url' | 'image_width'>): LinkCardPicture | null =>
  image_url ? { height: image_height ?? undefined, src: image_url, width: image_width ?? undefined } : null
