import type { UserSettingsResponse } from '@aurboda/api-spec'

import { effectiveSyncStaleDays } from '@aurboda/api-spec'

import type { HealthConnectStream, HealthConnectStreams } from '../db/index.ts'
import type { Notifier, RaiseNotificationInput } from './notifications.ts'

import { getHealthConnectStreams } from '../db/index.ts'
import { dayKey, daysBetween, dayStartInTz, shiftDayKey } from './day-keys.ts'
import { getSettingsResponse } from './settings.ts'
import { GARMIN_HC_ORIGIN, GRAVL_HC_ORIGIN, SLEEP_AS_ANDROID_HC_ORIGIN } from './source-identity.ts'
import { sourceInfo } from './sync-alerts.ts'

const BASELINE_DAYS = 60
const MIN_BASELINE_DAYS = 7
const MIN_LATER_ARRIVAL_DAYS = 3
const TOGETHER_DAYS = 2
/** The job runs early in the UTC day, before most phones have sent anything that day. */
const MAX_DAYS_SINCE_ARRIVAL = 1
const DEDUPE_APP_LENGTH = 200

interface WatchedType {
  label: string
  plural?: true
  /** Not something most people record daily, so it may be quiet for twice as long. */
  occasional?: true
}

/** The record types watched, in the order they are listed. One that is not here never raises an alert. */
const watchedTypes = new Map<string, WatchedType>([
  ['StepsRecord', { label: 'steps', plural: true }],
  ['DistanceRecord', { label: 'distance' }],
  ['ActiveCaloriesBurnedRecord', { label: 'active calories', plural: true }],
  ['TotalCaloriesBurnedRecord', { label: 'total calories', plural: true }],
  ['FloorsClimbedRecord', { label: 'floors climbed', plural: true }],
  ['HeartRateRecord', { label: 'heart rate' }],
  ['HeartRateVariabilityRmssdRecord', { label: 'HRV' }],
  ['RestingHeartRateRecord', { label: 'resting heart rate' }],
  ['OxygenSaturationRecord', { label: 'blood oxygen' }],
  ['RespiratoryRateRecord', { label: 'respiratory rate' }],
  ['SleepSessionRecord', { label: 'sleep' }],
  ['ExerciseSessionRecord', { label: 'workouts', occasional: true, plural: true }],
  ['MindfulnessSessionRecord', { label: 'mindfulness sessions', occasional: true, plural: true }],
  ['WeightRecord', { label: 'weight', occasional: true }],
  ['BodyFatRecord', { label: 'body fat', occasional: true }],
  ['LeanBodyMassRecord', { label: 'lean body mass', occasional: true }],
  ['BoneMassRecord', { label: 'bone mass', occasional: true }],
  ['BodyWaterMassRecord', { label: 'body water', occasional: true }],
  ['BloodPressureRecord', { label: 'blood pressure', occasional: true }],
  ['BloodGlucoseRecord', { label: 'blood glucose', occasional: true }],
  ['BodyTemperatureRecord', { label: 'body temperature', occasional: true }],
  ['BasalMetabolicRateRecord', { label: 'basal metabolic rate', occasional: true }],
  ['Vo2MaxRecord', { label: 'VO₂ max', occasional: true }],
  ['NutritionRecord', { label: 'meals', occasional: true, plural: true }],
  ['HydrationRecord', { label: 'drinks', occasional: true, plural: true }],
])
const typeOrder = [...watchedTypes.keys()]

const PHONE_APP = 'com.android.healthconnect.phone'

const appNames = new Map([
  ['com.sec.android.app.shealth', 'Samsung Health'],
  [GARMIN_HC_ORIGIN, 'Garmin Connect'],
  [PHONE_APP, 'Your phone'],
  [GRAVL_HC_ORIGIN, 'Gravl'],
  ['com.withings.wiscale2', 'Withings'],
  ['com.fitbit.FitbitMobile', 'Fitbit'],
  ['com.google.android.apps.fitness', 'Google Fit'],
  [SLEEP_AS_ANDROID_HC_ORIGIN, 'Sleep as Android'],
  ['nl.appyhapps.healthsync', 'Health Sync'],
  ['com.ouraring.oura', 'Oura'],
  ['com.strava', 'Strava'],
])

/** What one app stopped sending at about the same time. */
export interface StoppedStreams {
  app: string
  record_types: string[]
  /** The fewest whole days any of the types has been quiet. */
  days: number
  /** The newest day any of the types has a record for. */
  last_day: string
  /** The oldest of the types' own newest days, the same as `last_day` when they all ended on one day. */
  earliest_last_day: string
  /** The newest day any of the types went quiet, by its last record or last arrival. */
  quiet_since: string
}

interface WatchedStream {
  app: string
  record_type: string
  last_day: string
  quiet_since: string
  quiet: number
  limit: number
  occasional: boolean
}

const laterDay = (a: string, b: string | null): string => (b !== null && b > a ? b : a)

