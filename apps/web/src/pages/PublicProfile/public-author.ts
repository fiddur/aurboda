import type { PostAuthor } from '../Feed/FeedPostCard'

import { avatarUrl } from '../../state/api'

/**
 * The author of a user's own posts, on the public pages and in the feed: `@user@host` with the avatar on
 * this host, named by the display name when the page knows it. The host is the one being browsed, where
 * WebFinger resolves the handle.
 */
export const publicAuthor = (username: string, displayName?: string | null): PostAuthor => ({
  avatarUrl: avatarUrl(username),
  displayName: displayName?.trim() || username,
  handle: `@${username}@${window.location.host}`,
  profileUrl: `/u/${encodeURIComponent(username)}`,
  username,
})
