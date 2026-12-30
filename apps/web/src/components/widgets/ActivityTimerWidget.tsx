import { type ActivityTimerConfig, timerSummary } from '@aurboda/api-spec'
import { useMutation, useQuery, useQueryClient } from '@tanstack/react-query'
import { startOfDay } from 'date-fns'
import { useLocation } from 'preact-iso'
import { useState } from 'preact/hooks'

import type { Activity, ActivityTypeDefinition } from '../../state/api'
import type { TimerRun } from '../TimerPlayer/timerRun'

import { detailUrl } from '../../pages/Strength/constants'
import { apiErrorMessage, fetchActivities, softDeleteActivity } from '../../state/api'
import { IconPreview } from '../IconPreview'
import { DiscardButton } from '../RunningActivities/DiscardButton'
import { elapsedLabel, runningAction, sinceLabel } from '../RunningActivities/runningModel'
import { timerAudio, timerRunner } from '../TimerPlayer/runner'
import { activityTimerProgress, resumableTimer, timerProgress } from '../TimerPlayer/timerLabels'
import { ResumeSoundsLink, TimerProgressBar } from '../TimerPlayer/TimerPlayer'
import { useNow } from '../useNow'
import { canUndo, isSingleTap, type TimerTile, timerTiles, todayLabel, todayMinutes } from './activityTimer'
import { PlayIcon, PlusIcon } from './timerIcons'
import {
  logMoment,
  type Notice,
  noticeLabel,
  refreshTimerViews,
  startCardTimer,
  stopOrDiscard,
  TODAY_QUERY_KEY,
} from './timerStart'
import { useTimerSources } from './useTimerSources'
import './ActivityTimerWidget.css'

type Action =
  | { kind: 'start'; type: string }
  | { activity: Activity; kind: 'stop'; type: string }
  | { id: string; kind: 'discard'; type: string }
  | { kind: 'log'; type: string }
  | { id: string; kind: 'undo'; type: string }

interface ActionResult {
  notices: Record<string, Notice | null>
  openId?: string
}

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
  if (notice.kind === 'mistap') return <p class="activity-timer-notice">{noticeLabel(notice)}</p>
  return (
    <p class="activity-timer-notice">
      {noticeLabel(notice)}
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
        {singleTap ? <PlusIcon size={22} /> : <PlayIcon size={22} />}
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

  const { catalog, defs, running } = useTimerSources()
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

  const sources = { catalog, defs, running: runningActivities }

  const mutation = useMutation<ActionResult, Error, Action>({
    mutationFn: async (action) => {
      switch (action.kind) {
        case 'start':
          return { notices: await startCardTimer(config, action.type, sources) }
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
          const notice = await logMoment(action.type, sources)
          if (!notice) return { notices: {} }
          return {
            notices: { [action.type]: notice },
            openId: config.open_after_stop ? notice.id : undefined,
          }
        }
      }
    },
    onSettled: () => refreshTimerViews(queryClient),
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
