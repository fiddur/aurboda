import type { ComponentChildren } from 'preact'

import { useQuery, type UseQueryResult } from '@tanstack/react-query'
import { useLocation, useRoute } from 'preact-iso'
import { useEffect, useMemo, useRef, useState } from 'preact/hooks'

import type { Activity } from '../../state/api/types'

import { useWeightUnit } from '../../components/useWeightUnit'
import { useAccountStorage } from '../../state/account-storage'
import { fetchActivityById } from '../../state/api'
import { auth } from '../../state/auth'
import { retryUpTo } from '../../state/server-reach'
import { isNotFound } from '../../utils/is-not-found'
import { usePageTitle } from '../../utils/pageTitle'
import { safeBackPath } from './backPath'
import { detailUrl, sessionUrl, STRENGTH_TYPE } from './constants'
import { clearLiveDraft, readLiveDraft, writeLiveDraft } from './draftStorage'
import { timesFromActivity } from './formModel'
import { LiveSession } from './LiveSession'
import { PastSession } from './PastSession'
import { liveBlocksFromPlan } from './planModel'
import { useStrengthPlan } from './queries'
import {
  blocksFromSets,
  isDirty,
  isEditable,
  isInProgress,
  liveDraftFromServer,
  loggedSetCount,
  newLiveDraft,
  planFromSession,
  type SessionDraft,
  setLabel,
  setsOfData,
} from './sessionModel'
import { resumableDraft } from './startModel'
import { UnsavedVersion } from './UnfinishedCard'
import './style.css'

interface LiveState {
  key: string
  draft: SessionDraft
  notice?: string
}

const PLAN_GONE = 'That plan no longer exists. Starting an empty session.'

const ReadOnlySession = ({
  activity,
  id,
  notice,
}: {
  activity: Activity
  id: string
  notice?: ComponentChildren
}) => {
  const unit = useWeightUnit()
  return (
    <div class="page page--narrow strength-page">
      <header class="strength-sticky-header">
        <h1>Session</h1>
        <a class="btn-secondary" href={detailUrl(id)}>
          Open the session
        </a>
      </header>
      {notice}
      <p class="strength-muted">
        This session comes from {activity.source ?? 'another source'}; change it on the session page.
      </p>
      {blocksFromSets(setsOfData(activity.data)).map((block) => (
        <section key={block.id} class="strength-card strength-block">
          <h2>{block.exercise}</h2>
          <ol class="strength-sets">
            {block.sets.map((set, i) => (
              <li key={i} class="strength-set strength-set-row">
                <span class="strength-set-number">{i + 1}</span>
                <span class="strength-set-label">{setLabel(set, unit)}</span>
              </li>
            ))}
          </ol>
        </section>
      ))}
    </div>
  )
}

const OtherDraftNotice = ({ draft }: { draft: SessionDraft }) => (
  <div class="page page--narrow strength-page">
    <h1>Session</h1>
    <div class="strength-card">
      <p>
        This device holds another session with sets that are not saved yet. Finish or continue that one first.
      </p>
      <a class="btn-primary" href={draft.id ? sessionUrl(draft.id) : '/strength/live'}>
        Continue that session
      </a>
    </div>
  </div>
)

type SavedMode =
  | { kind: 'loading' }
  | { kind: 'error' }
  | { kind: 'gone' }
  | { kind: 'live'; draft: SessionDraft }
  | { kind: 'other-draft'; draft: SessionDraft }
  | { kind: 'read-only'; activity: Activity }
  | { kind: 'edit'; activity: Activity }

type ActivityQuery = Pick<UseQueryResult<{ activity: Activity }>, 'data' | 'error' | 'isLoading'>

/** The server answers with a discarded session too, marked as deleted. */
const isGone = ({ data, error }: ActivityQuery): boolean =>
  data ? Boolean(data.activity.deleted_at) : isNotFound(error)

