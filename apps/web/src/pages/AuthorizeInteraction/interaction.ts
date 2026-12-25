import type { FollowingActor, ResolvedAccount } from '@aurboda/api-spec'

const parseUrl = (uri: string): URL | null => {
  try {
    return new URL(uri)
  } catch {
    return null
  }
}

/** The address to open: `?uri=`, trimmed; null when there is none. */
export const uriFromQuery = (query: Record<string, string | undefined>): string | null =>
  query.uri?.trim() || null

/** The server an address names, for the loading text: a URL's host, or what follows a handle's last `@`. */
export const addressHost = (uri: string): string | null =>
  parseUrl(uri)?.host || /@([^\s@/]+)$/.exec(uri)?.[1] || null

/** The address as a link to the original, only when it is an `https:` URL. */
export const originalHref = (uri: string): string | null => {
  const url = parseUrl(uri)
  return url?.protocol === 'https:' ? url.href : null
}

export type FollowState = 'self' | 'none' | 'requested' | 'following'

/** `followed` is what pressing Follow answered with, which is newer than the lookup. */
export const followState = (
  account: Pick<ResolvedAccount, 'following' | 'is_self'>,
  followed?: Pick<FollowingActor, 'accepted'>,
): FollowState => {
  if (account.is_self) return 'self'
  const follow = followed ?? account.following
  if (follow == null) return 'none'
  return follow.accepted ? 'following' : 'requested'
}

export const FOLLOW_STATE_LABELS: Record<Exclude<FollowState, 'none'>, string> = {
  following: 'Following',
  requested: 'Requested',
  self: 'This is you',
}
