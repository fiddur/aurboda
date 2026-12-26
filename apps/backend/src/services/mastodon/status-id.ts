import { UUID_RE } from '../../utils.ts'
/**
 * Status ids: `<username>.<post id>` for a post of this server, `r.<username>.<entry id>` for a reply
 * from another server held in that user's timeline. A username has no dot and at least three
 * characters, so neither form can be read as the other.
 */
import { isValidUsername } from '../account-signup.ts'

export interface LocalPostRef {
  user: string
  post_id: string
}

const localPost = (user: string | undefined, post_id: string | undefined): LocalPostRef | null =>
  user !== undefined && post_id !== undefined && isValidUsername(user) && UUID_RE.test(post_id)
    ? { post_id: post_id.toLowerCase(), user }
    : null

export const statusId = (user: string, postId: string): string => `${user}.${postId}`

export const heldReplyId = (owner: string, entryId: string): string => `r.${owner}.${entryId}`

/** The post an id names; null for a held reply's id and for anything else. */
export const parseStatusId = (id: string): LocalPostRef | null => {
  const [user, postId, ...rest] = id.split('.')
  return rest.length > 0 ? null : localPost(user, postId)
}

/** The post of this server an ActivityPub object URI names, or null. */
export const localPostOfUri = (origin: string, uri: string): LocalPostRef | null => {
  const prefix = `${origin.replace(/\/+$/, '')}/users/`
  if (!uri.startsWith(prefix)) return null
  const [user, feed, postId, ...rest] = uri.slice(prefix.length).split('/')
  return feed === 'feed' && rest.length === 0 ? localPost(user, postId) : null
}