/** Finished or discarded elsewhere, with nothing unsaved here. No answer from the server says neither. */
const isOver = (local: SessionDraft, query: ActivityQuery): boolean =>
  !isDirty(local) && (isGone(query) || (query.data ? !isInProgress(query.data.activity.data) : false))

/** A dirty local draft of this session wins over the server copy; one of another session blocks it. */
const liveMode = (id: string, activity: Activity, local: SessionDraft | undefined): SavedMode => {
  if (local && isDirty(local)) {
    if (local.id === id) return { draft: local, kind: 'live' }
    if (loggedSetCount(local.blocks) > 0) return { draft: local, kind: 'other-draft' }
  }
  const start_time = activity.start_time.toISOString()
  return { draft: liveDraftFromServer({ data: activity.data, id, start_time }), kind: 'live' }
}

const savedMode = (id: string, query: ActivityQuery, local: SessionDraft | undefined): SavedMode => {
  if (query.isLoading) return { kind: 'loading' }
  const activity = query.data?.activity
  if (!activity || isGone(query)) {
    if (local?.id === id && !isOver(local, query)) return { draft: local, kind: 'live' }
    return { kind: isGone(query) ? 'gone' : 'error' }
  }
  if (isInProgress(activity.data)) return liveMode(id, activity, local)
  return activity.activity_type === STRENGTH_TYPE && isEditable(activity, id)
    ? { activity, kind: 'edit' }
    : { activity, kind: 'read-only' }
}

const EndedSession = ({
  activity,
  back,
  editable,
  id,
  local,
  onForget,
}: {
  activity: Activity
  back?: string
  editable: boolean
  id: string
  local: SessionDraft | undefined
  onForget: () => void
}) => {
  const unsaved = local?.id === id && isDirty(local) ? local : undefined
  const [editsUnsaved, setEditsUnsaved] = useState(false)
  const notice = unsaved && !editsUnsaved && (
    <UnsavedVersion
      draft={unsaved}
      onUse={editable ? () => setEditsUnsaved(true) : undefined}
      onDelete={onForget}
    />
  )
  if (!editable) return <ReadOnlySession activity={activity} id={id} notice={notice} />
  return (
    <PastSession
      key={editsUnsaved ? 'unsaved' : 'saved'}
      back={back}
      edit={{
        blocks: (editsUnsaved && unsaved?.blocks) || blocksFromSets(setsOfData(activity.data)),
        id,
        times: timesFromActivity(activity.start_time, activity.end_time),
      }}
      notice={notice}
      onSaved={() => editsUnsaved && onForget()}
    />
  )
}

const SavedSession = ({
  id,
  back,
  onLive,
}: {
  id: string
  back?: string
  onLive: (state: LiveState) => void
}) => {
  const query = useQuery({
    gcTime: 0,
    queryFn: () => fetchActivityById(id),
    queryKey: ['entity-detail', 'activity', id, 'strength'],
    retry: retryUpTo(1),
    staleTime: 0,
  })
  const storage = useAccountStorage()
  const [local, setLocal] = useState(() => readLiveDraft(storage))
  const forget = () => {
    // Another tab may have started a session since, and its draft is kept in the same place.
    if (readLiveDraft(storage)?.id === id) clearLiveDraft(storage)
    setLocal(undefined)
  }
  const activity = query.data?.activity
  usePageTitle(activity?.title)
  const mode = useMemo(
    () => savedMode(id, { data: query.data, error: query.error, isLoading: query.isLoading }, local),
    [id, query.data, query.error, query.isLoading, local],
  )
  const liveDraft = mode.kind === 'live' ? mode.draft : undefined

  useEffect(() => {
    if (!liveDraft) return
    writeLiveDraft(liveDraft, storage)
    onLive({ draft: liveDraft, key: id })
  }, [liveDraft, id, onLive, storage])

  switch (mode.kind) {
    case 'loading':
    case 'live':
      return <p class="loading">Loading…</p>
    case 'error':
      return <p class="error">The session could not be loaded.</p>
    case 'gone':
      return <p class="error">This session is deleted.</p>
    case 'other-draft':
      return <OtherDraftNotice draft={mode.draft} />
    case 'read-only':
    case 'edit':
      return (
        <EndedSession
          activity={mode.activity}
          back={back}
          editable={mode.kind === 'edit'}
          id={id}
          local={local}
          onForget={forget}
        />
      )
  }
}