const maxQuietDays = (days: number): number => 2 * days + 30

/**
 * What the phone counts itself has an app id whose last part has been seen to change every week or two. Before
 * Health Connect's update of June 2026 it was `android`.
 */
const stableApp = (app: string): string =>
  app === 'android' || app.startsWith(`${PHONE_APP}.`) ? PHONE_APP : app

const isWatched = ({ app, record_type }: HealthConnectStream): boolean =>
  app !== '' && app !== 'net.aurboda' && !app.startsWith('net.aurboda.') && watchedTypes.has(record_type)

const mergeStreams = (a: HealthConnectStream, b: HealthConnectStream): HealthConnectStream => ({
  ...a,
  days: [...new Set([...a.days, ...b.days])].sort(),
  last_received_day:
    a.last_received_day === null ? b.last_received_day : laterDay(a.last_received_day, b.last_received_day),
})

const byStableApp = (streams: HealthConnectStream[]): HealthConnectStream[] => {
  const merged = new Map<string, HealthConnectStream>()
  for (const stream of streams) {
    const app = stableApp(stream.app)
    const key = `${app} ${stream.record_type}`
    const same = merged.get(key)
    merged.set(key, same ? mergeStreams(same, stream) : { ...stream, app })
  }
  return [...merged.values()]
}

const watchStream = (
  { app, days: recorded, last_received_day, record_type }: HealthConnectStream,
  { days, today, workoutDays }: { days: number; today: string; workoutDays: Set<string> },
): WatchedStream | null => {
  const last_day = recorded.at(-1)
  if (last_day === undefined) return null
  const baseline = recorded.filter((day) => daysBetween(day, last_day) < BASELINE_DAYS)
  if (baseline.length < MIN_BASELINE_DAYS) return null

  const longestGap = Math.max(...baseline.slice(1).map((day, i) => daysBetween(baseline[i]!, day)))
  // Such as the distance of a running app. With data every day it is watched as daily, workouts or not.
  const onlyInWorkouts = longestGap > 1 && baseline.every((day) => workoutDays.has(day))
  const occasional = watchedTypes.get(record_type)?.occasional === true || onlyInWorkouts
  const limit = Math.max(days * (occasional ? 2 : 1), 2 * longestGap)
  const quiet_since = laterDay(last_day, last_received_day)
  const quiet = daysBetween(quiet_since, today)
  const overWhenItArrived = daysBetween(last_day, quiet_since) > limit
  if (overWhenItArrived || quiet > maxQuietDays(days)) return null
  return { app, last_day, limit, occasional, quiet, quiet_since, record_type }
}

const isStopped = ({ limit, quiet }: WatchedStream): boolean => quiet >= limit

/** A daily type past the set days but not yet its own, somewhat longer limit: named along with one that stopped. */
const isStoppedWithAnother = ({ limit, occasional, quiet }: WatchedStream, days: number): boolean =>
  quiet >= days && limit <= 2 * days && !occasional

const stoppedTogether = (streams: WatchedStream[]): WatchedStream[][] => {
  const clusters: WatchedStream[][] = []
  for (const stream of streams.toSorted((a, b) => a.quiet_since.localeCompare(b.quiet_since))) {
    const previous = clusters.at(-1)?.at(-1)
    if (previous && daysBetween(previous.quiet_since, stream.quiet_since) <= TOGETHER_DAYS) {
      clusters.at(-1)!.push(stream)
    } else {
      clusters.push([stream])
    }
  }
  return clusters
}

const stoppedInApp = (
  streams: WatchedStream[],
  { arrivalDays, days }: { arrivalDays: string[]; days: number },
): StoppedStreams[] =>
  stoppedTogether(
    streams.filter((stream) => isStopped(stream) || isStoppedWithAnother(stream, days)),
  ).flatMap((stale): StoppedStreams[] => {
    if (!stale.some(isStopped)) return []
    const { app, quiet_since } = stale.at(-1)!
    // Either it stops too, or it delivers, within two days; waiting keeps one stop to one notification.
    const mayJoin = streams.some(
      (stream) => stream.quiet < days && daysBetween(quiet_since, stream.quiet_since) <= TOGETHER_DAYS,
    )
    const laterArrivals = arrivalDays.filter((day) => day > quiet_since).length
    if (mayJoin || laterArrivals < MIN_LATER_ARRIVAL_DAYS) return []
    return [
      {
        app,
        days: Math.min(...stale.map(({ quiet }) => quiet)),
        earliest_last_day: stale.map(({ last_day }) => last_day).reduce((a, b) => (b < a ? b : a)),
        last_day: stale.map(({ last_day }) => last_day).reduce(laterDay),
        quiet_since,
        record_types: stale
          .map(({ record_type }) => record_type)
          .toSorted((a, b) => typeOrder.indexOf(a) - typeOrder.indexOf(b)),
      },
    ]
  })

