/**
 * What a connected app does with statuses: publish, edit and delete the ones it made for the person
 * who connected it, and read any public or unlisted one with the replies held here.
 *
 * To the app a 404 means the post is gone for good, so only a post that is gone or never was gets
 * one; a failed read is thrown for the error handler to answer with a 5xx.
 */
import type {
  FeedVisibility,
  MastodonAccount,
  MastodonContext,
  MastodonStatus,
  MastodonStatusBody,
} from '@aurboda/api-spec'

import type { FeedDeliver } from '../../routes/feed-router.ts'
import type { ArticleMentionDeps } from '../article-mentions.ts'
import type { ChallengeThreadDeps } from '../challenge-thread.ts'
import type { PublishReply } from '../feed-reactions.ts'

import {
  type AppPostOrigin,
  createAppPost,
  type FeedPostRecord,
  getAppPostByIdempotencyKey,
  getFeedPostById,
  getProfileAvatarVersion,
  getUserSettings,
  isMissingDatabase,
  listPublicReplyPostsUnder,
  listPublicTimelineRepliesUnder,
  type TimelineEntryRecord,
} from '../../db/index.ts'
import { editFeedPost, type EditFeedPostResult, removeFeedPost } from '../feed-post-edit.ts'
import { requestOwnPostCard } from '../link-cards/own-post.ts'
import { buildProfileUrl } from '../share-urls.ts'
import { textPostInput } from '../text-posts.ts'
import { ownReplyAuthor } from '../timeline-replies.ts'
import { ownObjectPrefix } from '../timeline.ts'
import { localPostOfUri, parseStatusId, statusId } from './status-id.ts'
import { heldReplyStatus, isOpenPost, localAccount, type LocalPresentation, postStatus } from './status.ts'

export const MAX_IDEMPOTENCY_KEY_LENGTH = 255
export const MAX_ANCESTORS = 20
export const MAX_DESCENDANTS = 200
export const MAX_DESCENDANT_LEVELS = 20

export interface StatusStore {
  createPost: typeof createAppPost
  getPost: (user: string, id: string) => Promise<FeedPostRecord | null>
  getPostByKey: typeof getAppPostByIdempotencyKey
  listHeldReplies: typeof listPublicTimelineRepliesUnder
  listOwnReplies: typeof listPublicReplyPostsUnder
  presentation: (user: string) => Promise<LocalPresentation>
}

export interface StatusDeps {
  origin: string
  store: StatusStore
  isDeletedUser: (user: string) => boolean
  articleMentions?: ArticleMentionDeps
  deliverText: (user: string, post: FeedPostRecord) => void
  publishReply: PublishReply
  editPost: (user: string, post: FeedPostRecord, message: string) => Promise<EditFeedPostResult>
  removePost: (user: string, post: FeedPostRecord) => Promise<boolean>
}

export interface StatusDepsOptions {
  webHost: string
  isDeletedUser: (user: string) => boolean
  articleMentions?: ArticleMentionDeps
  deliver?: FeedDeliver
  publishReply: PublishReply
  thread?: ChallengeThreadDeps
}

const presentationOf =
  (webHost: string) =>
  async (user: string): Promise<LocalPresentation> => {
    const [settings, avatarVersion] = await Promise.all([
      getUserSettings(user),
      getProfileAvatarVersion(user),
    ])
    const version = avatarVersion ? `?v=${avatarVersion.getTime()}` : ''
    return {
      avatar_url: `${buildProfileUrl(webHost, user)}/avatar.png${version}`,
      display_name: settings?.display_name || null,
    }
  }

