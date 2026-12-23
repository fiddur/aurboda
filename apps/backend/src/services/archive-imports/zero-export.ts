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
  /** Fasts without a readable start and end, or ending before they start. */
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

const readId = (value: unknown): string | undefined =>
  typeof value === 'string' && value !== '' ? value : undefined

interface FoundFast {
  /** The id of the object holding the record, or the key it is under, for a record without its own. */
  holderId?: string
  record: JsonObject
}

/**
 * Every fast in the export, at any depth. The layout around the records differs between exports (one flat array;
 * `{ fasts: [{ id, data }] }`), the records do not, so they are told by their fields and not by where they are.
 */
const findFasts = (value: unknown, holderId?: string): FoundFast[] => {
  if (Array.isArray(value)) return value.flatMap((item) => findFasts(item))
  if (!isObject(value)) return []
  if (isFast(value)) return [{ holderId, record: value }]
  const id = readId(value.id)
  return Object.entries(value).flatMap(([key, child]) => findFasts(child, id ?? key))
}

/** Below this an epoch number is in seconds: in milliseconds it would be before 1973. */
const EPOCH_MS_FROM = 1e11

/** An ISO string, an epoch number in seconds or milliseconds, or a Firestore timestamp object. */
const readTime = (value: unknown): Date | undefined => {
  if (isObject(value)) return readTime(value._seconds ?? value.seconds)
  if (typeof value !== 'string' && typeof value !== 'number') return undefined
  const time = new Date(typeof value === 'number' && value < EPOCH_MS_FROM ? value * 1000 : value)
  return Number.isNaN(time.getTime()) ? undefined : time
}

const goalHours = (goal: unknown): number | undefined => {
  const hours = isObject(goal) ? goal.hours : undefined
  return typeof hours === 'number' && Number.isFinite(hours) && hours > 0 ? hours : undefined
}

const readFast = ({ holderId, record }: FoundFast): ZeroFast | undefined => {
  const id = readId(record.id) ?? holderId
  const start = readTime(record.start)
  const end = readTime(field(record, 'endWithSeconds') ?? record.end)
  if (!id || !start || !end || end <= start) return undefined
  const goal_hours = goalHours(record.goal)
  return { end, id, start, ...(goal_hours === undefined ? {} : { goal_hours }) }
}

/** The ended fasts of Zero's `firestore.json`, each id once. */
export const parseZeroFirestore = (text: string): ZeroFirestore => {
  const fasts = new Map<string, ZeroFast>()
  let ongoing = 0
  let unreadable = 0
  for (const found of findFasts(JSON.parse(text))) {
    if (field(found.record, 'isEnded') !== true) {
      ongoing++
      continue
    }
    const fast = readFast(found)
    if (!fast) {
      unreadable++
      continue
    }
    if (!fasts.has(fast.id)) fasts.set(fast.id, fast)
  }
  return { fasts: [...fasts.values()], ongoing, unreadable }
}