export const stoppedStreams = ({
  arrivalDays,
  days,
  streams,
  today,
}: {
  arrivalDays: string[]
  days: number
  streams: HealthConnectStream[]
  today: string
}): StoppedStreams[] => {
  const lastArrival = arrivalDays.at(-1)
  if (lastArrival === undefined || daysBetween(lastArrival, today) > MAX_DAYS_SINCE_ARRIVAL) return []

  const byApp = byStableApp(streams.filter(isWatched))
  const workoutDays = new Map(
    byApp
      .filter(({ record_type }) => record_type === 'ExerciseSessionRecord')
      // A workout that goes on past UTC midnight also has records on the day after it started.
      .map(({ app, days: started }) => [app, new Set(started.flatMap((day) => [day, shiftDayKey(day, 1)]))]),
  )
  const watched = byApp.flatMap((stream) => {
    const result = watchStream(stream, { days, today, workoutDays: workoutDays.get(stream.app) ?? new Set() })
    return result ? [result] : []
  })
  return [...Map.groupBy(watched, ({ app }) => app).values()].flatMap((ofApp) =>
    stoppedInApp(ofApp, { arrivalDays, days }),
  )
}

const listed = (items: string[], conjunction: 'and' | 'or'): string =>
  items.length < 2
    ? items.join('')
    : `${items.slice(0, -1).join(', ')} ${conjunction} ${items[items.length - 1]}`

export const stoppedStreamsNotification = ({
  app,
  days,
  earliest_last_day,
  last_day,
  quiet_since,
  record_types,
}: StoppedStreams): RaiseNotificationInput => {
  const { link, name: page } = sourceInfo('android_app')
  const name = appNames.get(app) ?? app
  const kinds = record_types.map((type) => watchedTypes.get(type) ?? { label: type })
  const labels = kinds.map(({ label }) => label)
  const verb = kinds.length > 1 || kinds[0]?.plural ? 'are' : 'is'
  const missing = labels.length > 2 ? `none of ${labels.length} kinds of data` : `no ${listed(labels, 'or')}`
  const check =
    app === PHONE_APP
      ? 'Android writes these itself: check that Health Connect still counts them, and that Aurboda may read them.'
      : `Check that ${name} still syncs and may write to Health Connect, and that Aurboda may read it.`
  return {
    body: `Its last ${listed(labels, 'and')} through Health Connect ${verb} from ${last_day}${earliest_last_day < last_day ? ' or earlier' : ''}, while other data still arrives. ${check} You can change or turn off this alert on the ${page} page.`,
    data: { app, days, last_day, record_types, source: 'android_app' },
    dedupe_key: `sync_stale:health_connect:${app.slice(0, DEDUPE_APP_LENGTH)}:${quiet_since}`,
    link,
    title: `${name} has sent ${missing} for ${days} days`,
    type: 'sync_stale',
  }
}

export interface HealthConnectStreamAlertDeps {
  loadSettings: (user: string) => Promise<Pick<UserSettingsResponse, 'sync_stale_days'>>
  getHealthConnectStreams: (user: string, range: { since: Date; now: Date }) => Promise<HealthConnectStreams>
  isReadOnly: (user: string) => Promise<boolean>
  raiseBestEffort: Notifier['raiseBestEffort']
  now?: () => Date
  logError?: (message: string, error: unknown) => void
}

/** Raises `sync_stale` per app for what it stopped writing to Health Connect. Best-effort: never throws. */
export const raiseHealthConnectStreamAlerts =
  (deps: HealthConnectStreamAlertDeps) =>
  async (user: string): Promise<void> => {
    const logError = deps.logError ?? ((message, error) => console.error(message, error))
    try {
      if (await deps.isReadOnly(user)) return
      const days = effectiveSyncStaleDays((await deps.loadSettings(user)).sync_stale_days).android_app
      if (days <= 0) return

      const now = (deps.now ?? (() => new Date()))()
      const today = dayKey(now, 'UTC')
      const since = dayStartInTz(shiftDayKey(today, -(maxQuietDays(days) + BASELINE_DAYS)), 'UTC')
      const { arrival_days, streams } = await deps.getHealthConnectStreams(user, { now, since })
      for (const stopped of stoppedStreams({ arrivalDays: arrival_days, days, streams, today })) {
        await deps.raiseBestEffort(user, stoppedStreamsNotification(stopped))
      }
    } catch (error) {
      logError(`⚠️ Could not check what stopped arriving through Health Connect for ${user}:`, error)
    }
  }

/** Reads db/index at call time, as `defaultSyncAlertDeps` does and for the same reason. */
export const defaultHealthConnectStreamAlertDeps = ({
  isReadOnly,
  raiseBestEffort,
}: Pick<HealthConnectStreamAlertDeps, 'isReadOnly' | 'raiseBestEffort'>): HealthConnectStreamAlertDeps => ({
  getHealthConnectStreams: (user, range) => getHealthConnectStreams(user, range),
  isReadOnly,
  loadSettings: (user) => getSettingsResponse(user),
  raiseBestEffort,
})
