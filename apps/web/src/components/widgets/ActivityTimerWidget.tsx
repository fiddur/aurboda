import { type ActivityTimerConfig, timerSummary } from '@aurboda/api-spec'
import { useMutation, useQuery, useQueryClient } from '@tanstack/react-query'
import { startOfDay } from 'date-fns'
import { useLocation } from 'preact-iso'
import { useState } from 'preact/hooks'

import type { Activity, ActivityTypeDefinition } from '../../state/api'
import type { TimerRun } from '../TimerPlayer/timerRun'

import { newTypeToCreate } from '../../pages/AddData/activityData'
import { detailUrl } from '../../pages/Strength/constants'
import {
  addActivity,
  addActivityTypeDefinition,
  apiErrorMessage,
  fetchActivities,
  fetchActivityTypeCatalog,
  fetchActivityTypeDefinitions,
  fetchRunningActivities,
  softDeleteActivity,
  startActivity,
  stopActivity,
} from '../../state/api'
import { IconPreview } from '../IconPreview'
import { DiscardButton } from '../RunningActivities/DiscardButton'
import { invalidateRunningViews } from '../RunningActivities/queries'
import { elapsedLabel, RUNNING_QUERY_KEY, runningAction, sinceLabel } from '../RunningActivities/runningModel'
import { timerAudio, timerRunner } from '../TimerPlayer/runner'
import { activityTimerProgress, resumableTimer, timerProgress } from '../TimerPlayer/timerLabels'
import { ResumeSoundsLink, TimerProgressBar } from '../TimerPlayer/TimerPlayer'
import { useNow } from '../useNow'
import {
  cancelsCountIn,
  canUndo,
  isMisTap,
  isSingleTap,
  loggedLabel,
  MIS_TAP_LABEL,
  savedLabel,
  switchStops,
  type TimerTile,
  timerTiles,
  todayLabel,
  todayMinutes,
} from './activityTimer'
import './ActivityTimerWidget.css'

const TODAY_QUERY_KEY = 'activity-timer-today'

type Notice =
  | { id: string; kind: 'saved'; label: string }
  | { kind: 'mistap' }
  | { at: Date; id: string; kind: 'logged' }

type Action =
  | { kind: 'start'; type: string }
  | { activity: Activity; kind: 'stop'; type: string }
  | { id: string; kind: 'discard'; type: string }
  | { kind: 'log'; type: string }
  | { id: string; kind: 'undo'; type: string }

type NoticePatch = Record<string, Notice | null>

interface ActionResult {
  notices: NoticePatch
  openId?: string
}

const stopOrDiscard = async (id: string, start: Date): Promise<Notice> => {
  const now = Date.now()
  if (isMisTap(start, now)) {
    await softDeleteActivity(id)
    return { kind: 'mistap' }
  }
  await stopActivity(id)
  return { id, kind: 'saved', label: savedLabel(start, now) }
}

const PlayIcon = () => (
  <svg width="22" height="22" viewBox="0 0 24 24" fill="currentColor" aria-hidden="true">
    <path d="M8 5v14l11-7z" />
  </svg>
)

const PlusIcon = () => (
  <svg
    width="22"
    height="22"
    viewBox="0 0 24 24"
    fill="none"
    stroke="currentColor"
    stroke-width="2.5"
    aria-hidden="true"
  >
    <path d="M12 5v14M5 12h14" />
  </svg>
)

const NoticeLine = ({
  notice,
  now,
  busy,
  onUndo,
}: {
  notice: Notice
  now: number
  busy: boolean
  onUndo: (id: string) => void
}) => {
  if (notice.kind === 'mistap') return <p class="activity-timer-notice">{MIS_TAP_LABEL}</p>
  const label = notice.kind === 'saved' ? notice.label : loggedLabel(notice.at)
  return (
    <p class="activity-timer-notice">
      {label}
      {notice.kind === 'logged' && canUndo(notice.at, now) && (
        <>
          {' · '}
          <button type="button" class="activity-timer-link" onClick={() => onUndo(notice.id)} disabled={busy}>
            Undo
          </button>
        </>
      )}
      {' · '}
      <a class="activity-timer-link" href={detailUrl(notice.id)}>
        Add details
      </a>
    </p>
  )
}

const RunningBody = ({
  activity,
  defs,
  playing,
  now,
  busy,
  stopping,
  discarding,
  onStop,
  onDiscard,
}: {
  activity: Activity
  defs: ActivityTypeDefinition[]
  playing: TimerRun | null
  now: number
  busy: boolean
  stopping: boolean
  discarding: boolean
  onStop: () => void
  onDiscard: () => void
}) => {
  const action = runningAction(activity)
  const progress = activityTimerProgress(activity, defs, now)
  const paused = playing === null ? resumableTimer(activity, defs, undefined) : undefined
  return (
    <>
      <span class="activity-timer-elapsed">{progress?.text ?? elapsedLabel(activity.start_time, now)}</span>
      <span class="activity-timer-since">
        {progress?.next ?? sinceLabel(activity.start_time, new Date(now))}
        <ResumeSoundsLink activity={activity} timer={paused} linkClass="activity-timer-link" />
      </span>
      {progress && <TimerProgressBar progress={progress} />}
      <span class="activity-timer-actions">
        {action.kind === 'continue' ? (
          <a class="btn-primary" href={action.href}>
            Continue
          </a>
        ) : (
          <>
            <button type="button" class="btn-primary" onClick={onStop} disabled={busy}>
              {stopping ? 'Stopping…' : 'Stop'}
            </button>
            <DiscardButton
              start={activity.start_time}
              now={now}
              onDiscard={onDiscard}
              discarding={discarding}
              disabled={busy}
            />
          </>
        )}
      </span>
    </>
  )
}

