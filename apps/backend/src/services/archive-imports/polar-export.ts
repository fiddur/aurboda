/**
 * Reading a Polar Flow data export ("Download your data"): a flat ZIP with one JSON file per training session and
 * per day of activity, every night of sleep in one file, weights among the calendar items, and fitness tests. A time
 * without a zone suffix is the wall time where it was recorded; training sessions and fitness tests carry the offset
 * from UTC in minutes (UTC = local - offset). Fields at their default value (0, empty) are left out of the JSON.
 */

import type { ExerciseTypeName } from '@aurboda/api-spec'

import type { Location, TimeSeriesPoint } from '../../db/index.ts'
import type { SleepStage } from '../../integrations/garmin/sleep-stages.ts'
import type { TrackPoint } from '../tracks.ts'

import { definedOnly } from './outcomes.ts'

const SOURCE = 'polar'

type JsonObject = Record<string, unknown>

const isObject = (value: unknown): value is JsonObject =>
  typeof value === 'object' && value !== null && !Array.isArray(value)

const objectOf = (value: unknown): JsonObject => (isObject(value) ? value : {})

const listOf = (value: unknown): unknown[] => (Array.isArray(value) ? value : [])

const finite = (value: unknown): number | undefined =>
  typeof value === 'number' && Number.isFinite(value) ? value : undefined

const text = (value: unknown): string | undefined =>
  typeof value === 'string' && value.trim() !== '' ? value.trim() : undefined

const sumOf = (values: (number | undefined)[]): number | undefined => {
  const present = values.filter((value) => value !== undefined)
  return present.length > 0 ? present.reduce((sum, value) => sum + value, 0) : undefined
}

const DATE = /^\d{4}-\d{2}-\d{2}$/
const LOCAL_TIME = /^\d{2}:\d{2}(?::\d{2}(?:\.\d+)?)?$/
const HAS_ZONE = /(?:Z|[+-]\d{2}:?\d{2})$/i

/**
 * A Polar time as an instant: one with a zone suffix as it says, a local one (`2019-01-08T11:44:20`) shifted by
 * `offsetMinutes` (read as UTC without one). Null when unreadable.
 */
export const polarTimeToUtc = (value: unknown, offsetMinutes: number | undefined): Date | null => {
  if (typeof value !== 'string' || value.trim() === '') return null
  const local = value.trim()
  const ms = HAS_ZONE.test(local)
    ? Date.parse(local)
    : Date.parse(`${local}Z`) - (offsetMinutes ?? 0) * 60_000
  return Number.isFinite(ms) ? new Date(ms) : null
}

const DURATION =
  /^P(?:(\d+(?:\.\d+)?)D)?(?:T(?:(\d+(?:\.\d+)?)H)?(?:(\d+(?:\.\d+)?)M)?(?:(\d+(?:\.\d+)?)S)?)?$/

/** An ISO 8601 duration of days, hours, minutes and seconds (`PT7H8M`, `PT4M30.5S`) in ms; null when unreadable. */
export const parseIsoDurationMs = (value: unknown): number | null => {
  if (typeof value !== 'string') return null
  const match = DURATION.exec(value.trim())
  if (!match || value.trim() === 'P' || value.trim().endsWith('T')) return null
  const [days, hours, minutes, seconds] = match.slice(1).map((part) => Number(part ?? 0))
  return Math.round((((days * 24 + hours) * 60 + minutes) * 60 + seconds) * 1000)
}

/** The training session id a `training-session_<start>_<id>-<uuid>.json` file name carries. */
export const polarSessionIdFromPath = (path: string): string | null => {
  const name = path.split('/').at(-1) ?? path
  return /^training-session_[^_]+_(\d+)-/i.exec(name)?.[1] ?? null
}

interface PolarSport {
  name: string
  type: ExerciseTypeName
}

const sport = (name: string, type: ExerciseTypeName): PolarSport => ({ name, type })

/**
 * Polar Flow sport ids (as its sports settings list them, transcribed at
 * github.com/pcolby/bipolar/wiki/Polar-Sport-Types), with an English name and the Aurboda exercise type.
 */
