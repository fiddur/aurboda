import type { ActivityTimerConfig, ActivityTypeCatalogEntry } from '@aurboda/api-spec'
import type { QueryClient } from '@tanstack/react-query'

import type { Activity, ActivityTypeDefinition } from '../../state/api'

import { newTypeToCreate } from '../../pages/AddData/activityData'
import {
  addActivity,
  addActivityTypeDefinition,
  softDeleteActivity,
  startActivity,
  stopActivity,
} from '../../state/api'
import { invalidateRunningViews } from '../RunningActivities/queries'
import { timerRunner } from '../TimerPlayer/runner'
import {
  cancelsCountIn,
  isMisTap,
  isSingleTap,
  loggedLabel,
  MIS_TAP_LABEL,
  savedLabel,
  switchStops,
  tileTimer,
} from './activityTimer'

export const TODAY_QUERY_KEY = 'activity-timer-today'

export type LoggedNotice = { at: Date; id: string; kind: 'logged' }

export type Notice = { id: string; kind: 'saved'; label: string } | { kind: 'mistap' } | LoggedNotice

export interface TimerSources {
  catalog: ActivityTypeCatalogEntry[]
  defs: ActivityTypeDefinition[]
  running: Activity[]
}

export const noticeLabel = (notice: Notice): string => {
  switch (notice.kind) {
    case 'mistap':
      return MIS_TAP_LABEL
    case 'saved':
      return notice.label
    case 'logged':
      return loggedLabel(notice.at)
  }
}

export const stopOrDiscard = async (id: string, start: Date): Promise<Notice> => {
  const now = Date.now()
  if (isMisTap(start, now)) {
    await softDeleteActivity(id)
    return { kind: 'mistap' }
  }
  await stopActivity(id)
  return { id, kind: 'saved', label: savedLabel(start, now) }
}

const addTypeIfNew = async (type: string, { catalog, defs }: TimerSources): Promise<void> => {
  const newType = newTypeToCreate(type, defs, catalog)
  if (newType) await addActivityTypeDefinition({ ...newType, separate_type: true })
}

/**
 * Stops the card's other timers, then starts the type: through the player when the card has a timer with sounds
 * for it. Answers what became of the timers it stopped, by type.
 */
export const startCardTimer = async (
  card: ActivityTimerConfig,
  type: string,
  sources: TimerSources,
): Promise<Record<string, Notice>> => {
  const { defs, running } = sources
  // One at a time on the card: another tile's run still counting in is cancelled, nothing of it logged.
  if (cancelsCountIn(timerRunner.run.value, type, Date.now())) timerRunner.cancel()
  const stops = switchStops(card.activity_types, running, type, Date.now())
  for (const stop of stops) timerRunner.release(stop.id)
  const stopped = await Promise.all(
    stops.map(async (stop) => {
      const activity = running.find((a) => a.id === stop.id)
      return [stop.type, await stopOrDiscard(stop.id, activity?.start_time ?? new Date())] as const
    }),
  )
  const timer = isSingleTap(card)
    ? undefined
    : tileTimer(
        defs.find((d) => d.name === type),
        card.timer_ids,
        type,
      )
  if (timer) {
    if (!timerRunner.start({ activity_type: type, timer })) {
      throw new Error('A timer is already playing on this page: stop it first.')
    }
  } else {
    await addTypeIfNew(type, sources)
    await startActivity({ activity_type: type })
  }
  return Object.fromEntries(stopped)
}

/** Logs the type as a moment, now, as a card with one tap does. */
export const logMoment = async (type: string, sources: TimerSources): Promise<LoggedNotice | undefined> => {
  await addTypeIfNew(type, sources)
  const at = new Date()
  const { data } = await addActivity({ activity_type: type, start_time: at.toISOString() })
  return data?.id ? { at, id: data.id, kind: 'logged' } : undefined
}

export const refreshTimerViews = (queryClient: QueryClient): Promise<unknown> =>
  Promise.all([
    invalidateRunningViews(queryClient),
    queryClient.invalidateQueries({ queryKey: [TODAY_QUERY_KEY] }),
    queryClient.invalidateQueries({ queryKey: ['activityTypeDefinitions'] }),
  ])