/** The tile's own run in its count-in, or with its start still on the way: the phase and Cancel. */
const CountInBody = ({ run, now }: { run: TimerRun; now: number }) => {
  const progress = timerProgress(run.timer, new Date(run.start_sound_at), now)
  const counting = progress.phase.phase === 'count_in'
  return (
    <>
      <span class="activity-timer-elapsed">{progress.text}</span>
      <span class="activity-timer-since">
        {counting ? 'Not logged until the start sound' : (run.error ?? 'Starting…')}
      </span>
      <span class="activity-timer-actions">
        {counting ? (
          <button type="button" class="btn-secondary" onClick={() => timerRunner.cancel()}>
            Cancel
          </button>
        ) : (
          <button
            type="button"
            class="btn-primary"
            onClick={() => void timerRunner.stop().catch(() => undefined)}
          >
            Stop
          </button>
        )}
      </span>
    </>
  )
}

const IdleBody = ({
  tile,
  singleTap,
  disabled,
  onStart,
}: {
  tile: TimerTile
  singleTap: boolean
  disabled: boolean
  onStart: () => void
}) => {
  const label = singleTap ? `Log ${tile.displayName}` : `Start a ${tile.displayName} timer`
  return (
    <>
      {tile.timer && <span class="activity-timer-since">{timerSummary(tile.timer)}</span>}
      <button
        type="button"
        class="activity-timer-play"
        aria-label={label}
        title={label}
        onClick={onStart}
        disabled={disabled}
      >
        {singleTap ? <PlusIcon /> : <PlayIcon />}
      </button>
    </>
  )
}

const Tile = ({
  tile,
  defs,
  singleTap,
  today,
  notice,
  now,
  pending,
  playing,
  onAction,
}: {
  tile: TimerTile
  defs: ActivityTypeDefinition[]
  singleTap: boolean
  today: string | undefined
  notice: Notice | undefined
  now: number
  pending: Action | undefined
  playing: TimerRun | null
  onAction: (action: Action) => void
}) => {
  const busy = pending !== undefined
  const pendingKind = pending?.type === tile.name ? pending.kind : undefined
  const { running } = tile
  const ownRun = playing?.activity_type === tile.name && !running ? playing : null
  const body = ownRun ? (
    <CountInBody run={ownRun} now={now} />
  ) : running ? (
    <RunningBody
      activity={running}
      defs={defs}
      playing={playing}
      now={now}
      busy={busy}
      stopping={pendingKind === 'stop'}
      discarding={pendingKind === 'discard'}
      onStop={() => onAction({ activity: running, kind: 'stop', type: tile.name })}
      onDiscard={() => running.id && onAction({ id: running.id, kind: 'discard', type: tile.name })}
    />
  ) : (
    <IdleBody
      tile={tile}
      singleTap={singleTap}
      disabled={busy || (tile.timer !== undefined && playing !== null)}
      onStart={() => onAction({ kind: singleTap ? 'log' : 'start', type: tile.name })}
    />
  )
  return (
    <li class={running || ownRun ? 'activity-timer-tile running' : 'activity-timer-tile'}>
      <span class="activity-timer-name">
        {tile.icon && <IconPreview icon={tile.icon} size={20} />}
        <strong>{tile.displayName}</strong>
      </span>
      {today && <span class="activity-timer-today">{today}</span>}
      {body}
      {notice && (
        <NoticeLine
          notice={notice}
          now={now}
          busy={busy}
          onUndo={(id) => onAction({ id, kind: 'undo', type: tile.name })}
        />
      )}
    </li>
  )
}