export const polarSports: Record<string, PolarSport> = {
  1: sport('Running', 'running'),
  2: sport('Cycling', 'biking'),
  3: sport('Walking', 'walking'),
  4: sport('Jogging', 'running'),
  5: sport('Mountain biking', 'biking'),
  6: sport('Skiing', 'skiing'),
  7: sport('Downhill skiing', 'skiing'),
  8: sport('Rowing', 'rowing'),
  9: sport('Nordic walking', 'walking'),
  10: sport('Skating', 'skating'),
  11: sport('Hiking', 'hiking'),
  12: sport('Tennis', 'tennis'),
  13: sport('Squash', 'squash'),
  14: sport('Badminton', 'badminton'),
  15: sport('Strength training', 'strength_training'),
  16: sport('Other outdoor', 'other_workout'),
  17: sport('Treadmill running', 'running_treadmill'),
  18: sport('Indoor cycling', 'biking_stationary'),
  19: sport('Road running', 'running'),
  20: sport('Circuit training', 'high_intensity_interval_training'),
  22: sport('Snowboarding', 'snowboarding'),
  23: sport('Swimming', 'swimming_pool'),
  24: sport('Cross-country skiing', 'skiing'),
  25: sport('Cross-country skiing', 'skiing'),
  27: sport('Trail running', 'running'),
  28: sport('Ice skating', 'ice_skating'),
  29: sport('Skating', 'skating'),
  30: sport('Skating', 'skating'),
  32: sport('Group exercise', 'exercise_class'),
  33: sport('Yoga', 'yoga'),
  34: sport('Crossfit', 'high_intensity_interval_training'),
  35: sport('Golf', 'golf'),
  36: sport('Track and field running', 'running'),
  38: sport('Road cycling', 'biking'),
  39: sport('Soccer', 'soccer'),
  40: sport('Cricket', 'cricket'),
  41: sport('Basketball', 'basketball'),
  42: sport('Baseball', 'baseball'),
  43: sport('Rugby', 'rugby'),
  45: sport('Volleyball', 'volleyball'),
  46: sport('Ice hockey', 'ice_hockey'),
  47: sport('Football', 'soccer'),
  48: sport('Handball', 'handball'),
  49: sport('Beach volleyball', 'volleyball'),
  50: sport('Futsal', 'soccer'),
  52: sport('Dancing', 'dancing'),
  55: sport('Cross-trainer', 'elliptical'),
  56: sport('Martial arts', 'martial_arts'),
  57: sport('Functional training', 'strength_training'),
  58: sport('Boot camp', 'boot_camp'),
  61: sport('Aerobics', 'exercise_class'),
  62: sport('Aqua fitness', 'exercise_class'),
  63: sport('Step workout', 'exercise_class'),
  65: sport('Pilates', 'pilates'),
  66: sport('Stretching', 'stretching'),
  67: sport('Fitness dancing', 'dancing'),
  83: sport('Other indoor', 'other_workout'),
  88: sport('Sailing', 'sailing'),
  89: sport('Wheelchair', 'wheelchair'),
  90: sport('Frisbee', 'frisbee_disc'),
  91: sport('Table tennis', 'table_tennis'),
  92: sport('Ultra running', 'running'),
  94: sport('Indoor climbing', 'rock_climbing'),
  95: sport('Kayaking', 'paddling'),
  96: sport('Canoeing', 'paddling'),
  102: sport('Surfing', 'surfing'),
  103: sport('Pool swimming', 'swimming_pool'),
  105: sport('Open water swimming', 'swimming_open_water'),
  109: sport('Boxing', 'boxing'),
  110: sport('Kickboxing', 'martial_arts'),
  111: sport('Mobility (dynamic)', 'stretching'),
  112: sport('Skiing', 'skiing'),
  113: sport('Skiing', 'skiing'),
  114: sport('Gymnastics', 'gymnastics'),
  115: sport('Judo', 'martial_arts'),
  116: sport('Snowshoeing', 'snowshoeing'),
  117: sport('Indoor rowing', 'rowing_machine'),
  118: sport('Spinning', 'biking_stationary'),
  119: sport('Dancing', 'dancing'),
  120: sport('Dancing', 'dancing'),
  121: sport('Dancing', 'dancing'),
  122: sport('Dancing', 'dancing'),
  123: sport('Dancing', 'dancing'),
  124: sport('Dancing', 'dancing'),
  125: sport('Dancing', 'dancing'),
  126: sport('Core training', 'strength_training'),
  127: sport('Mobility (static)', 'stretching'),
  128: sport('Les Mills BodyPump', 'strength_training'),
  129: sport('Group exercise', 'exercise_class'),
  130: sport('Les Mills BodyCombat', 'strength_training'),
  131: sport('Group exercise', 'exercise_class'),
  132: sport('Les Mills GRIT Strength', 'strength_training'),
  133: sport('Group exercise', 'exercise_class'),
  134: sport('Group exercise', 'exercise_class'),
  135: sport('Les Mills RPM', 'biking_stationary'),
  136: sport('Group exercise', 'exercise_class'),
  137: sport('Group exercise', 'exercise_class'),
  138: sport('Group exercise', 'exercise_class'),
  140: sport('Les Mills BodyBalance', 'yoga'),
}

