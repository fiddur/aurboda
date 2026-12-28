export const MAX_TITLE = 255
export const MAX_UNIT = 100
export const MAX_INGREDIENT = 500
export const MAX_INGREDIENTS = 300

export const isRecord = (value: unknown): value is Record<string, unknown> =>
  typeof value === 'object' && value !== null && !Array.isArray(value)

/** Text from a page: trimmed and capped, without control characters (Postgres refuses a NUL). */
export const pageText = (value: unknown, max: number): string | undefined => {
  if (typeof value !== 'string') return undefined
  const text = value
    .replaceAll(/\p{Cc}+/gu, ' ')
    .trim()
    .slice(0, max)
    .toWellFormed()
    .trim()
  return text === '' ? undefined : text
}

/** The name with the suffix whole, cut before it to fit. */
export const withSuffix = (name: string, suffix: string, max: number): string =>
  `${name.slice(0, max - suffix.length).toWellFormed()}${suffix}`

export const positiveNumber = (value: unknown): number | undefined =>
  typeof value === 'number' && Number.isFinite(value) && value > 0 ? value : undefined

export const httpsUrl = (value: unknown, base?: string): string | undefined => {
  if (typeof value !== 'string' || !URL.canParse(value, base)) return undefined
  const url = new URL(value, base)
  return url.protocol === 'https:' && url.href.length <= 2000 ? url.href : undefined
}

export const isoTime = (value: unknown): string | undefined => {
  if (typeof value !== 'string') return undefined
  const time = new Date(value)
  return Number.isNaN(time.getTime()) ? undefined : time.toISOString()
}