export function ActivityTimerWidget({ config, note }: { config: ActivityTimerConfig; note?: string }) {
  const queryClient = useQueryClient()
  const { route } = useLocation()
  const types = config.activity_types
  const singleTap = isSingleTap(config)
  const [notices, setNotices] = useState<Record<string, Notice>>({})

  const running = useQuery({
    queryFn: fetchRunningActivities,
    queryKey: [...RUNNING_QUERY_KEY],
    refetchInterval: 60_000,
    refetchOnWindowFocus: true,
  })
  const { data: defs = [] } = useQuery({
    queryFn: fetchActivityTypeDefinitions,
    queryKey: ['activityTypeDefinitions'],
    staleTime: 30 * 60 * 1000,
  })
  const { data: catalog = [] } = useQuery({
    queryFn: fetchActivityTypeCatalog,
    queryKey: ['activityTypeCatalog'],
    select: (result) => result.entries,
    staleTime: 30 * 60 * 1000,
  })
  const dayStart = startOfDay(new Date())
  const today = useQuery({
    queryFn: () => fetchActivities(dayStart, new Date(), types),
    queryKey: [TODAY_QUERY_KEY, types.join(','), dayStart.toISOString()],
    select: (activities) => todayMinutes(activities, dayStart),
    staleTime: 60 * 1000,
  })

  const runningActivities = running.data ?? []
  const tiles = timerTiles(types, runningActivities, defs, catalog, singleTap ? undefined : config.timer_ids)
  const playing = timerRunner.run.value
  const ticking =
    tiles.some((t) => t.running) ||
    playing !== null ||
    Object.values(notices).some((n) => n.kind === 'logged')
  const now = useNow(1000, ticking)

  /** Stops the card's other timers, then starts the type: through the player when its tile has a timer. */
  const startTile = async (type: string): Promise<ActionResult> => {
    // One at a time on the card: another tile's run still counting in is cancelled, nothing of it logged.
    if (cancelsCountIn(timerRunner.run.value, type, Date.now())) timerRunner.cancel()
    const stops = switchStops(types, runningActivities, type, Date.now())
    for (const stop of stops) timerRunner.release(stop.id)
    const stopped = await Promise.all(
      stops.map(async (stop) => {
        const activity = runningActivities.find((a) => a.id === stop.id)
        return [stop.type, await stopOrDiscard(stop.id, activity?.start_time ?? new Date())] as const
      }),
    )
    const timer = tiles.find((t) => t.name === type)?.timer
    if (timer) {
      if (!timerRunner.start({ activity_type: type, timer })) {
        throw new Error('A timer is already playing on this page: stop it first.')
      }
    } else {
      const newType = newTypeToCreate(type, defs, catalog)
      if (newType) await addActivityTypeDefinition({ ...newType, separate_type: true })
      await startActivity({ activity_type: type })
    }
    return { notices: Object.fromEntries(stopped) }
  }

  const mutation = useMutation<ActionResult, Error, Action>({
    mutationFn: async (action) => {
      switch (action.kind) {
        case 'start':
          return startTile(action.type)
        case 'stop': {
          const id = action.activity.id
          if (!id) return { notices: {} }
          const notice = await stopOrDiscard(id, action.activity.start_time)
          return {
            notices: { [action.type]: notice },
            openId: notice.kind === 'saved' && config.open_after_stop ? id : undefined,
          }
        }
        case 'discard':
        case 'undo':
          await softDeleteActivity(action.id)
          return { notices: { [action.type]: null } }
        case 'log': {
          const newType = newTypeToCreate(action.type, defs, catalog)
          if (newType) await addActivityTypeDefinition({ ...newType, separate_type: true })
          const at = new Date()
          const result = await addActivity({ activity_type: action.type, start_time: at.toISOString() })
          const id = result.data?.id
          if (!id) return { notices: {} }
          return {
            notices: { [action.type]: { at, id, kind: 'logged' } },
            openId: config.open_after_stop ? id : undefined,
          }
        }
      }
    },
    onSettled: () =>
      Promise.all([
        invalidateRunningViews(queryClient),
        queryClient.invalidateQueries({ queryKey: [TODAY_QUERY_KEY] }),
        queryClient.invalidateQueries({ queryKey: ['activityTypeDefinitions'] }),
      ]),
    onSuccess: ({ notices: patch, openId }) => {
      setNotices((prev) => {
        const next = { ...prev }
        for (const [type, notice] of Object.entries(patch)) {
          if (notice) next[type] = notice
          else delete next[type]
        }
        return next
      })
      if (openId) route(detailUrl(openId))
    },
  })
  const pending = mutation.isPending ? mutation.variables : undefined

  const act = (action: Action) => {
    setNotices(({ [action.type]: _cleared, ...rest }) => rest)
    // A browser lets a page start sound only from a tap, so the audio is woken here, before any request.
    if (action.kind === 'start') timerAudio.unlock()
    if (action.kind === 'stop' && action.activity.id) timerRunner.release(action.activity.id)
    if (action.kind === 'discard') timerRunner.release(action.id)
    mutation.mutate(action)
  }

  return (
    <section
      class={
        tiles.length > 1 ? 'chart-widget activity-timer activity-timer--multi' : 'chart-widget activity-timer'
      }
      aria-label="Activity timers"
    >
      {note && <p class="activity-timer-note">{note}</p>}
      {mutation.isError && (
        <p class="activity-timer-error">{apiErrorMessage(mutation.error, 'Could not update the timer')}</p>
      )}
      <ul class="activity-timer-tiles">
        {tiles.map((tile) => (
          <Tile
            key={tile.name}
            tile={tile}
            defs={defs}
            singleTap={singleTap}
            today={todayLabel(today.data?.[tile.name])}
            notice={notices[tile.name]}
            now={now}
            pending={pending}
            playing={playing}
            onAction={act}
          />
        ))}
      </ul>
    </section>
  )
}