export const createStatusDeps = (opts: StatusDepsOptions): StatusDeps => {
  const { articleMentions, deliver, thread } = opts
  return {
    articleMentions,
    deliverText: (user, post) => deliver?.createdText(user, post),
    editPost: (user, post, message) =>
      editFeedPost({ articleMentions, deliver, thread }, user, post, { message }),
    isDeletedUser: opts.isDeletedUser,
    origin: opts.webHost,
    publishReply: opts.publishReply,
    removePost: (user, post) => removeFeedPost({ deliver, thread }, user, post),
    store: {
      createPost: createAppPost,
      getPost: getFeedPostById,
      getPostByKey: getAppPostByIdempotencyKey,
      listHeldReplies: listPublicTimelineRepliesUnder,
      listOwnReplies: listPublicReplyPostsUnder,
      presentation: presentationOf(opts.webHost),
    },
  }
}

/** The app that asks and the person it asks for, both named by its token. */
export interface AppActor {
  user: string
  client_id: string
}

export type StatusResult<T> =
  | { ok: true; value: T }
  | { ok: false; code: 403 | 404 | 422 | 502; error: string }

const refuse = (code: 403 | 404 | 422 | 502, error: string) => ({ code, error, ok: false }) as const

const NOT_FOUND = refuse(404, 'Record not found')

export const getAccount = async (deps: StatusDeps, user: string): Promise<MastodonAccount> =>
  localAccount(deps.origin, user, await deps.store.presentation(user))

/** Any user's post that anyone may read, or null when there is none; a failed read is thrown. */
const findOpenPost = async (deps: StatusDeps, user: string, id: string): Promise<FeedPostRecord | null> => {
  if (deps.isDeletedUser(user)) return null
  try {
    const post = await deps.store.getPost(user, id)
    return post && isOpenPost(post) ? post : null
  } catch (error) {
    if (isMissingDatabase(error)) return null
    throw error
  }
}

const isStatus = (post: FeedPostRecord): boolean => post.kind === 'text' || post.kind === 'reply'

/** The id of the post `post` answers, when that is a status of this server that can be read. */
const answeredStatusId = async (deps: StatusDeps, post: FeedPostRecord): Promise<string | null> => {
  const ref = post.in_reply_to_uri == null ? null : localPostOfUri(deps.origin, post.in_reply_to_uri)
  const answered = ref && (await findOpenPost(deps, ref.user, ref.post_id))
  return ref && answered && isStatus(answered) ? statusId(ref.user, ref.post_id) : null
}

const toStatus = async (deps: StatusDeps, user: string, post: FeedPostRecord): Promise<MastodonStatus> =>
  postStatus(deps.origin, user, post, await getAccount(deps, user), await answeredStatusId(deps, post))

const findOpenStatus = async (
  deps: StatusDeps,
  id: string,
): Promise<{ user: string; post: FeedPostRecord } | null> => {
  const ref = parseStatusId(id)
  const post = ref && (await findOpenPost(deps, ref.user, ref.post_id))
  return ref && post && isStatus(post) ? { post, user: ref.user } : null
}

const createReply = async (
  deps: StatusDeps,
  user: string,
  body: { message: string; visibility: FeedVisibility },
  answeredId: string,
  app: AppPostOrigin,
): Promise<StatusResult<{ record: FeedPostRecord; created: boolean }>> => {
  const ref = parseStatusId(answeredId)
  const answered = ref && (await findOpenPost(deps, ref.user, ref.post_id))
  if (!ref || !answered) return refuse(422, 'in_reply_to_id names no public status of this server')
  let created = false
  const published = await deps.publishReply(
    user,
    {
      ...ownReplyAuthor(deps.origin, ref.user),
      object_uri: `${ownObjectPrefix(deps.origin, ref.user)}${answered.id}`,
    },
    body,
    async (author, input) => {
      const stored = await deps.store.createPost(author, { ...input, ...app, kind: 'reply' })
      created = stored.created
      return stored
    },
  )
  if (published.ok) return { ok: true, value: { created, record: published.record } }
  return refuse(502, published.error)
}

const createText = async (
  deps: StatusDeps,
  user: string,
  body: { message: string; visibility: FeedVisibility },
  app: AppPostOrigin,
): Promise<{ record: FeedPostRecord; created: boolean }> => {
  const input = await textPostInput(deps.articleMentions, user, body)
  const stored = await deps.store.createPost(user, { ...input, ...app, kind: 'text' })
  if (stored.created) {
    requestOwnPostCard(user, stored.record, deps.origin)
    deps.deliverText(user, stored.record)
  }
  return stored
}