/** The Aurboda exercise type of a Polar sport id; an unknown or missing one is `other_workout`. */
export const polarActivityType = (sportId: string | undefined): ExerciseTypeName =>
  (sportId !== undefined && polarSports[sportId]?.type) || 'other_workout'

/** The session's name, else its sport's English name, else "Workout". */
export const polarSessionTitle = (name: string | undefined, sportId: string | undefined): string =>
  name ?? (sportId !== undefined ? polarSports[sportId]?.name : undefined) ?? 'Workout'

export type PolarSeriesMetric = 'heart_rate' | 'speed' | 'cadence' | 'elevation'

export interface PolarSeries {
  metric: PolarSeriesMetric
  points: TimeSeriesPoint[]
}

interface SampleSpec {
  metric: PolarSeriesMetric
  unit: string
  /** The stored value of a sample, or undefined to leave it out. */
  value: (raw: number) => number | undefined
}

const SAMPLE_SPECS: Record<string, SampleSpec> = {
  ALTITUDE: { metric: 'elevation', unit: 'm', value: (raw) => (raw === 0 ? undefined : raw) },
  CADENCE: { metric: 'cadence', unit: 'rpm', value: (raw) => (raw > 0 ? raw : undefined) },
  HEART_RATE: { metric: 'heart_rate', unit: 'bpm', value: (raw) => (raw > 0 ? raw : undefined) },
  SPEED: { metric: 'speed', unit: 'm/s', value: (raw) => (raw >= 0 ? raw / 3.6 : undefined) },
}

/** A pause of an exercise: the active time it began at (ms from the exercise start), and its length in ms. */
export interface PolarPause {
  at: number
  length: number
}

/**
 * The pauses of an exercise (`pauseTimes`, local wall times). Its samples and waypoints count active time only, so
 * a pause is placed at the active time it began: its wall start less the exercise start and the pauses before it.
 */
export const polarPauses = (
  pauseTimes: unknown,
  offsetMinutes: number | undefined,
  origin: Date,
): PolarPause[] => {
  const spans = listOf(pauseTimes)
    .flatMap((pause) => {
      const { endTime, startTime } = objectOf(pause)
      const start = polarTimeToUtc(startTime, offsetMinutes)
      const end = polarTimeToUtc(endTime, offsetMinutes)
      return start && end && end > start ? [{ end: end.getTime(), start: start.getTime() }] : []
    })
    .toSorted((a, b) => a.start - b.start)
  let paused = 0
  return spans.map(({ end, start }) => {
    const pause = { at: start - origin.getTime() - paused, length: end - start }
    paused += pause.length
    return pause
  })
}

/** The wall time of active time `t` (ms from the exercise start): each pause that began at or before `t` adds its length. */
export const polarWallTime = (origin: Date, pauses: PolarPause[], t: number): Date =>
  new Date(
    origin.getTime() + t + pauses.reduce((sum, pause) => (pause.at <= t ? sum + pause.length : sum), 0),
  )

/**
 * The points of one sample stream: sample `i` at active time `i * intervalMillis` from `origin`, past `pauses`. A
 * value that is not a finite number (`"NaN"`) is missing; heart rate and cadence of 0 are no reading, as is an
 * altitude of exactly 0 (the stream holds 0 before its first fix and wherever it loses it).
 */
