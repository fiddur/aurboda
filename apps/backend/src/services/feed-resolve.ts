/**
 * Opening a post or account on another server by its address: what the "interact from your own
 * server" flow lands on. An account is only described. A post is stored as a timeline entry, since
 * liking, boosting and replying all address one, and marked `looked_up` so it stays out of the home
 * timeline. Following and reacting are the existing, separate actions.
 *
 * Any site can send a signed-in reader to the page, which looks the address up at once. So every
 * fetch here is signed as the instance actor, never as the reader: their key id would tell the
 * server behind the link which account just followed it.
 */
import type { ResolvedAccount, TimelineEntry } from '@aurboda/api-spec'
import type { Federation } from '@fedify/fedify'
import type { Actor, Object as APObject } from '@fedify/fedify/vocab'

import { isActor, Note } from '@fedify/fedify/vocab'

import {
  type FeedFollowingRecord,
  getFeedFollowingByActor,
  getTimelineEntryByObjectUri,
  getTimelineEntryShowingNote,
  type TimelineAuthor,
  type TimelineEntryRecord,
} from '../db/index.ts'
import { extractActorPresentation } from './activitypub/actor-presentation.ts'
import { ingestNoteForRecipient } from './activitypub/federation.ts'
import { INSTANCE_ACTOR_ID } from './activitypub/instance-actor.ts'
import { resolveBoostAuthor } from './activitypub/remote-lookup.ts'
import { signedFetchOptions } from './activitypub/signed-lookup.ts'
import { createAurbodaEnricher } from './activitypub/timeline-enrich.ts'
import { entryWithReactions } from './feed-reactions.ts'
import { serializeFollowing } from './following.ts'
import { ownActorUri } from './timeline.ts'
import { withTimeout } from './with-timeout.ts'

const LOOKUP_TIMEOUT_MS = 10_000

type Failure = { ok: false; status: number; error: string }

export type ResolveResult =
  | { ok: true; kind: 'account'; account: ResolvedAccount }
  | { ok: true; kind: 'post'; entry: TimelineEntry }
  | Failure

export type ResolveFediverse = (user: string, uri: string) => Promise<ResolveResult>

const failure = (status: number, error: string): Failure => ({ error, ok: false, status })

const CANNOT_SHOW = failure(422, 'That post cannot be shown here.')

/** What to look up: `host` is set for a URL only, whose post must live on that very host. */
export type FediverseAddress = { ok: true; target: string; host: string | null } | Failure

