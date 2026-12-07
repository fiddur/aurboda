/**
 * VeryFit (IDR01 ring) writes its sleep result into a Health Connect sleep session's notes, as
 * `key=value;` segments, because Health Connect has no sleep score field.
 */
export interface VeryFitSleepNotes {
  /** Top-level activity data: sleep_score, *_seconds, avg_respiration_rate, and `veryfit` for the rest. */
  data: Record<string, unknown>
  score: number
  /** Text that was not key=value, joined with '; '; undefined when everything parsed. */
  leftover: string | undefined
}

const MAPPED_KEYS: Record<string, string> = {
  avgrespirrate: 'avg_respiration_rate',
  awake: 'awake_seconds',
  deep: 'deep_sleep_seconds',
  light: 'light_sleep_seconds',
  rem: 'rem_sleep_seconds',
  score: 'sleep_score',
}

const SEGMENT = /^([A-Za-z][A-Za-z0-9_]*)\s*=\s*(.*)$/

const toSnakeCase = (key: string): string =>
  key
    .replaceAll(/([A-Z]+)([A-Z][a-z])/g, '$1_$2')
    .replaceAll(/([a-z0-9])([A-Z])/g, '$1_$2')
    .toLowerCase()

const parseValue = (raw: string): number | string => {
  const value = raw.trim()
  const number = Number(value)
  return value !== '' && Number.isFinite(number) ? number : value
}

export const parseVeryFitSleepNotes = (notes: string): VeryFitSleepNotes | undefined => {
  const segments = notes
    .split(/[;\n]/)
    .map((s) => s.trim())
    .filter((s) => s !== '')
  const data: Record<string, unknown> = {}
  const veryfit: Record<string, unknown> = {}
  const leftover: string[] = []
  let pairs = 0
  for (const segment of segments) {
    const match = SEGMENT.exec(segment)
    if (!match) {
      leftover.push(segment)
      continue
    }
    pairs++
    const [, key, raw] = match
    const value = parseValue(raw)
    const mapped = MAPPED_KEYS[key.toLowerCase()]
    if (mapped && typeof value === 'number') data[mapped] = value
    else veryfit[toSnakeCase(key)] = value
  }
  const score = data.sleep_score
  if (pairs < 2 || typeof score !== 'number' || score < 0 || score > 100) return undefined
  return {
    data: Object.keys(veryfit).length > 0 ? { ...data, veryfit } : data,
    leftover: leftover.length > 0 ? leftover.join('; ') : undefined,
    score,
  }
}

/** For a sleep record's data: the data to store, the note to keep, and the score point (if VeryFit). */
export const applyVeryFitSleepNotes = (
  data: Record<string, unknown>,
  notes: string | undefined,
): { data: Record<string, unknown>; notes: string | undefined; score: number } | undefined => {
  const parsed = notes === undefined ? undefined : parseVeryFitSleepNotes(notes)
  if (!parsed) return undefined
  const { notes: _notes, ...rest } = data
  return {
    data: { ...rest, ...parsed.data, ...(parsed.leftover ? { notes: parsed.leftover } : {}) },
    notes: parsed.leftover,
    score: parsed.score,
  }
}
