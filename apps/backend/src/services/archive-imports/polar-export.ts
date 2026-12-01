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

const definedOnly = (data: Record<string, unknown>): Record<string, unknown> =>
  Object.fromEntries(Object.entries(data).filter(([, value]) => value !== undefined))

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
  /** The stored value of a sample, or undefined to leave it out; `seen` is whether a non-zero value came before. */
  value: (raw: number, seen: boolean) => number | undefined
}

const SAMPLE_SPECS: Record<string, SampleSpec> = {
  ALTITUDE: { metric: 'elevation', unit: 'm', value: (raw, seen) => (raw === 0 && !seen ? undefined : raw) },
  CADENCE: { metric: 'cadence', unit: 'rpm', value: (raw) => (raw > 0 ? raw : undefined) },
  HEART_RATE: { metric: 'heart_rate', unit: 'bpm', value: (raw) => (raw > 0 ? raw : undefined) },
  SPEED: { metric: 'speed', unit: 'm/s', value: (raw) => (raw >= 0 ? raw / 3.6 : undefined) },
}

/**
 * The points of one sample stream: sample `i` at `origin + i * intervalMillis`. A value that is not a finite number
 * (`"NaN"`) is missing; heart rate and cadence of 0 are no reading, as are the zeros an altitude stream starts with
 * before its first fix.
 */
export const polarSamplePoints = (stream: unknown, origin: Date): PolarSeries | null => {
  const { intervalMillis, type, values } = objectOf(stream)
  const spec = typeof type === 'string' ? SAMPLE_SPECS[type] : undefined
  const interval = finite(intervalMillis)
  if (!spec || interval === undefined || interval <= 0) return null
  const points: TimeSeriesPoint[] = []
  let seen = false
  listOf(values).forEach((raw, i) => {
    const number = finite(raw)
    if (number === undefined) return
    const value = spec.value(number, seen)
    if (number !== 0) seen = true
    if (value === undefined) return
    points.push({
      metric: spec.metric,
      source: SOURCE,
      time: new Date(origin.getTime() + i * interval),
      unit: spec.unit,
      value,
    })
  })
  return { metric: spec.metric, points }
}

const validFix = (lat: number, lon: number): boolean =>
  Math.abs(lat) <= 90 && Math.abs(lon) <= 180 && !(lat === 0 && lon === 0)

/** The waypoints of a route, each at `route.startTime` + `elapsedMillis`; ones without a usable position left out. */
export const polarRoutePoints = (
  route: unknown,
  offsetMinutes: number | undefined,
  fallbackStart: Date,
): TrackPoint[] => {
  const { startTime, wayPoints } = objectOf(route)
  const start = polarTimeToUtc(startTime, offsetMinutes) ?? fallbackStart
  return listOf(wayPoints).flatMap((point): TrackPoint[] => {
    const { altitude, elapsedMillis, latitude, longitude } = objectOf(point)
    const lat = finite(latitude)
    const lon = finite(longitude)
    if (lat === undefined || lon === undefined || !validFix(lat, lon)) return []
    return [
      { alt: finite(altitude), lat, lon, time: new Date(start.getTime() + (finite(elapsedMillis) ?? 0)) },
    ]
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

const mergeSeries = (series: PolarSeries[]): PolarSeries[] => {
  const byMetric = new Map<PolarSeriesMetric, TimeSeriesPoint[]>()
  for (const { metric, points } of series) byMetric.set(metric, [...(byMetric.get(metric) ?? []), ...points])
  return [...byMetric].flatMap(([metric, points]) => (points.length > 0 ? [{ metric, points }] : []))
}

/** The samples and the route of every exercise, each from the exercise's own start and offset. */
const exerciseDetail = (exercises: JsonObject[], sessionOffset: number | undefined, sessionStart: Date) => {
  const series: PolarSeries[] = []
  const routes: TrackPoint[][] = []
  for (const exercise of exercises) {
    const offset = finite(exercise.timezoneOffsetMinutes) ?? sessionOffset
    const origin = polarTimeToUtc(exercise.startTime, offset) ?? sessionStart
    for (const stream of listOf(objectOf(exercise.samples).samples)) {
      const points = polarSamplePoints(stream, origin)
      if (points) series.push(points)
    }
    routes.push(polarRoutePoints(objectOf(exercise.routes).route, offset, origin))
  }
  return { route: routes.flat(), series: mergeSeries(series) }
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

/** Start and end in UTC: the end is the start plus the duration, else the stop time. */
const sessionTimes = (json: JsonObject, offset: number | undefined): { start: Date; end: Date } | string => {
  const start = polarTimeToUtc(json.startTime, offset)
  if (!start) return 'No start time'
  const duration = finite(json.durationMillis)
  const end =
    duration !== undefined && duration >= 0
      ? new Date(start.getTime() + duration)
      : polarTimeToUtc(json.stopTime, offset)
  if (!end || end < start) return 'No end time'
  return { end, start }
}

/**
 * A training session file as an activity: its times in UTC, its type and title by sport, its totals, and the
 * samples and route of its exercises. Null when the file is not a session; `skipped` when it has no usable times.
 */
export const parsePolarTrainingSession = (json: unknown): PolarSessionParse | null => {
  if (!isObject(json) || !('startTime' in json || 'exercises' in json || 'identifier' in json)) return null
  const exercises = listOf(json.exercises).filter(isObject)
  const offset = finite(json.timezoneOffsetMinutes) ?? finite(exercises[0]?.timezoneOffsetMinutes)
  const times = sessionTimes(json, offset)
  if (typeof times === 'string') return { skipped: times }
  const sportId = idOf(json.sport) ?? idOf(exercises[0]?.sport)
  return {
    session: {
      ...times,
      ...exerciseDetail(exercises, offset, times.start),
      activity_type: polarActivityType(sportId),
      data: sessionData(json, exercises, sportId),
      session_id: idOf(json.identifier),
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

/** The weights of a `calendar-items` file, each at local noon of its date in `timezone`; null when it has no list. */
export const polarWeights = (json: unknown, timezone: string): TimeSeriesPoint[] | null => {
  if (!isObject(json) || !Array.isArray(json.weights)) return null
  return json.weights.flatMap((entry): TimeSeriesPoint[] => {
    const { date, weight } = objectOf(entry)
    const kg = finite(weight)
    if (typeof date !== 'string' || !DATE.test(date) || kg === undefined || kg <= 0) return []
    const noon = Temporal.PlainDate.from(date).toPlainDateTime({ hour: 12 }).toZonedDateTime(timezone)
    return [
      { metric: 'weight', source: SOURCE, time: new Date(noon.epochMilliseconds), unit: 'kg', value: kg },
    ]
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

/** Polar sleep state → Health Connect sleep stage (1 awake, 2 asleep, 4 light, 5 deep, 6 REM). */
const STAGE_CODES: Record<string, number> = { NONREM1: 4, NONREM2: 4, NONREM3: 5, REM: 6, WAKE: 1 }

/**
 * The hypnogram as stages: each state lasts until the next change, the last until `end`. Sleep Plus (the older
 * devices) tells only awake from asleep, and calls asleep `NONREM3`: every state but `WAKE` is asleep (2) there.
 * An unknown state is left out.
 */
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
    const code =
      state === 'WAKE' ? 1 : sleepType === 'SLEEP_PLUS' ? (state ? 2 : undefined) : STAGE_CODES[state]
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