export const polarSamplePoints = (
  stream: unknown,
  origin: Date,
  pauses: PolarPause[] = [],
): PolarSeries | null => {
  const { intervalMillis, type, values } = objectOf(stream)
  const spec = typeof type === 'string' ? SAMPLE_SPECS[type] : undefined
  const interval = finite(intervalMillis)
  if (!spec || interval === undefined || interval <= 0) return null
  const points = listOf(values).flatMap((raw, i): TimeSeriesPoint[] => {
    const number = finite(raw)
    const value = number === undefined ? undefined : spec.value(number)
    if (value === undefined) return []
    const time = polarWallTime(origin, pauses, i * interval)
    return [{ metric: spec.metric, source: SOURCE, time, unit: spec.unit, value }]
  })
  return { metric: spec.metric, points }
}

const validFix = (lat: number, lon: number): boolean =>
  Math.abs(lat) <= 90 && Math.abs(lon) <= 180 && !(lat === 0 && lon === 0)

/**
 * The waypoints of a route, each at active time `route.startTime` + `elapsedMillis` from `origin`, past `pauses`;
 * ones without a usable position left out.
 */
export const polarRoutePoints = (
  route: unknown,
  offsetMinutes: number | undefined,
  origin: Date,
  pauses: PolarPause[] = [],
): TrackPoint[] => {
  const { startTime, wayPoints } = objectOf(route)
  const start = polarTimeToUtc(startTime, offsetMinutes) ?? origin
  const lead = start.getTime() - origin.getTime()
  return listOf(wayPoints).flatMap((point): TrackPoint[] => {
    const { altitude, elapsedMillis, latitude, longitude } = objectOf(point)
    const lat = finite(latitude)
    const lon = finite(longitude)
    if (lat === undefined || lon === undefined || !validFix(lat, lon)) return []
    const time = polarWallTime(origin, pauses, lead + (finite(elapsedMillis) ?? 0))
    return [{ alt: finite(altitude), lat, lon, time }]
  })
}

const LOCATION_INTERVAL_MS = 60_000

/** A route as locations, one a minute at most (the activity track keeps every waypoint). */
export const polarRouteLocations = (route: TrackPoint[]): Location[] => {
  const locations: Location[] = []
  let last = -Infinity
  for (const point of route.toSorted((a, b) => a.time.getTime() - b.time.getTime())) {
    const time = point.time.getTime()
    if (time - last < LOCATION_INTERVAL_MS) continue
    locations.push({
      altitude: point.alt ?? undefined,
      lat: point.lat,
      lon: point.lon,
      source: SOURCE,
      time: point.time,
    })
    last = time
  }
  return locations
}

export interface PolarSession {
  /** `identifier.id`; the file name carries it too. */
  session_id?: string
  start: Date
  end: Date
  activity_type: ExerciseTypeName
  title: string
  data: Record<string, unknown>
  /** One per metric, each with at least one point. */
  series: PolarSeries[]
  /** Every waypoint of every exercise. */
  route: TrackPoint[]
}

export type PolarSessionParse = { session: PolarSession } | { skipped: string }

const statistic = (exercise: JsonObject, type: string): JsonObject =>
  objectOf(
    listOf(objectOf(exercise.statistics).statistics).find(
      (s) => objectOf(s).type === `STATISTICS_TYPE_${type}`,
    ),
  )

const kmhToMs = (value: number | undefined): number | undefined =>
  value === undefined ? undefined : value / 3.6

/** The values only an exercise holds, from the one exercise of a session; a session of several has none. */
const singleExerciseData = (exercises: JsonObject[]) => {
  if (exercises.length !== 1) return {}
  const [exercise] = exercises
  return {
    average_cadence: finite(statistic(exercise, 'CADENCE').avg),
    average_speed: kmhToMs(finite(statistic(exercise, 'SPEED').avg)),
    max_speed: kmhToMs(finite(statistic(exercise, 'SPEED').max)),
    running_index: finite(exercise.runningIndex),
  }
}

/** How far outside the session's span a sample or waypoint may lie before it is left out. */
const SPAN_TOLERANCE_MS = 60_000

/** The series by metric, each with the points inside the span (with the tolerance), and none left empty. */
const seriesWithin = (series: PolarSeries[], within: (time: Date) => boolean): PolarSeries[] => {
  const byMetric = new Map<PolarSeriesMetric, TimeSeriesPoint[][]>()
  for (const { metric, points } of series) byMetric.set(metric, [...(byMetric.get(metric) ?? []), points])
  return [...byMetric].flatMap(([metric, lists]) => {
    const points = lists.flat().filter((point) => within(point.time))
    return points.length > 0 ? [{ metric, points }] : []
  })
}

