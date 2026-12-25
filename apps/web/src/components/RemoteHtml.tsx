import { useMemo } from 'preact/hooks'

import { sanitizeStoredHtml, type StoredHtmlProfile } from '../utils/remote-html'

/**
 * The one way to show a post's stored `content` HTML, from another server or another account on this
 * one. `profile="article"` is for this server's own posts, which may hold images and tables.
 */
export const RemoteHtml = ({
  class: className,
  html,
  profile = 'note',
}: {
  class: string
  html: string
  profile?: StoredHtmlProfile
}) => {
  const clean = useMemo(() => sanitizeStoredHtml(html, profile), [html, profile])
  return <div class={className} dangerouslySetInnerHTML={{ __html: clean }} />
}