const NewSession = ({
  repeat,
  plan,
  onLive,
}: {
  repeat?: string
  plan?: string
  onLive: (state: LiveState) => void
}) => {
  const { route } = useLocation()
  const [startedAt] = useState(() => new Date().toISOString())
  const storage = useAccountStorage()
  const [local, setLocal] = useState(() => readLiveDraft(storage))
  const resumable = resumableDraft(local, { plan, repeat })
  const saved = useQuery({
    enabled: Boolean(resumable?.id),
    gcTime: 0,
    queryFn: () => fetchActivityById(resumable?.id ?? ''),
    queryKey: ['entity-detail', 'activity', resumable?.id, 'strength'],
    retry: false,
    staleTime: 0,
  })
  const source = useQuery({
    enabled: !resumable && Boolean(repeat),
    queryFn: () => fetchActivityById(repeat ?? ''),
    queryKey: ['entity-detail', 'activity', repeat, 'strength'],
    retry: retryUpTo(1),
  })
  const planSource = useStrengthPlan(plan, !resumable)

  useEffect(() => {
    if (resumable?.id) {
      if (saved.isLoading) return
      if (!isOver(resumable, saved)) {
        route(sessionUrl(resumable.id), true)
        return
      }
      setLocal(undefined)
      return
    }
    if (resumable) {
      onLive({ draft: resumable, key: 'local' })
      return
    }
    if (plan && planSource.isLoading) return
    if (repeat && source.isLoading) return
    const fromPlan = planSource.data
    const draft = fromPlan
      ? newLiveDraft(startedAt, liveBlocksFromPlan(fromPlan.sets), fromPlan.id)
      : newLiveDraft(startedAt, source.data ? planFromSession(setsOfData(source.data.activity.data)) : [])
    writeLiveDraft(draft, storage)
    onLive({ draft, key: 'new', ...(plan && planSource.isError ? { notice: PLAN_GONE } : {}) })
  }, [
    resumable,
    saved.isLoading,
    saved.data,
    saved.error,
    repeat,
    plan,
    source.isLoading,
    source.data,
    planSource.isLoading,
    planSource.isError,
    planSource.data,
    startedAt,
    route,
    onLive,
    storage,
  ])

  return <p class="loading">Loading…</p>
}

const SessionPage = () => {
  const { params, query } = useRoute()
  const routeId = params.id as string | undefined
  const [live, setLive] = useState<LiveState | undefined>()
  const liveId = useRef<string | undefined>(undefined)

  const showLive = live !== undefined && routeId === liveId.current

  const onLive = useRef((state: LiveState) => {
    liveId.current = state.draft.id
    setLive(state)
  }).current

  if (showLive) {
    return (
      <LiveSession
        key={live.key}
        initial={live.draft}
        notice={live.notice}
        onId={(id) => {
          liveId.current = id
        }}
      />
    )
  }
  if (routeId) {
    return <SavedSession key={routeId} id={routeId} back={safeBackPath(query.back)} onLive={onLive} />
  }
  return <NewSession repeat={query.repeat} plan={query.plan} onLive={onLive} />
}

/** Sets are kept and saved for an account, so without one there is nowhere for them to go. */
const LoginFirst = () => (
  <div class="page page--narrow strength-page">
    <h1>Session</h1>
    <p>Please log in to log a session.</p>
  </div>
)

export function StrengthSession() {
  const { user } = auth.value
  return user ? <SessionPage key={user} /> : <LoginFirst />
}

export function StrengthLog() {
  const { user } = auth.value
  return user ? <PastSession key={user} /> : <LoginFirst />
}
