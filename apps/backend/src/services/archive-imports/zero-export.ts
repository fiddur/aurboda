export interface ZeroFast {
  id: string
  start: Date
  end: Date
  goal_hours?: number
}

export interface ZeroFirestore {
  fasts: ZeroFast[]
  /** Fasts not ended yet. */
  ongoing: number
  /** Fasts without an id or a readable start and end, ending before they start, or at an implausible time. */
  unreadable: number
}

type JsonObject = Record<string, unknown>

const isObject = (value: unknown): value is JsonObject =>
  typeof value === 'object' && value !== null && !Array.isArray(value)

const snakeCase = (name: string): string => name.replaceAll(/[A-Z]/g, (char) => `_${char.toLowerCase()}`)

/** A field by its camelCase name, or the same name in snake_case. */
const field = (record: JsonObject, name: string): unknown => record[name] ?? record[snakeCase(name)]

const hasField = (record: JsonObject, name: string): boolean => name in record || snakeCase(name) in record

/** Meal windows share `start`, `end` and `isEnded` with fasts; only a fast has a goal or a start timezone. */
const isFast = (record: JsonObject): boolean =>
  hasField(record, 'startTimeZone') || (hasField(record, 'goal') && hasField(record, 'isEnded'))

const MAX_ID_LENGTH = 200

const readId = (value: unknown): string | undefined =>
  typeof value === 'string' && value !== '' && value.length <= MAX_ID_LENGTH ? value : undefined

interface FoundFast {
  /** The id of the object holding the record, or the key it is under, for a record without its own. */
  holderId?: string
  record: JsonObject
}

/** The file is anyone's to write: without a bound, deep nesting overflows the stack. */
const MAX_DEPTH = 32

/**
 * Every fast in the export, down to `MAX_DEPTH`. The layout around the records differs between exports (one flat
 * array; `{ fasts: [{ id, data }] }`), the records do not, so they are told by their fields and not by where they are.
 */
const findFasts = (value: unknown, depth = 0, holderId?: string): FoundFast[] => {
  if (depth > MAX_DEPTH) return []
  if (Array.isArray(value)) return value.flatMap((item) => findFasts(item, depth + 1))
  if (!isObject(value)) return []
  if (isFast(value)) return [{ holderId, record: value }]
  const id = readId(value.id)
  return Object.entries(value).flatMap(([key, child]) => findFasts(child, depth + 1, id ?? readId(key)))
}

/** Below this an epoch number is in seconds: in milliseconds it would be before 1973. */
const EPOCH_MS_FROM = 1e11

/** An ISO string, an epoch number in seconds or milliseconds, or a Firestore timestamp object. */
const readTime = (time: unknown): Date | undefined => {
  const value = isObject(time) ? (time._seconds ?? time.seconds) : time
  if (typeof value !== 'string' && typeof value !== 'number') return undefined
  const date = new Date(typeof value === 'number' && value < EPOCH_MS_FROM ? value * 1000 : value)
  return Number.isNaN(date.getTime()) ? undefined : date
}

const goalHours = (goal: unknown): number | undefined => {
  const hours = isObject(goal) ? goal.hours : undefined
  return typeof hours === 'number' && Number.isFinite(hours) && hours > 0 ? hours : undefined
}

const EARLIEST_START = Date.UTC(2000, 0, 1)
const MAX_FAST_MS = 400 * 24 * 3600_000

/** A misread timestamp must not become a fasting of centuries. */
const isPlausible = (start: Date, end: Date): boolean =>
  start.getTime() >= EARLIEST_START && end > start && end.getTime() - start.getTime() <= MAX_FAST_MS

const readFast = ({ holderId, record }: FoundFast): { fast: ZeroFast; hasOwnId: boolean } | undefined => {
  const ownId = readId(record.id)
  const id = ownId ?? holderId
  const start = readTime(record.start)
  const end = readTime(field(record, 'endWithSeconds') ?? record.end)
  if (!id || !start || !end || !isPlausible(start, end)) return undefined
  const goal_hours = goalHours(record.goal)
  return {
    fast: { end, id, start, ...(goal_hours === undefined ? {} : { goal_hours }) },
    hasOwnId: ownId !== undefined,
  }
}

/**
 * The ended fasts of Zero's `firestore.json`, each id once. Fasts without an id of their own can share the key they
 * are under: each then adds its start to it, so the id of a fast does not depend on its place in the file.
 */
export const parseZeroFirestore = (text: string): ZeroFirestore => {
  const read: { fast: ZeroFast; hasOwnId: boolean }[] = []
  let ongoing = 0
  let unreadable = 0
  for (const found of findFasts(JSON.parse(text))) {
    if (field(found.record, 'isEnded') !== true) {
      ongoing++
      continue
    }
    const fast = readFast(found)
    if (fast) read.push(fast)
    else unreadable++
  }

  const startsUnderKey = new Map<string, Set<number>>()
  for (const { fast, hasOwnId } of read) {
    if (hasOwnId) continue
    const starts = startsUnderKey.get(fast.id) ?? new Set<number>()
    startsUnderKey.set(fast.id, starts.add(fast.start.getTime()))
  }

  const fasts = new Map<string, ZeroFast>()
  for (const { fast, hasOwnId } of read) {
    const shared = !hasOwnId && (startsUnderKey.get(fast.id)?.size ?? 0) > 1
    const id = shared ? `${fast.id}@${fast.start.getTime()}` : fast.id
    if (!fasts.has(id)) fasts.set(id, { ...fast, id })
  }
  return { fasts: [...fasts.values()], ongoing, unreadable }
}
