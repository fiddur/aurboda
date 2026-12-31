import type { Activity } from '../../state/api/types'

import { isNotFound } from '../../utils/is-not-found'
import { STRENGTH_TYPE } from './constants'
import {
  isDirty,
  isEditable,
  isInProgress,
  liveDraftFromServer,
  loggedSetCount,
  type SessionDraft,
} from './sessionModel'

export type SavedMode =
  | { kind: 'loading' }
  | { kind: 'error'; needsConnection?: true }
  | { kind: 'gone' }
  | { kind: 'live'; draft: SessionDraft }
  | { kind: 'other-draft'; draft: SessionDraft }
  | { kind: 'read-only'; activity: Activity }
  | { kind: 'edit'; activity: Activity }

export interface ActivityQuery {
  data: { activity: Activity } | undefined
  error: unknown
  isLoading: boolean
  /** The data is a copy kept on this device, which can be older than the draft. */
  kept?: boolean
}

/** The server answers with a discarded session too, marked as deleted. */
const isGone = ({ data, error }: ActivityQuery): boolean =>
  data ? Boolean(data.activity.deleted_at) : isNotFound(error)

/**
 * Finished or discarded elsewhere, with nothing unsaved here. No answer from the server says neither; a kept copy
 * can say so, since an ended session does not go on again.
 */
export const isOver = (local: SessionDraft, query: ActivityQuery): boolean =>
  !isDirty(local) && (isGone(query) || (query.data ? !isInProgress(query.data.activity.data) : false))

/**
 * A dirty local draft of this session wins over the server's version; one of another session blocks it. A kept copy
 * loses to any local draft of the session and never makes one: its first save would replace the sets logged since.
 */
const liveMode = (
  id: string,
  activity: Activity,
  local: SessionDraft | undefined,
  kept: boolean,
): SavedMode => {
  if (local?.id === id && (kept || isDirty(local))) return { draft: local, kind: 'live' }
  if (local && local.id !== id && isDirty(local) && loggedSetCount(local.blocks) > 0) {
    return { draft: local, kind: 'other-draft' }
  }
  if (kept) return { kind: 'error', needsConnection: true }
  const start_time = activity.start_time.toISOString()
  return { draft: liveDraftFromServer({ data: activity.data, id, start_time }), kind: 'live' }
}

export const savedMode = (id: string, query: ActivityQuery, local: SessionDraft | undefined): SavedMode => {
  if (query.isLoading) return { kind: 'loading' }
  const activity = query.data?.activity
  if (!activity || isGone(query)) {
    if (local?.id === id && !isOver(local, query)) return { draft: local, kind: 'live' }
    return { kind: isGone(query) ? 'gone' : 'error' }
  }
  if (isInProgress(activity.data)) return liveMode(id, activity, local, Boolean(query.kept))
  return activity.activity_type === STRENGTH_TYPE && isEditable(activity, id)
    ? { activity, kind: 'edit' }
    : { activity, kind: 'read-only' }
}