/** The samples, route and total pause length of every exercise, each from its own start, offset and pauses. */
const exerciseDetail = (exercises: JsonObject[], sessionOffset: number | undefined, sessionStart: Date) => {
  const series: PolarSeries[] = []
  const routes: TrackPoint[][] = []
  let paused = 0
  for (const exercise of exercises) {
    const offset = finite(exercise.timezoneOffsetMinutes) ?? sessionOffset
    const origin = polarTimeToUtc(exercise.startTime, offset) ?? sessionStart
    const pauses = polarPauses(exercise.pauseTimes, offset, origin)
    paused += pauses.reduce((sum, pause) => sum + pause.length, 0)
    for (const stream of listOf(objectOf(exercise.samples).samples)) {
      const points = polarSamplePoints(stream, origin, pauses)
      if (points) series.push(points)
    }
    routes.push(polarRoutePoints(objectOf(exercise.routes).route, offset, origin, pauses))
  }
  return { paused, route: routes.flat(), series }
}

const sessionData = (json: JsonObject, exercises: JsonObject[], sportId: string | undefined) =>
  definedOnly({
    average_hr: finite(json.hrAvg),
    calories: finite(json.calories) ?? sumOf(exercises.map((e) => finite(e.calories))),
    device: text(objectOf(json.product).modelName),
    distance: finite(json.distanceMeters) ?? sumOf(exercises.map((e) => finite(e.distanceMeters))),
    elevation_gain: sumOf(exercises.map((e) => finite(e.ascentMeters))),
    elevation_loss: sumOf(exercises.map((e) => finite(e.descentMeters))),
    feeling: finite(json.feeling) ?? text(json.feeling),
    max_hr: finite(json.hrMax),
    notes: text(json.note),
    sport_id: sportId,
    training_load: finite(objectOf(json.trainingLoadReport).cardioLoad),
    ...singleExerciseData(exercises),
  })

const idOf = (identifier: unknown): string | undefined => {
  const { id } = objectOf(identifier)
  return text(id) ?? finite(id)?.toString()
}

/** The end in UTC: the start plus the active duration and the pauses, else the stop time. */
const sessionEnd = (
  json: JsonObject,
  offset: number | undefined,
  start: Date,
  paused: number,
): Date | null => {
  const duration = finite(json.durationMillis)
  const end =
    duration !== undefined && duration >= 0
      ? new Date(start.getTime() + duration + paused)
      : polarTimeToUtc(json.stopTime, offset)
  return end && end >= start ? end : null
}

/**
 * A training session file as an activity: its times in UTC, its type and title by sport, its totals, and the
 * samples and route of its exercises within its span. Null when the file is not a session; `skipped` when it has no
 * usable times.
 */
export const parsePolarTrainingSession = (json: unknown): PolarSessionParse | null => {
  if (!isObject(json) || !('startTime' in json || 'exercises' in json || 'identifier' in json)) return null
  const exercises = listOf(json.exercises).filter(isObject)
  const offset = finite(json.timezoneOffsetMinutes) ?? finite(exercises[0]?.timezoneOffsetMinutes)
  const start = polarTimeToUtc(json.startTime, offset)
  if (!start) return { skipped: 'No start time' }
  const detail = exerciseDetail(exercises, offset, start)
  const end = sessionEnd(json, offset, start, detail.paused)
  if (!end) return { skipped: 'No end time' }
  const within = (time: Date) =>
    time.getTime() >= start.getTime() - SPAN_TOLERANCE_MS &&
    time.getTime() <= end.getTime() + SPAN_TOLERANCE_MS
  const sportId = idOf(json.sport) ?? idOf(exercises[0]?.sport)
  return {
    session: {
      activity_type: polarActivityType(sportId),
      data: sessionData(json, exercises, sportId),
      end,
      route: detail.route.filter((point) => within(point.time)),
      series: seriesWithin(detail.series, within),
      session_id: idOf(json.identifier),
      start,
      title: polarSessionTitle(text(json.name), sportId),
    },
  }
}

