import { useMutation, useQuery, useQueryClient } from '@tanstack/react-query'
import { useLocation } from 'preact-iso'
import { useEffect, useRef, useState } from 'preact/hooks'

import { mayLeave } from '../leaveGuard'
import { checkInKeys } from '../pages/CheckIns/queries'
import { detailUrl } from '../pages/Strength/constants'
import { apiErrorMessage, fetchDashboard, fetchDue } from '../state/api'
import { isPlainLeftClick } from '../utils/plainClick'
import { BottomSheet } from './BottomSheet'
import { IconPreview } from './IconPreview'
import { isPageHidden } from './nav-links'
import { captureTiles, dueLink, MAX_QUICK_TIMERS, type QuickTimer, quickTimers } from './quick-capture-parts'
import { RunningActivities } from './RunningActivities'
import { timerAudio, timerRunner } from './TimerPlayer/runner'
import { useMenuSettings } from './useMenuSettings'
import { isSingleTap, type TimerTile, timerTiles } from './widgets/activityTimer'
import { PlayIcon, PlusIcon } from './widgets/timerIcons'
import { logMoment, type Notice, noticeLabel, refreshTimerViews, startCardTimer } from './widgets/timerStart'
import { useTimerSources } from './widgets/useTimerSources'
import './QuickCapture.css'

interface Message {
  name: string
  notice: Notice
}

const MessageLine = ({ name, notice }: Message) => (
  <p class="quick-capture-message">
    <strong>{name}</strong> · {noticeLabel(notice)}
    {notice.kind !== 'mistap' && (
      <>
        {' · '}
        <a href={detailUrl(notice.id)}>Add details</a>
      </>
    )}
  </p>
)

const TimerChip = ({
  tile,
  singleTap,
  disabled,
  onTap,
}: {
  tile: TimerTile
  singleTap: boolean
  disabled: boolean
  onTap: () => void
}) => (
  <button
    type="button"
    class="quick-capture-chip"
    aria-label={singleTap ? `Log ${tile.displayName}` : `Start a ${tile.displayName} timer`}
    disabled={disabled}
    onClick={onTap}
  >
    {tile.icon && <IconPreview icon={tile.icon} size={18} />}
    <span>{tile.displayName}</span>
    {singleTap ? <PlusIcon size={16} /> : <PlayIcon size={16} />}
  </button>
)

const StartTimers = ({ timers }: { timers: QuickTimer[] }) => {
  const queryClient = useQueryClient()
  const { route } = useLocation()
  const { catalog, defs, ready, running } = useTimerSources({ fresh: true })
  const [messages, setMessages] = useState<Message[]>([])
  const sources = { catalog, defs, running: running.data ?? [] }
  const playing = timerRunner.run.value

  const tileOf = ({ card, type }: QuickTimer): TimerTile =>
    timerTiles([type], sources.running, defs, catalog, isSingleTap(card) ? undefined : card.timer_ids)[0]

  const mutation = useMutation({
    mutationFn: async ({
      card,
      type,
    }: QuickTimer): Promise<{ notices: Record<string, Notice>; openId?: string }> => {
      if (!isSingleTap(card)) return { notices: await startCardTimer(card, type, sources) }
      const notice = await logMoment(type, sources)
      if (!notice) return { notices: {} }
      return { notices: { [type]: notice }, openId: card.open_after_stop ? notice.id : undefined }
    },
    onSettled: () => refreshTimerViews(queryClient),
    onSuccess: ({ notices, openId }, { card }) => {
      setMessages(
        Object.entries(notices).map(([type, notice]) => ({
          name: tileOf({ card, type }).displayName,
          notice,
        })),
      )
      if (openId && mayLeave()) route(detailUrl(openId))
    },
  })

  const tap = (timer: QuickTimer) => {
    setMessages([])
    // A browser lets a page start sound only from a tap, so the audio is woken here, before any request.
    if (!isSingleTap(timer.card)) timerAudio.unlock()
    mutation.mutate(timer)
  }

  const idle = timers
    .map((timer) => ({ tile: tileOf(timer), timer }))
    .filter(({ tile }) => !tile.running && playing?.activity_type !== tile.name)
    .slice(0, MAX_QUICK_TIMERS)

  return (
    <>
      {idle.length > 0 && (
        <section aria-labelledby="quick-capture-timers">
          <h2 id="quick-capture-timers">Start a timer</h2>
          <div class="quick-capture-chips">
            {idle.map(({ tile, timer }) => (
              <TimerChip
                key={tile.name}
                tile={tile}
                singleTap={isSingleTap(timer.card)}
                disabled={!ready || mutation.isPending || (tile.timer !== undefined && playing !== null)}
                onTap={() => tap(timer)}
              />
            ))}
          </div>
        </section>
      )}
      <div class="quick-capture-messages" role="status">
        {mutation.isError && (
          <p class="quick-capture-error">{apiErrorMessage(mutation.error, 'Could not start the timer')}</p>
        )}
        {messages.map((message) => (
          <MessageLine key={message.name} {...message} />
        ))}
      </div>
    </>
  )
}

const DueCheckIns = () => {
  const due = useQuery({ queryFn: fetchDue, queryKey: checkInKeys.due, refetchOnMount: 'always' })
  const link = dueLink(due.data?.slots ?? [])
  if (!link) return null
  return (
    <a class="quick-capture-due" href={link.href}>
      {link.label}
    </a>
  )
}

/** The bottom bar's + sheet: what runs, timers to start, check-ins that are due, and the ways to log. */
export function QuickCapture({ onClose }: { onClose: () => void }) {
  const { url } = useLocation()
  const openedAt = useRef(url)
  const { hidden } = useMenuSettings()
  const dashboard = useQuery({ queryFn: fetchDashboard, queryKey: ['dashboard'] })
  const timers = dashboard.data ? quickTimers(dashboard.data) : []
  const tiles = captureTiles(hidden)

  useEffect(() => {
    if (url !== openedAt.current) onClose()
  }, [url])

  // A link to the page the sheet lies over changes no address, so its click closes the sheet too.
  const closeOnLink = (e: MouseEvent) => {
    if (isPlainLeftClick(e) && (e.target as Element).closest('a[href]')) onClose()
  }

  return (
    <BottomSheet label="Quick capture" onClose={onClose}>
      <div class="quick-capture" onClick={closeOnLink}>
        <RunningActivities />
        {timers.length > 0 && <StartTimers timers={timers} />}
        {!isPageHidden('/check-ins', hidden) && <DueCheckIns />}
        {tiles.length > 0 && (
          <div class="quick-capture-tiles">
            {tiles.map((tile) => (
              <a key={tile.href} class="quick-capture-tile" href={tile.href}>
                <span aria-hidden="true">{tile.icon}</span>
                {tile.label}
              </a>
            ))}
          </div>
        )}
        {!isPageHidden('/add', hidden) && (
          <a class="quick-capture-all" href="/add">
            All options
          </a>
        )}
      </div>
    </BottomSheet>
  )
}