const HANDLE = /^(?:acct:|@)?([^\s@/:?#]+)@([^\s@/?#]+)$/i

/** Accepts an `https:` URL on another server, `@user@host`, `user@host` and `acct:user@host`. */
export const parseFediverseAddress = (raw: string, origin: string): FediverseAddress => {
  const input = raw.trim()
  const handle = HANDLE.exec(input)
  if (handle != null && URL.canParse(`https://${handle[2]}`)) {
    return { host: null, ok: true, target: `@${handle[1]}@${handle[2]}` }
  }
  const url = URL.canParse(input) ? new URL(input) : null
  if (url?.protocol !== 'https:') return failure(400, 'Not a fediverse address.')
  if (url.origin === new URL(origin).origin) return failure(422, 'That address is on this server.')
  return { host: url.host, ok: true, target: url.href }
}

export interface ResolveDeps {
  /** Canonical web origin, e.g. `https://aurboda.net`. */
  origin: string
  lookup: (target: string) => Promise<APObject | null>
  getFollowing: (user: string, actorUri: string) => Promise<FeedFollowingRecord | null>
  /** The entry already showing this Note, directly or as a boost card. */
  findShownEntry: (user: string, noteUri: string) => Promise<TimelineEntryRecord | null>
  resolveAuthor: (user: string, attributionId: URL) => Promise<TimelineAuthor | null>
  /** Stores the Note as a looked-up entry; false when it is refused. */
  ingest: (user: string, note: Note, author: TimelineAuthor) => Promise<boolean>
  loadEntry: (user: string, noteUri: string) => Promise<TimelineEntryRecord | null>
  serializeEntry: (user: string, record: TimelineEntryRecord) => Promise<TimelineEntry>
  lookupTimeoutMs?: number
}

const profileUrl = (actor: Actor): string | null =>
  actor.url instanceof URL && (actor.url.protocol === 'https:' || actor.url.protocol === 'http:')
    ? actor.url.href
    : null

const resolveAccount = async (
  deps: ResolveDeps,
  user: string,
  actor: Actor,
  id: URL,
): Promise<ResolveResult> => {
  const [presentation, following] = await Promise.all([
    extractActorPresentation(actor),
    deps.getFollowing(user, id.href),
  ])
  return {
    account: {
      ...presentation,
      actor_uri: id.href,
      following: following == null ? null : serializeFollowing(following),
      is_self: id.href === ownActorUri(deps.origin, user),
      url: profileUrl(actor),
    },
    kind: 'account',
    ok: true,
  }
}

const resolvePost = async (
  deps: ResolveDeps,
  user: string,
  note: Note,
  requestedHost: string,
): Promise<ResolveResult> => {
  const attributionId = note.attributionIds[0]
  if (note.id == null || attributionId == null) return CANNOT_SHOW
  if (note.id.host !== requestedHost || attributionId.host !== requestedHost) return CANNOT_SHOW

  // A post the timeline shows is never stored a second time: a direct entry of a Note replaces its
  // boost cards, so opening a link would take the card out of the home timeline. One only opened
  // before is fetched afresh, since no delivery keeps it up with its author's edits.
  const shown = await deps.findShownEntry(user, note.id.href)
  const answer = async (record: TimelineEntryRecord): Promise<ResolveResult> => ({
    entry: await deps.serializeEntry(user, record),
    kind: 'post',
    ok: true,
  })
  if (shown != null && !shown.looked_up) return answer(shown)

  const author = await deps.resolveAuthor(user, attributionId)
  if (author == null) {
    return shown == null
      ? failure(502, 'Couldn’t reach the author’s server. Please try again later.')
      : answer(shown)
  }
  if (!(await deps.ingest(user, note, author))) return CANNOT_SHOW
  const stored = await deps.loadEntry(user, note.id.href)
  return stored == null ? CANNOT_SHOW : answer(stored)
}

export const resolveFediverseUrl = async (
  deps: ResolveDeps,
  user: string,
  rawUri: string,
): Promise<ResolveResult> => {
  const address = parseFediverseAddress(rawUri, deps.origin)
  if (!address.ok) return address
  const object = await withTimeout(
    deps.lookup(address.target),
    deps.lookupTimeoutMs ?? LOOKUP_TIMEOUT_MS,
  ).catch(() => null)
  if (object == null) return failure(404, 'Could not find a post or account at that address.')
  if (isActor(object)) {
    return object.id == null
      ? failure(404, 'Could not find a post or account at that address.')
      : resolveAccount(deps, user, object, object.id)
  }
  // A handle names an account: whatever else its WebFinger points at was not asked for.
  return object instanceof Note && address.host != null
    ? resolvePost(deps, user, object, address.host)
    : failure(422, 'Only posts and accounts can be opened here.')
}

/** The resolver wired to Fedify (fetches signed as the instance actor) and the database. */
export const createFediverseResolver = ({
  federation,
  origin,
}: {
  federation: Federation<void>
  origin: string
}): ResolveFediverse => {
  const enrich = createAurbodaEnricher(origin)
  const context = () => federation.createContext(new URL(origin))
  const deps: ResolveDeps = {
    findShownEntry: getTimelineEntryShowingNote,
    getFollowing: getFeedFollowingByActor,
    ingest: (user, note, author) =>
      ingestNoteForRecipient(user, note, author, enrich, origin, { lookedUp: true }),
    loadEntry: getTimelineEntryByObjectUri,
    lookup: async (target) => {
      const ctx = context()
      return ctx.lookupObject(target, await signedFetchOptions(ctx, INSTANCE_ACTOR_ID))
    },
    origin,
    resolveAuthor: (user, attributionId) =>
      resolveBoostAuthor(context(), user, attributionId, INSTANCE_ACTOR_ID),
    serializeEntry: (user, record) => entryWithReactions(user, origin, record),
  }
  return (user, uri) => resolveFediverseUrl(deps, user, uri)
}