export interface PolarDaySteps {
  date: string
  /** How many step samples the day has, with a time or not. */
  samples: number
  /** Samples without a time, left out. */
  untimed: number
  /** The minutes with steps, as `steps` points; minutes that fall on the same instant summed. */
  points: TimeSeriesPoint[]
}

const localTimeOf = (sample: unknown): string | undefined => {
  const { localTime } = objectOf(sample)
  return typeof localTime === 'string' && LOCAL_TIME.test(localTime) ? localTime : undefined
}

/** How many samples a day without any `localTime` may have and still be one sample per minute from midnight. */
const MINUTE_LIST_LENGTHS = { max: 1441, min: 1439 }

/**
 * The local wall time of each sample of a day, undefined for one without. A `localTime` earlier than the one before
 * it has passed midnight: it is on the next day. A day where no sample has a `localTime` but there are about a day's
 * minutes of them holds them by position: sample `i` is minute `i` from local midnight (1440 the next midnight), as
 * the timed days' lists are.
 */
const sampleWallTimes = (date: string, samples: unknown[]): (Temporal.PlainDateTime | undefined)[] => {
  const times = samples.map(localTimeOf)
  const byPosition =
    times.every((time) => time === undefined) &&
    samples.length >= MINUTE_LIST_LENGTHS.min &&
    samples.length <= MINUTE_LIST_LENGTHS.max
  if (byPosition) {
    const midnight = Temporal.PlainDate.from(date).toPlainDateTime()
    return samples.map((_, i) => midnight.add({ minutes: i }))
  }
  let day = Temporal.PlainDate.from(date)
  let previous: string | undefined
  return times.map((time) => {
    if (time === undefined) return undefined
    if (previous !== undefined && time < previous) day = day.add({ days: 1 })
    previous = time
    return Temporal.PlainDateTime.from(`${day.toString()}T${time}`)
  })
}

/**
 * The per-minute steps of an `activity-<date>.json` day, each minute at its local wall time (`sampleWallTimes`) in
 * `timezone`. Null when the file is not a day of activity.
 */
export const polarDaySteps = (json: unknown, timezone: string): PolarDaySteps | null => {
  if (!isObject(json) || typeof json.date !== 'string' || !DATE.test(json.date)) return null
  const samples = listOf(objectOf(json.samples).steps)
  const wallTimes = sampleWallTimes(json.date, samples)
  let untimed = 0
  const byTime = new Map<number, number>()
  samples.forEach((sample, i) => {
    const wallTime = wallTimes[i]
    if (!wallTime) {
      untimed++
      return
    }
    const steps = finite(objectOf(sample).value)
    if (steps === undefined || steps <= 0) return
    const time = wallTime.toZonedDateTime(timezone).epochMilliseconds
    byTime.set(time, (byTime.get(time) ?? 0) + steps)
  })
  return {
    date: json.date,
    points: [...byTime].map(([time, value]) => ({
      metric: 'steps',
      source: SOURCE,
      time: new Date(time),
      value,
    })),
    samples: samples.length,
    untimed,
  }
}

/**
 * The weights of a `calendar-items` file, each at 12:00 UTC of its date, so where it lands does not depend on a
 * timezone; null when the file has no list.
 */
export const polarWeights = (json: unknown): TimeSeriesPoint[] | null => {
  if (!isObject(json) || !Array.isArray(json.weights)) return null
  return json.weights.flatMap((entry): TimeSeriesPoint[] => {
    const { date, weight } = objectOf(entry)
    const kg = finite(weight)
    const time = typeof date === 'string' && DATE.test(date) ? new Date(`${date}T12:00:00Z`) : null
    const valid = time !== null && !Number.isNaN(time.getTime()) && time.toISOString().slice(0, 10) === date
    if (!valid || kg === undefined || kg <= 0) return []
    return [{ metric: 'weight', source: SOURCE, time, unit: 'kg', value: kg }]
  })
}

/** The VO2max (`ownIndex`) of a fitness test, at its start; null without one. */
export const polarFitnessTestVo2Max = (json: unknown): TimeSeriesPoint | null => {
  const result = objectOf(objectOf(json).fitnessTestResult)
  const value = finite(result.ownIndex)
  const time = polarTimeToUtc(objectOf(json).startTime, finite(result.timezoneOffsetMinutes))
  if (value === undefined || value <= 0 || !time) return null
  return { metric: 'vo2_max', source: SOURCE, time, unit: 'mL/kg/min', value }
}