/** A status, and whether this call made it rather than found the one an earlier call made. */
export type CreateStatusResult =
  | { ok: true; value: MastodonStatus; created: boolean }
  | Extract<StatusResult<MastodonStatus>, { ok: false }>

/** The same `idempotencyKey` from the same app answers the first post, without publishing again. */
export const createStatus = async (
  deps: StatusDeps,
  { client_id, user }: AppActor,
  body: MastodonStatusBody,
  idempotencyKey: string | undefined,
): Promise<CreateStatusResult> => {
  if (idempotencyKey !== undefined && idempotencyKey.length > MAX_IDEMPOTENCY_KEY_LENGTH) {
    return refuse(422, `Idempotency-Key may be at most ${MAX_IDEMPOTENCY_KEY_LENGTH} characters`)
  }
  const earlier = idempotencyKey ? await deps.store.getPostByKey(user, client_id, idempotencyKey) : null
  if (earlier) return { created: false, ok: true, value: await toStatus(deps, user, earlier) }

  const visibility = body.visibility ?? 'public'
  const post = {
    message: body.status,
    visibility: visibility === 'private' ? ('followers' as const) : visibility,
  }
  const app = { app_client_id: client_id, idempotency_key: idempotencyKey || undefined }
  const stored = body.in_reply_to_id
    ? await createReply(deps, user, post, body.in_reply_to_id, app)
    : ({ ok: true, value: await createText(deps, user, post, app) } as const)
  if (!stored.ok) return stored
  const { created, record } = stored.value
  return { created, ok: true, value: await toStatus(deps, user, record) }
}

const findOwnStatus = async (
  deps: StatusDeps,
  { client_id, user }: AppActor,
  id: string,
): Promise<StatusResult<FeedPostRecord>> => {
  const ref = parseStatusId(id)
  const post = ref?.user === user ? await deps.store.getPost(user, ref.post_id) : null
  if (!post) return NOT_FOUND
  if (post.app_client_id !== client_id) return refuse(403, 'This app did not make that status')
  return { ok: true, value: post }
}

export const editStatus = async (
  deps: StatusDeps,
  actor: AppActor,
  id: string,
  message: string,
): Promise<StatusResult<MastodonStatus>> => {
  const found = await findOwnStatus(deps, actor, id)
  if (!found.ok) return found
  const edited = await deps.editPost(actor.user, found.value, message)
  if (!edited.ok) return edited.status === 404 ? NOT_FOUND : refuse(422, edited.refusal.error)
  return { ok: true, value: await toStatus(deps, actor.user, edited.record) }
}

/** Answers the status as it was. */
export const deleteStatus = async (
  deps: StatusDeps,
  actor: AppActor,
  id: string,
): Promise<StatusResult<MastodonStatus>> => {
  const found = await findOwnStatus(deps, actor, id)
  if (!found.ok) return found
  const status = await toStatus(deps, actor.user, found.value)
  return (await deps.removePost(actor.user, found.value)) ? { ok: true, value: status } : NOT_FOUND
}

export const getStatus = async (deps: StatusDeps, id: string): Promise<StatusResult<MastodonStatus>> => {
  const found = await findOpenStatus(deps, id)
  return found ? { ok: true, value: await toStatus(deps, found.user, found.post) } : NOT_FOUND
}

/** The chain of this server's open posts above `post`, the topmost first. */
const ancestorsOf = async (
  deps: StatusDeps,
  uri: string,
  post: FeedPostRecord,
): Promise<MastodonStatus[]> => {
  const chain: MastodonStatus[] = []
  const seen = new Set([uri])
  let above = post.in_reply_to_uri
  while (above != null && chain.length < MAX_ANCESTORS && !seen.has(above)) {
    seen.add(above)
    const ref = localPostOfUri(deps.origin, above)
    const parent = ref && (await findOpenPost(deps, ref.user, ref.post_id))
    if (!ref || !parent || !isStatus(parent)) break
    chain.push(await toStatus(deps, ref.user, parent))
    above = parent.in_reply_to_uri
  }
  return chain.reverse()
}

