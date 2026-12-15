import type { ReadOnlyRefusal } from '../../services/account-gate.ts'
import type { Scrobble } from '../../services/scrobbles.ts'
import type { ListensPage, StoredScrobbleRow } from './listenbrainz-read.ts'

import { isApiToken } from '../../services/api-tokens.ts'

export interface ScrobbleReceiverDeps {
  /** The owner of a named API token, or null for an unknown, revoked or deleted user's one. */
  resolveApiToken: (token: string) => Promise<string | null>
  /** The 402 body for a read-only account (plan expired past the grace period), which stores nothing new. */
  readOnlyRefusal: (user: string) => Promise<ReadOnlyRefusal | null>
  storeScrobbles: (user: string, scrobbles: Scrobble[]) => Promise<{ stored: number }>
  /** Stored scrobbles strictly between the bounds, newest first; with only `minTs`, the ones right after it. */
  listScrobbles: (user: string, page: ListensPage) => Promise<StoredScrobbleRow[]>
  scrobbleSpan: (user: string) => Promise<{ count: number; oldest: Date | null; latest: Date | null }>
  onActivitySynced?: (user: string, activityType: string, start: Date, end: Date) => void
  now?: () => Date
}

const DAY_MS = 24 * 60 * 60 * 1000

/**
 * A clock a little off is fine; a play more than a day ahead is a client bug, and stored would sit on the timeline.
 * A time past what a Date holds is an Invalid Date, whose NaN would pass a plain `>` and fail in the database.
 */
export const isTooFarAhead = (timestamp: Date, now: Date): boolean =>
  !(timestamp.getTime() - now.getTime() <= DAY_MS)

export const resolveToken = async (
  deps: Pick<ScrobbleReceiverDeps, 'resolveApiToken'>,
  token: string | undefined,
): Promise<string | null> => (token && isApiToken(token) ? deps.resolveApiToken(token) : null)

/** Stores the plays and runs the deduction and tag rules over their span, as the Last.fm pull does. */
export const receiveScrobbles = async (
  deps: Pick<ScrobbleReceiverDeps, 'onActivitySynced' | 'storeScrobbles'>,
  user: string,
  scrobbles: Scrobble[],
): Promise<void> => {
  if (scrobbles.length === 0) return
  await deps.storeScrobbles(user, scrobbles)
  const times = scrobbles.map((s) => s.timestamp.getTime())
  deps.onActivitySynced?.(user, '*', new Date(Math.min(...times)), new Date(Math.max(...times)))
}

/** A storage error's code or class, never its message: a database message can quote a value of the request. */
export const errorKind = (error: unknown): string => {
  const code = (error as { code?: unknown } | null)?.code
  if (typeof code === 'string') return code
  return error instanceof Error ? error.name : 'unknown error'
}

/** What a body parser's error was, for answering it in the protocol's shape. */
export const bodyErrorStatus = (err: unknown): 413 | 400 | null => {
  const status = (err as { status?: unknown } | null)?.status
  if (status === 413) return 413
  if (typeof status === 'number' && status >= 400 && status < 500) return 400
  return null
}