/** Polar sleep state → Health Connect sleep stage (4 light, 5 deep, 6 REM). */
const STAGE_CODES: Record<string, number> = { NONREM1: 4, NONREM2: 4, NONREM3: 5, REM: 6 }

/**
 * The Health Connect stage of a state: `WAKE` is awake (1). Sleep Plus (the older devices) tells only awake from
 * asleep and calls asleep `NONREM3`, so every other state is asleep (2) there; with stages, a state not in
 * `STAGE_CODES` is asleep too. A change without a state is left out.
 */
const stageOf = (sleepType: string | undefined, state: string): number | undefined => {
  if (state === '') return undefined
  if (state === 'WAKE') return 1
  if (sleepType === 'SLEEP_PLUS') return 2
  return STAGE_CODES[state] ?? 2
}

/** The hypnogram as stages (`stageOf`): each state lasts until the next change, the last until `end`. */
export const polarSleepStages = (
  sleepType: string | undefined,
  start: Date,
  end: Date,
  changes: unknown,
): SleepStage[] => {
  const timeline = listOf(changes)
    .map((change) => {
      const { offsetFromStart, state } = objectOf(change)
      return {
        offset: parseIsoDurationMs(offsetFromStart ?? 'PT0S'),
        state: typeof state === 'string' ? state : '',
      }
    })
    .filter((change): change is { offset: number; state: string } => change.offset !== null)
    .toSorted((a, b) => a.offset - b.offset)
  return timeline.flatMap(({ offset, state }, i): SleepStage[] => {
    const code = stageOf(sleepType, state)
    const from = start.getTime() + offset
    const to = Math.min(
      i + 1 < timeline.length ? start.getTime() + timeline[i + 1].offset : end.getTime(),
      end.getTime(),
    )
    if (code === undefined || to <= from) return []
    return [{ endTime: new Date(to).toISOString(), stage: code, startTime: new Date(from).toISOString() }]
  })
}

/** One night of the sleep results, as the index keeps it. */
export interface PolarSleepNight {
  night: string
  start: string
  end: string
  sleep_type?: string
  stages: SleepStage[]
  asleep_seconds?: number
  efficiency_percent?: number
  continuity_index?: number
  interruptions?: number
  rating?: string
  device_id?: string
  battery_ran_out?: boolean
}

const parseNight = (record: unknown): PolarSleepNight | null => {
  const { evaluation, night, sleepResult } = objectOf(record)
  const hypnogram = objectOf(objectOf(sleepResult).hypnogram)
  const start = polarTimeToUtc(hypnogram.sleepStart, undefined)
  const end = polarTimeToUtc(hypnogram.sleepEnd, undefined)
  if (typeof night !== 'string' || !DATE.test(night) || !start || !end || end <= start) return null
  const { analysis, asleepDuration, interruptions, sleepType } = objectOf(evaluation)
  const type = text(sleepType)
  const asleep = parseIsoDurationMs(asleepDuration)
  return {
    ...(definedOnly({
      asleep_seconds: asleep === null ? undefined : asleep / 1000,
      battery_ran_out: typeof hypnogram.batteryRanOut === 'boolean' ? hypnogram.batteryRanOut : undefined,
      continuity_index: finite(objectOf(analysis).continuityIndex),
      device_id: text(hypnogram.deviceId),
      efficiency_percent: finite(objectOf(analysis).efficiencyPercent),
      interruptions: finite(objectOf(interruptions).totalCount),
      rating: text(hypnogram.rating),
      sleep_type: type,
    }) as Partial<PolarSleepNight>),
    end: end.toISOString(),
    night,
    stages: polarSleepStages(type, start, end, hypnogram.sleepStateChanges),
    start: start.toISOString(),
  }
}

/** Every night of a `sleep_result` file; `left_out` counts those without a usable night, start and end. */
export const parsePolarSleepResults = (
  json: unknown,
): { nights: PolarSleepNight[]; left_out: number } | null => {
  if (!Array.isArray(json)) return null
  const nights = json.map(parseNight)
  return {
    left_out: nights.filter((night) => night === null).length,
    nights: nights.filter((night) => night !== null),
  }
}