interface HeldReply {
  uri: string
  parent_uri: string
  at: Date
  status: (in_reply_to_id: string) => MastodonStatus
}

/** The open replies under any of `uris` that `owner` wrote or holds, oldest first. */
const repliesUnder = async (
  deps: StatusDeps,
  owner: string,
  account: MastodonAccount,
  uris: string[],
): Promise<HeldReply[]> => {
  const { origin, store } = deps
  const prefix = ownObjectPrefix(origin, owner)
  const [held, own] = await Promise.all([
    store.listHeldReplies(owner, uris, MAX_DESCENDANTS),
    store.listOwnReplies(owner, uris, MAX_DESCENDANTS),
  ])
  const ownReply = (post: FeedPostRecord): HeldReply => ({
    at: post.created_at,
    parent_uri: post.in_reply_to_uri ?? '',
    status: (parentId) => postStatus(origin, owner, post, account, parentId),
    uri: `${prefix}${post.id}`,
  })
  const heldReply = (entry: TimelineEntryRecord): HeldReply => ({
    at: entry.published_at,
    parent_uri: entry.in_reply_to_uri ?? '',
    status: (parentId) => heldReplyStatus(origin, owner, entry, parentId),
    uri: entry.object_uri,
  })
  // The owner's posts are read from the posts themselves: a timeline copy of one may be out of date.
  const others = held.filter((entry) => !entry.object_uri.startsWith(prefix))
  return [...own.map(ownReply), ...others.map(heldReply)].sort((a, b) => a.at.getTime() - b.at.getTime())
}

/**
 * The replies below a post, each after the one it answers; the latest ones when there are more than
 * fit. Reads the owner's database alone.
 */
const descendantsOf = async (
  deps: StatusDeps,
  owner: string,
  account: MastodonAccount,
  root: { id: string; uri: string },
): Promise<MastodonStatus[]> => {
  const ids = new Map([[root.uri, root.id]])
  const children = new Map<string, { uri: string; status: MastodonStatus }[]>()
  let level = [root.uri]
  const room = () => MAX_DESCENDANTS + 1 - ids.size
  for (let depth = 0; depth < MAX_DESCENDANT_LEVELS && level.length > 0 && room() > 0; depth++) {
    const next: string[] = []
    const unseen = (await repliesUnder(deps, owner, account, level)).filter((reply) => !ids.has(reply.uri))
    for (const reply of unseen.slice(-room())) {
      const parentId = ids.get(reply.parent_uri)
      if (parentId === undefined || ids.has(reply.uri)) continue
      const status = reply.status(parentId)
      ids.set(reply.uri, status.id)
      children.set(reply.parent_uri, [...(children.get(reply.parent_uri) ?? []), { status, uri: reply.uri }])
      next.push(reply.uri)
    }
    level = next
  }
  const inThreadOrder = (uri: string): MastodonStatus[] =>
    (children.get(uri) ?? []).flatMap((child) => [child.status, ...inThreadOrder(child.uri)])
  return inThreadOrder(root.uri)
}

export const getContext = async (deps: StatusDeps, id: string): Promise<StatusResult<MastodonContext>> => {
  const found = await findOpenStatus(deps, id)
  if (!found) return NOT_FOUND
  const { post, user } = found
  const root = { id: statusId(user, post.id), uri: `${ownObjectPrefix(deps.origin, user)}${post.id}` }
  const account = await getAccount(deps, user)
  return {
    ok: true,
    value: {
      ancestors: await ancestorsOf(deps, root.uri, post),
      descendants: await descendantsOf(deps, user, account, root),
    },
  }
}
